/**
 * NEXUS multi-agent workflow engine — secure API routes (Phase 1D)
 *
 * A self-contained Express router that exposes the Phase 1C orchestrator
 * (orchestrator.mjs) over HTTP, reusing the same state machine (machine.mjs)
 * and SQLite store (database.mjs). It uses the same full-path style as
 * router.mjs (Phase 1B) so it can be mounted standalone — e.g.
 *
 *   import { workflowsApiRouter } from './workflows/routes.mjs';
 *   app.use(workflowsApiRouter);
 *
 * Endpoints
 *   POST   /api/workflows                 start a workflow (ARCHITECT design only)
 *   GET    /api/workflows                 list workflows (?limit=N, newest first)
 *   GET    /api/workflows/:id             fetch one workflow
 *   GET    /api/workflows/:id/events      full audit trail (?limit=N, oldest first)
 *   POST   /api/workflows/:id/approve     human gate -> DESIGN_APPROVED
 *   POST   /api/workflows/:id/implement   FORGE stage -> REVIEWING
 *   POST   /api/workflows/:id/review      SENTINEL stage -> AWAITING_FINAL_APPROVAL
 *   POST   /api/workflows/:id/complete    human final approval gate -> COMPLETED
 *   POST   /api/workflows/:id/reject      human rejection { "reason": "..." } -> REJECTED
 *   POST   /api/workflows/:id/cancel      human cancel -> CANCELLED
 *   GET    /api/workflows/:id/artifacts   full agent outputs (oldest first)
 *   GET    /api/workflows/:id/artifacts/:artifactId -> one full agent output
 *
 * Security model
 *   - EVERY route requires authentication. The expected bearer token comes
 *     from the WORKFLOW_API_TOKEN environment variable (never hardcoded).
 *     If it is not set the API is off by default and every route answers
 *     403 (secure default). Comparison is timing-safe; mismatches answer 401.
 *   - Auth runs before the JSON parser: unauthenticated requests never even
 *     get their body parsed.
 *   - Bodies are capped at 256 KB by this router's own JSON parser and
 *     strictly validated: unknown fields (e.g. an "agent" picker) are
 *     rejected with 400 — clients can never choose which agent runs.
 *   - Only the orchestrator is reachable. It invokes ARCHITECT for the
 *     design phase and NEVER auto-invokes FORGE or SENTINEL — FORGE runs
 *     only via the explicit /implement stage and SENTINEL only via the
 *     explicit /review stage (REVIEWING -> AWAITING_FINAL_APPROVAL).
 *   - No shell execution, no writes outside the workflow database, no CORS
 *     headers, no API keys and no stack traces in any response body.
 *   - Error mapping: 400 invalid input, 401/403 auth, 404 unknown workflow,
 *     409 illegal state transition (machine.mjs), 413 oversized body,
 *     502/503 agent-gateway/database failure, 500 generic.
 *
 * Integration: mounted in server/index.mjs via `app.use(workflowsApiRouter)`
 * (no prefix — routes are full paths). Unmatched paths fall through to the
 * host app's own 404/SPA handling; the router only defines
 * /api/workflows* routes, so it shadows no existing app routes.
 *
 * @module workflows/routes
 */
import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import * as db from './database.mjs';
import { WorkflowTransitionError } from './machine.mjs';
import {
  startWorkflow,
  approveDesign,
  runForge,
  getForgeOutput,
  runSentinel,
  getSentinelReview,
  completeWorkflow,
  rejectWorkflow,
  cancelWorkflow,
  WorkflowNotFoundError,
  WorkflowDesignError,
  WorkflowImplementationError,
  WorkflowReviewError,
} from './orchestrator.mjs';

/** Environment variable that holds the API token (never hardcoded here). */
export const AUTH_TOKEN_ENV = 'WORKFLOW_API_TOKEN';

/** Hard cap for JSON request bodies on this router (stricter than the app). */
const JSON_LIMIT = '256kb';
/** Numeric form of JSON_LIMIT, for the Content-Length guard below. */
const JSON_LIMIT_BYTES = 256 * 1024;

/** Route params longer than this are rejected before touching the store. */
const MAX_ID_LENGTH = 128;

// ---------------------------------------------------------------------------
// validation helpers (throw TypeError/RangeError -> mapped to 400 by wrap())
// ---------------------------------------------------------------------------

function validateId(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new TypeError('workflow id must be a non-empty string');
  }
  if (raw.length > MAX_ID_LENGTH) {
    throw new RangeError(`workflow id must be at most ${MAX_ID_LENGTH} characters`);
  }
  return raw;
}

/** Returns the parsed JSON body as a plain object (arrays/scalars are 400). */
function readObjectBody(req) {
  const body = req.body;
  if (body === undefined || body === null) return {};
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new TypeError('request body must be a JSON object');
  }
  return body;
}

/**
 * Rejects any field not on the allow-list. This is what guarantees clients
 * cannot smuggle in arbitrary agent ids, models, or execution switches.
 */
function assertOnlyKeys(body, allowed) {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      throw new RangeError(
        `unexpected field "${key}" — allowed fields: ${allowed.join(', ')}`
      );
    }
  }
}

function parseLimit(req) {
  if (req.query === undefined || req.query.limit === undefined) return undefined;
  const raw = req.query.limit;
  if (typeof raw !== 'string') return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 500) return undefined;
  return value;
}

// ---------------------------------------------------------------------------
// authentication middleware
// ---------------------------------------------------------------------------

function safeEqual(a, b) {
  const ab = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Send an auth rejection. Auth runs before the JSON parser, so a request
 * that carries a body has unread bytes on the wire; force-close such
 * connections so the client can never desync on a reused keep-alive socket.
 */
function authReject(req, res, status, payload) {
  if (req.headers['content-length'] || req.headers['transfer-encoding']) {
    res.set('connection', 'close');
  }
  res.status(status).json(payload);
}

/**
 * Bearer-token gate. The expected token is read from the environment on
 * every request (so it can be rotated / set per process), and:
 *   - unset token  -> 403 (API disabled by default — secure default)
 *   - no/wrong     -> 401 (message never reveals the expected token)
 * On success it calls next() to continue the chain. NOTE: Express middleware
 * must explicitly call next() to advance — a middleware that merely returns
 * (any value) silently terminates the chain, which would hang every request.
 */
function requireAuth(req, res, next) {
  const expected = (process.env[AUTH_TOKEN_ENV] || '').trim();
  if (!expected) {
    authReject(req, res, 403, {
      error: 'Forbidden',
      message: 'Workflow API is disabled: no authentication token is configured.',
    });
    return;
  }

  let presented = null;
  const authorization = req.headers.authorization;
  if (typeof authorization === 'string' && /^Bearer\s+\S+$/.test(authorization)) {
    presented = authorization.replace(/^Bearer\s+/i, '').trim();
  } else {
    const alt = req.headers['x-workflow-token'];
    if (typeof alt === 'string' && alt !== '') presented = alt;
  }
  if (!presented) {
    authReject(req, res, 401, {
      error: 'Unauthorized',
      message: 'A workflow API token is required (Authorization: Bearer <token>).',
    });
    return;
  }
  if (!safeEqual(presented, expected)) {
    authReject(req, res, 401, { error: 'Unauthorized', message: 'Invalid workflow API token.' });
    return;
  }
  next();
}

// ---------------------------------------------------------------------------
// error mapping (no stack traces, no keys, bounded messages)
// ---------------------------------------------------------------------------

/**
 * Wraps a route handler so every thrown error becomes a bounded, safe
 * JSON response. The full error is logged server-side only.
 */
function wrap(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      // Body-parser failures: 256KB limit and malformed JSON (this router's own parser).
      if (err && err.type === 'entity.too.large') {
        return res.status(413).json({ error: 'Payload too large.' });
      }
      if (err && (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && 'body' in err))) {
        return res.status(400).json({ error: 'Invalid JSON body.' });
      }
      if (err instanceof WorkflowTransitionError) {
        return res.status(409).json({
          error: err.message,
          from: err.from,
          to: err.to,
          allowed: err.allowed,
        });
      }
      if (err instanceof WorkflowNotFoundError) {
        return res.status(404).json({ error: 'Workflow not found.' });
      }
      if (err instanceof WorkflowDesignError) {
        const cause = err.cause;
        const status =
          cause && Number.isInteger(cause.status) ? cause.status : err.status;
        return res.status(status).json({ error: err.message, workflow_id: err.workflowId });
      }
      if (err instanceof WorkflowImplementationError) {
        return res.status(err.status).json({ error: err.message, workflow_id: err.workflowId });
      }
      if (err instanceof WorkflowReviewError) {
        return res.status(err.status).json({ error: err.message, workflow_id: err.workflowId });
      }
      if (err instanceof TypeError || err instanceof RangeError) {
        return res.status(400).json({ error: err.message });
      }
      if (err instanceof Error && /SQLITE|database is locked/i.test(err.message)) {
        console.error('[workflows:routes] database failure:', err.message);
        return res.status(503).json({ error: 'Database unavailable. Try again.' });
      }
      console.error('[workflows:routes] unexpected error:', err);
      return res.status(500).json({ error: 'Internal server error.' });
    }
  };
}

// ---------------------------------------------------------------------------
// router
// ---------------------------------------------------------------------------

export const workflowsApiRouter = express.Router();

// NOTE: every router-level middleware below is scoped to the
// '/api/workflows' prefix. This router is mounted at the app root (no
// mount prefix), so an UNSCOPED `router.use(...)` would sit in front of
// every app route — the SPA fallback, every other API — and the auth gate
// would reject them (or the parser/boundary would rewrite their behavior).
// Scoped, this router only touches /api/workflows* traffic; all other
// paths skip its middleware, match no route, and fall straight through to
// the host app's own chain (404/SPA included).
//
// Auth first (unauthenticated requests never reach the JSON parser),
// then a strict local body limit (stricter than the app-level one).
workflowsApiRouter.use('/api/workflows', requireAuth);

// Content-Length guard. In server/index.mjs the host app's looser
// express.json (16mb) runs BEFORE this router and sets req._body, which
// makes body-parser instances (including our scoped one below) skip
// re-parsing — our 256kb `limit` would be silently bypassed. Re-checking
// the declared Content-Length restores the 256KB contract regardless of
// how (or whether) the host parsed the body. (Chunked bodies without a
// declared length are still capped by whatever parser actually ran.)
workflowsApiRouter.use('/api/workflows', (req, res, next) => {
  const len = Number(req.headers['content-length']);
  if (Number.isFinite(len) && len > JSON_LIMIT_BYTES) {
    return res.status(413).json({ error: 'Payload too large.' });
  }
  next();
});

workflowsApiRouter.use('/api/workflows', express.json({ limit: JSON_LIMIT }));

// Self-contained error boundary for the parser (middleware errors bypass
// route handlers), so this router behaves identically mounted anywhere:
// 413 for >256KB, 400 for malformed JSON, JSON-shaped responses either way.
// Non-parser errors are re-thrown to the host app's error handling.
workflowsApiRouter.use('/api/workflows', (err, _req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Payload too large.' });
  }
  if (err && (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && 'body' in err))) {
    return res.status(400).json({ error: 'Invalid JSON body.' });
  }
  next(err);
});

/**
 * Start a workflow: ARCHITECT produces a design, then the workflow parks at
 * AWAITING_DESIGN_APPROVAL. FORGE/SENTINEL are never invoked from here.
 */
workflowsApiRouter.post(
  '/api/workflows',
  wrap(async (req, res) => {
    const body = readObjectBody(req);
    assertOnlyKeys(body, ['request']); // no "agent", no "model", no "run"...
    const result = await startWorkflow(body.request);
    const row = db.getWorkflow(result.id);
    res.status(201).json({ ...row, design: result.design });
  })
);

/** List workflows (newest first), optionally capped. */
workflowsApiRouter.get(
  '/api/workflows',
  wrap((req, res) => {
    const limit = parseLimit(req);
    const rows = db.listWorkflows();
    res.json(limit === undefined ? rows : rows.slice(0, limit));
  })
);

/** Fetch one workflow by id. */
workflowsApiRouter.get(
  '/api/workflows/:id',
  wrap((req, res) => {
    const id = validateId(req.params.id);
    const workflow = db.getWorkflow(id);
    if (!workflow) return res.status(404).json({ error: 'Workflow not found.' });
    res.json(workflow);
  })
);

/** Full audit trail for one workflow (oldest first), optionally capped. */
workflowsApiRouter.get(
  '/api/workflows/:id/events',
  wrap((req, res) => {
    const id = validateId(req.params.id);
    const workflow = db.getWorkflow(id);
    if (!workflow) return res.status(404).json({ error: 'Workflow not found.' });
    const limit = parseLimit(req);
    const rows = db.getWorkflowEvents(id);
    res.json(limit === undefined ? rows : rows.slice(0, limit));
  })
);

/**
 * Human approval gate: AWAITING_DESIGN_APPROVAL -> DESIGN_APPROVED.
 * Explicitly required — nothing in this engine auto-advances past here.
 */
workflowsApiRouter.post(
  '/api/workflows/:id/approve',
  wrap((req, res) => {
    const id = validateId(req.params.id);
    assertOnlyKeys(readObjectBody(req), []); // approve takes no body
    res.json(approveDesign(id));
  })
);

/**
 * Implementation stage: DESIGN_APPROVED -> IMPLEMENTING -> REVIEWING (FORGE).
 * Body is optional: {} or { "instruction": "..." } (free text, ≤ 5000 chars).
 * FORGE's output is persisted as a FORGE_OUTPUT event when it fits the event
 * cap, or IN FULL in workflow_artifacts (retrievable via GET .../artifacts)
 * with the event carrying a bounded reference; it is never executed and
 * never written to disk. `implementation` below always holds the FULL text.
 */
workflowsApiRouter.post(
  '/api/workflows/:id/implement',
  wrap(async (req, res) => {
    const id = validateId(req.params.id);
    const body = readObjectBody(req);
    assertOnlyKeys(body, ['instruction']); // no "agent", no "model", no "run"...
    let instruction;
    if (body.instruction !== undefined) {
      if (typeof body.instruction !== 'string' || body.instruction.trim() === '') {
        throw new TypeError('instruction must be a non-empty string');
      }
      if (body.instruction.length > 5_000) {
        throw new RangeError('instruction must be at most 5000 characters');
      }
      instruction = body.instruction;
    }
    const updated = await runForge(id, instruction === undefined ? {} : { instruction });
    const forge = getForgeOutput(id); // full text — inline event or artifact
    res.status(201).json({
      id,
      state: updated.status,
      implementation: forge.content,
      artifact_id: forge.artifactId,
    });
  })
);

/**
 * Review stage: REVIEWING -> AWAITING_FINAL_APPROVAL (SENTINEL).
 * Explicit, human-triggered — nothing auto-advances past REVIEWING. Takes NO
 * body: the client can never pick an agent, a model, a file, or an
 * instruction. SENTINEL reviews the request + full design + full
 * implementation as untrusted data (read-only — it executes nothing and
 * writes nothing), then the workflow parks at AWAITING_FINAL_APPROVAL for a
 * human decision. `review` below always holds the FULL review text (inline
 * event copy or artifact content); `artifact_id` is set only when the
 * review was large enough to be stored in workflow_artifacts.
 */
workflowsApiRouter.post(
  '/api/workflows/:id/review',
  wrap(async (req, res) => {
    const id = validateId(req.params.id);
    assertOnlyKeys(readObjectBody(req), []); // review takes no body
    const updated = await runSentinel(id);
    const review = getSentinelReview(id); // full text — inline event or artifact
    res.status(201).json({
      id,
      state: updated.status,
      review: review.content,
      artifact_id: review.artifactId,
    });
  })
);

/**
 * Final human approval gate: AWAITING_FINAL_APPROVAL -> COMPLETED.
 * Explicit and human-triggered only — nothing in this engine auto-completes a
 * workflow. Takes NO body, so the client cannot smuggle an agent, a model, a
 * deployment switch, or an instruction. No agent is invoked, no generated code
 * is executed, no project file is modified, and no deployment is triggered.
 * It records a FINAL_APPROVED audit event and transitions the row to its
 * terminal COMPLETED state, preserving every existing event and artifact.
 * Completion from any other state (including a repeat) is rejected with 409.
 */
workflowsApiRouter.post(
  '/api/workflows/:id/complete',
  wrap((req, res) => {
    const id = validateId(req.params.id);
    assertOnlyKeys(readObjectBody(req), []); // complete takes no body
    res.json(completeWorkflow(id));
  })
);

/**
 * Human rejection with a mandatory reason:
 * {AWAITING_DESIGN_APPROVAL, DESIGN_APPROVED, REVIEWING, AWAITING_FINAL_APPROVAL} -> REJECTED.
 */
workflowsApiRouter.post(
  '/api/workflows/:id/reject',
  wrap((req, res) => {
    const id = validateId(req.params.id);
    const body = readObjectBody(req);
    assertOnlyKeys(body, ['reason']);
    const updated = rejectWorkflow(id, body.reason); // validates reason (400)
    res.json(updated);
  })
);

/** Human cancellation: any active state -> CANCELLED. */
workflowsApiRouter.post(
  '/api/workflows/:id/cancel',
  wrap((req, res) => {
    const id = validateId(req.params.id);
    assertOnlyKeys(readObjectBody(req), []); // cancel takes no body
    res.json(cancelWorkflow(id));
  })
);

/**
 * Full agent outputs for one workflow (oldest first). Outputs that fit the
 * audit event cap live inline in event `details`; larger ones are stored
 * IN FULL here and referenced by their FORGE_OUTPUT / DESIGN_PROPOSED
 * events. The artifact `id` matches the events' `artifact_id` field.
 */
workflowsApiRouter.get(
  '/api/workflows/:id/artifacts',
  wrap((req, res) => {
    const id = validateId(req.params.id);
    const workflow = db.getWorkflow(id);
    if (!workflow) return res.status(404).json({ error: 'Workflow not found.' });
    res.json(db.getWorkflowArtifacts(id));
  })
);

/**
 * Fetch one artifact by id. The id must belong to the workflow in the URL —
 * an artifact of another workflow (or an unknown id) answers 404, so
 * cross-workflow probing reveals nothing.
 */
workflowsApiRouter.get(
  '/api/workflows/:id/artifacts/:artifactId',
  wrap((req, res) => {
    const id = validateId(req.params.id);
    const artifactId = validateId(req.params.artifactId);
    const workflow = db.getWorkflow(id);
    if (!workflow) return res.status(404).json({ error: 'Workflow not found.' });
    const artifact = db.getArtifact(artifactId);
    if (!artifact || artifact.workflow_id !== id) {
      return res.status(404).json({ error: 'Artifact not found.' });
    }
    res.json(artifact);
  })
);

export default workflowsApiRouter;