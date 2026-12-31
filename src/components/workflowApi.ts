/**
 * Shared client for the multi-agent workflow registry REST API
 * (server/workflows/routes.mjs). Types mirror the SQLite schema in
 * server/workflows/database.mjs and the 11-status lifecycle in
 * server/workflows/machine.mjs exactly.
 *
 * SECURITY — NO CREDENTIALS, BY DESIGN:
 * The workflow API is gated server-side: every request must present a
 * bearer token matching the server's WORKFLOW_API_TOKEN, and this codebase
 * has NO server-side browser session (no cookie, no JWT) to derive one
 * from. Unlike the opt-in FORGE panel (see forgeApi.ts), inlining a
 * VITE_* workflow token into this bundle would leak it to every visitor
 * and defeat the gate, so this client deliberately attaches NO
 * Authorization header and carries NO token. Instead it reports the
 * server's access decision (200 / 401 / 403 / offline) to the UI, which
 * renders an honest locked state with every action button disabled.
 * The endpoints are same-origin only (no CORS headers are ever emitted),
 * so a cross-origin caller cannot reach them either.
 */

export type WorkflowStatus =
  | 'CREATED'
  | 'DESIGNING'
  | 'AWAITING_DESIGN_APPROVAL'
  | 'DESIGN_APPROVED'
  | 'IMPLEMENTING'
  | 'REVIEWING'
  | 'AWAITING_FINAL_APPROVAL'
  | 'COMPLETED'
  | 'REJECTED'
  | 'FAILED'
  | 'CANCELLED';

export type ArtifactType = 'DESIGN' | 'IMPLEMENTATION' | 'REVIEW';

export interface WorkflowRow {
  id: string;
  request: string;
  status: WorkflowStatus;
  created_at: string;
  updated_at: string;
}

export interface WorkflowEventRow {
  id: number;
  workflow_id: string;
  event_type: string;
  agent: string | null;
  details: string | null;
  created_at: string;
}

export interface WorkflowArtifactRow {
  id: number;
  workflow_id: string;
  agent: string;
  artifact_type: ArtifactType;
  content: string;
  created_at: string;
}

/** Error carrying the HTTP status so the UI can map 401/403/404/409/5xx to user-facing text. */
export class WorkflowApiError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'WorkflowApiError';
    this.status = status;
  }
}

/** User-facing fallback messages when the server did not send one of its own. */
const STATUS_MESSAGES: Record<number, string> = {
  400: 'Malformed request — the server rejected the payload.',
  401: 'Unauthorised — workflow data requires an authenticated server session.',
  403: 'Workflow API disabled — the server has no workflow token configured.',
  404: 'Not found — this workflow does not exist (or was never created).',
  409: 'Invalid state transition — the workflow is not in the required state.',
  413: 'Request too large.',
  500: 'Internal error in the workflow engine.',
  502: 'Agent gateway failure — the upstream agent did not respond.',
  503: 'Service temporarily unavailable — please retry.',
};

function userMessage(status: number, serverMessage: string | null): string {
  if (serverMessage) return serverMessage;
  return STATUS_MESSAGES[status] ?? `Workflow API error (HTTP ${status}).`;
}

/**
 * fetch() wrapper for the workflow API. Deliberately attaches NO
 * Authorization header and NO token — see the module security note above.
 * Exported for tests.
 */
export function workflowFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(url, { ...init, headers });
}

async function readJson<T>(res: Response): Promise<T> {
  if (res.ok) {
    try {
      return (await res.json()) as T;
    } catch {
      throw new WorkflowApiError('Malformed JSON from the workflow API.', res.status);
    }
  }
  // Server errors are shaped as { "error": "..." } (sanitised, no stack traces).
  let serverMessage: string | null = null;
  try {
    const body = (await res.json()) as { error?: unknown };
    if (body && typeof body.error === 'string' && body.error.trim() !== '') {
      serverMessage = body.error;
    }
  } catch {
    // non-JSON error body — fall back to the status-code message
  }
  throw new WorkflowApiError(userMessage(res.status, serverMessage), res.status);
}

/* ── Read-only registry endpoints ──────────────────────────────────────── */

export function listWorkflows(signal?: AbortSignal): Promise<WorkflowRow[]> {
  return workflowFetch('/api/workflows', { signal }).then((res) => readJson<WorkflowRow[]>(res));
}

export function getWorkflow(id: string, signal?: AbortSignal): Promise<WorkflowRow> {
  return workflowFetch(`/api/workflows/${id}`, { signal }).then((res) => readJson<WorkflowRow>(res));
}

export function getWorkflowEvents(id: string, signal?: AbortSignal): Promise<WorkflowEventRow[]> {
  return workflowFetch(`/api/workflows/${id}/events`, { signal }).then((res) =>
    readJson<WorkflowEventRow[]>(res)
  );
}

export function getWorkflowArtifacts(id: string, signal?: AbortSignal): Promise<WorkflowArtifactRow[]> {
  return workflowFetch(`/api/workflows/${id}/artifacts`, { signal }).then((res) =>
    readJson<WorkflowArtifactRow[]>(res)
  );
}

/* ── Lifecycle action endpoints ──────────────────────────────────────────── */

/** FORGE stage response: DESIGN_APPROVED -> IMPLEMENTING -> REVIEWING. */
export interface ForgeResult {
  id: string;
  state: WorkflowStatus;
  implementation: string;
  artifact_id: number | null;
}

/** SENTINEL stage response: REVIEWING -> AWAITING_FINAL_APPROVAL. */
export interface SentinelResult {
  id: string;
  state: WorkflowStatus;
  review: string;
  artifact_id: number | null;
}

/** JSON POST helper (2xx only — errors surface as WorkflowApiError with status). */
function postJson<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  return workflowFetch(url, {
    method: 'POST',
    body: JSON.stringify(body ?? {}),
    signal,
  }).then((res) => readJson<T>(res));
}

/**
 * Start a workflow: POST /api/workflows with { request }. The server runs
 * ARCHITECT's design phase only and parks the row at
 * AWAITING_DESIGN_APPROVAL — FORGE/SENTINEL are never invoked from here.
 */
export function createWorkflow(request: string, signal?: AbortSignal): Promise<WorkflowRow> {
  const trimmed = (request ?? '').trim();
  if (trimmed === '') {
    return Promise.reject(new WorkflowApiError('Workflow request must be a non-empty string.'));
  }
  return postJson<WorkflowRow>('/api/workflows', { request: trimmed }, signal);
}

/** Human gate: AWAITING_DESIGN_APPROVAL -> DESIGN_APPROVED. Takes no body. */
export function approveDesign(id: string, signal?: AbortSignal): Promise<WorkflowRow> {
  return postJson<WorkflowRow>(`/api/workflows/${id}/approve`, {}, signal);
}

/**
 * Implementation stage (FORGE): DESIGN_APPROVED -> IMPLEMENTING -> REVIEWING.
 * Body is optional free text; the server caps it at 5000 characters.
 */
export function runForge(
  id: string,
  instruction?: string,
  signal?: AbortSignal
): Promise<ForgeResult> {
  const trimmed = (instruction ?? '').trim();
  return postJson<ForgeResult>(
    `/api/workflows/${id}/implement`,
    trimmed === '' ? {} : { instruction: trimmed },
    signal
  );
}

/** Review stage (SENTINEL): REVIEWING -> AWAITING_FINAL_APPROVAL. Takes no body. */
export function runSentinel(id: string, signal?: AbortSignal): Promise<SentinelResult> {
  return postJson<SentinelResult>(`/api/workflows/${id}/review`, {}, signal);
}

/** Final human gate: AWAITING_FINAL_APPROVAL -> COMPLETED. Takes no body. */
export function finalApprove(id: string, signal?: AbortSignal): Promise<WorkflowRow> {
  return postJson<WorkflowRow>(`/api/workflows/${id}/complete`, {}, signal);
}

/** Human rejection with a mandatory reason -> REJECTED (validated server-side). */
export function rejectWorkflow(id: string, reason: string, signal?: AbortSignal): Promise<WorkflowRow> {
  const trimmed = (reason ?? '').trim();
  if (trimmed === '') {
    return Promise.reject(new WorkflowApiError('A rejection reason is required.'));
  }
  return postJson<WorkflowRow>(`/api/workflows/${id}/reject`, { reason: trimmed }, signal);
}

/** Human cancellation: any active state -> CANCELLED. Takes no body. */
export function cancelWorkflow(id: string, signal?: AbortSignal): Promise<WorkflowRow> {
  return postJson<WorkflowRow>(`/api/workflows/${id}/cancel`, {}, signal);
}
