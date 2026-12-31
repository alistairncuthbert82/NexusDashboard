/**
 * NEXUS multi-agent workflow engine — agent gateway (Phase 1C)
 *
 * The ONLY module in the workflow engine that talks to the LLM service.
 * It mirrors the gateway conventions of server/index.mjs (`/api/chat`):
 * Open WebUI at OPEN_WEBUI_URL, bearer key from OPEN_WEBUI_API_KEY,
 * non-streaming POST to `${base}/api/chat/completions`.
 *
 * Safety contract:
 *   - Agent ids are an exact-match whitelist (ARCHITECT / FORGE / SENTINEL).
 *     Lowercase, NEXUS, PIXEL, arbitrary ids and anything non-string are
 *     rejected up front.
 *   - No terminal execution, no filesystem writes, no project file access.
 *   - The API key is read from process.env at call time, sent ONLY in the
 *     Authorization header, and is never logged, returned or persisted.
 *   - Prompts and responses are never logged.
 *   - Without OPEN_WEBUI_URL configured, callAgent refuses to run
 *     (AgentNotConfiguredError, 503 semantics) — a secure default.
 *
 * Callers (orchestrator.mjs) may inject their own `callAgent` equivalent
 * for tests; the function contract is:
 * (agentId, prompt, options?) => Promise<string>, where options is the same
 * bag callAgent accepts ({ model, temperature, timeoutMs }).
 *
 * @module workflows/agents
 */

// The only agents a workflow may invoke. (NEXUS is the orchestrator itself;
// PIXEL is image generation — neither belongs inside the design/build/review
// pipeline, so both are deliberately excluded.)
export const WORKFLOW_AGENTS = Object.freeze(['ARCHITECT', 'FORGE', 'SENTINEL']);
const AGENT_SET = new Set(WORKFLOW_AGENTS);

// Workflow agent -> Open WebUI model key (same keys /api/chat uses).
const AGENT_MODEL_KEY = Object.freeze({
  ARCHITECT: 'architect',
  FORGE: 'forge',
  SENTINEL: 'sentinel',
});

// Workflow-scoped system prompts: strictly narrower than the chat personas in
// server/index.mjs — each agent must only do its one job and never execute.
const AGENT_SYSTEM_PROMPT = Object.freeze({
  ARCHITECT:
    'You are ARCHITECT, the systems-design specialist of the NEXUS workflow engine. ' +
    'Turn the task into a concrete design: goals, architecture, components, data flow, ' +
    'API surface (if any), numbered implementation steps and edge cases. Design only — ' +
    'never write final implementation code, never execute commands, never assume access to the codebase.',
  FORGE:
    'You are FORGE, the engineering specialist of the NEXUS workflow engine. ' +
    'Implement strictly against the provided design specification. Return complete code ' +
    'with a short explanation of the key decisions. Never execute anything yourself.',
  SENTINEL:
    'You are SENTINEL, the security specialist of the NEXUS workflow engine. ' +
    'Review the provided material for vulnerabilities and weaknesses and give concrete, ' +
    'hardened recommendations. Review only — never modify files or run commands.',
});

const MAX_PROMPT_LENGTH = 50_000;
/** Gateway default for every workflow agent (ARCHITECT/FORGE/SENTINEL alike
 *  unless the call passes its own timeoutMs — SENTINEL does, via
 *  getSentinelTimeoutMs). Kept at 60000 ms for ARCHITECT/FORGE. */
export const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * SENTINEL-specific budget. Long-form security reviews routinely exceed the
 * 60s default that ARCHITECT/FORGE keep, so the review stage gets its own
 * timeout. Read from WORKFLOW_SENTINEL_TIMEOUT_MS at call time:
 *   - valid: finite positive integer, 1000..300000 ms (inclusive)
 *   - anything else (missing, non-numeric, fractional, <= 0, < 1000 or
 *     > 300000) falls back to SENTINEL_TIMEOUT_DEFAULT_MS.
 * The effective value therefore never exceeds the 300000 ms cap.
 * @see getSentinelTimeoutMs
 */
export const SENTINEL_TIMEOUT_DEFAULT_MS = 180_000;
const SENTINEL_TIMEOUT_MIN_MS = 1_000;
const SENTINEL_TIMEOUT_MAX_MS = 300_000;

/**
 * Resolve the SENTINEL review timeout in milliseconds.
 *
 * Reads WORKFLOW_SENTINEL_TIMEOUT_MS from `env` (defaults to process.env,
 * matching callAgent's read-at-call-time convention so an operator can
 * tune it without touching code). The value must be a finite positive
 * integer in [1000, 300000]; any invalid value falls back to
 * SENTINEL_TIMEOUT_DEFAULT_MS (180000). Never throws.
 *
 * @param {object} [env=process.env] environment map to read from (test hook)
 * @returns {number} valid sentinel timeout in ms (1000..300000)
 */
export function getSentinelTimeoutMs(env = process.env) {
  const source = (env && typeof env === 'object') ? env : {};
  const raw = source.WORKFLOW_SENTINEL_TIMEOUT_MS;
  const value = (typeof raw === 'number') ? raw : Number(typeof raw === 'string' ? raw.trim() : '');
  if (!Number.isInteger(value) || value < SENTINEL_TIMEOUT_MIN_MS || value > SENTINEL_TIMEOUT_MAX_MS) {
    return SENTINEL_TIMEOUT_DEFAULT_MS;
  }
  return value;
}

/** Raised for any agent id outside the workflow whitelist. Carries HTTP 400 semantics. */
export class UnknownAgentError extends RangeError {
  constructor(agentId) {
    super(`unknown workflow agent: ${JSON.stringify(agentId)} (allowed: ${WORKFLOW_AGENTS.join(', ')})`);
    this.name = 'UnknownAgentError';
    this.code = 'UNKNOWN_AGENT';
    this.status = 400;
  }
}

/** Raised when the LLM gateway env is not configured (secure default). Carries HTTP 503 semantics. */
export class AgentNotConfiguredError extends Error {
  constructor() {
    super('agent gateway is not configured (OPEN_WEBUI_URL is not set)');
    this.name = 'AgentNotConfiguredError';
    this.code = 'AGENT_NOT_CONFIGURED';
    this.status = 503;
  }
}

/** Raised when the upstream call fails or returns no usable content. Carries HTTP 502 semantics. */
export class AgentCallError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AgentCallError';
    this.code = 'AGENT_CALL_FAILED';
    this.status = 502;
  }
}

/**
 * Invoke one whitelisted workflow agent and return its text response.
 *
 * @param {string} agentId one of WORKFLOW_AGENTS (exact case)
 * @param {string} prompt  non-empty user prompt
 * @param {{model?: string, temperature?: number, timeoutMs?: number}} [options]
 * @returns {Promise<string>} trimmed non-empty response text
 * @throws {UnknownAgentError|TypeError|RangeError|AgentNotConfiguredError|AgentCallError}
 */
export async function callAgent(agentId, prompt, options) {
  if (typeof agentId !== 'string' || !AGENT_SET.has(agentId)) {
    throw new UnknownAgentError(agentId);
  }
  if (typeof prompt !== 'string' || prompt.trim() === '') {
    throw new TypeError('prompt must be a non-empty string');
  }
  if (prompt.length > MAX_PROMPT_LENGTH) {
    throw new RangeError(`prompt must be at most ${MAX_PROMPT_LENGTH} characters`);
  }

  const opts = options ?? {};
  const baseUrl = (process.env.OPEN_WEBUI_URL || '').trim().replace(/\/+$/, '');
  if (!baseUrl) throw new AgentNotConfiguredError();

  const apiKey = process.env.OPEN_WEBUI_API_KEY || '';
  const model = (typeof opts.model === 'string' && opts.model.length > 0 && opts.model.length <= 128)
    ? opts.model
    : AGENT_MODEL_KEY[agentId];
  const temperature = Number.isFinite(opts.temperature)
    ? Math.min(Math.max(opts.temperature, 0), 2)
    : 0.3;
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
    ? opts.timeoutMs
    : DEFAULT_TIMEOUT_MS;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(`${baseUrl}/api/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Key is only ever sent in the header — never logged or stored.
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model,
        temperature,
        stream: false,
        messages: [
          { role: 'system', content: AGENT_SYSTEM_PROMPT[agentId] },
          { role: 'user', content: prompt },
        ],
      }),
      signal: controller.signal,
    });
  } catch {
    const timedOut = controller.signal.aborted;
    throw new AgentCallError(
      timedOut ? `agent request timed out after ${timeoutMs}ms` : 'could not reach the chat service'
    );
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    // Deliberately do not read/echo the upstream error body — it may contain
    // secrets; surface the status code only.
    throw new AgentCallError(`agent service responded with HTTP ${response.status}`);
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new AgentCallError('agent service returned an invalid response body');
  }

  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || content.trim() === '') {
    throw new AgentCallError('agent service returned an empty response');
  }
  return content.trim();
}