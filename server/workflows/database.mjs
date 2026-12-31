// server/workflows/database.mjs
//
// Phase 1A — NEXUS safe multi-agent workflow engine: persistence layer.
//
// Standalone SQLite module (node:sqlite, zero external dependencies) that
// owns the `workflows`, `workflow_events` and `workflow_artifacts` tables in
// /app/data/workflows.db — the same Docker volume the PIXEL image store in
// server/index.mjs uses, so history survives container restarts.
//
// Conventions (mirroring server/index.mjs):
//   - DB file on the /app/data Docker volume; override the directory with
//     WORKFLOW_DATA_DIR for local/test runs.
//   - Tables created idempotently on import (CREATE TABLE IF NOT EXISTS).
//   - Every query is parameterised through prepared statements — user input
//     is never interpolated into SQL.
//   - INTEGER millisecond-epoch timestamps.
//
// Scope guards (Phase 1A): no agent calls, no terminal execution, no API
// routes. This module only owns the three tables above in workflows.db.

import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = process.env.WORKFLOW_DATA_DIR || '/app/data';
export const DB_PATH = path.join(DATA_DIR, 'workflows.db');

// The only statuses a workflow may ever hold.
export const WORKFLOW_STATUSES = Object.freeze([
  'CREATED',
  'DESIGNING',
  'AWAITING_DESIGN_APPROVAL',
  'DESIGN_APPROVED',
  'IMPLEMENTING',
  'REVIEWING',
  'AWAITING_FINAL_APPROVAL',
  'COMPLETED',
  'REJECTED',
  'FAILED',
  'CANCELLED',
]);
const STATUS_SET = new Set(WORKFLOW_STATUSES);

// Input limits (defense in depth; values are still bound as parameters).
const MAX_REQUEST_LENGTH = 50_000;
const MAX_AGENT_LENGTH = 128;
const MAX_EVENT_TYPE_LENGTH = 128;
export const MAX_DETAILS_LENGTH = 10_000; // hard cap for a single audit event `details`
// Artifacts exist precisely to hold MORE than an event detail can; the cap
// is generous (agent outputs already live in memory once returned) but keeps
// pathologically large payloads from bloating the SQLite file.
export const MAX_ARTIFACT_CONTENT_LENGTH = 2_000_000;
const MAX_ID_LENGTH = 128;

function assertNonEmptyString(value, name, maxLength) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`${name} must be a non-empty string (got ${typeof value})`);
  }
  if (value.length > maxLength) {
    throw new RangeError(`${name} must be at most ${maxLength} characters`);
  }
  return value;
}

// Null/undefined are allowed (stored as NULL); anything else must be a
// non-empty string. Objects must be JSON.stringify'd by the caller.
function assertNullableString(value, name, maxLength) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`${name} must be a non-empty string or null`);
  }
  if (value.length > maxLength) {
    throw new RangeError(`${name} must be at most ${maxLength} characters`);
  }
  return value;
}

// ── Schema (idempotent) ──────────────────────────────────────────────────────
mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS workflows (
    id TEXT PRIMARY KEY,
    request TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS workflow_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workflow_id TEXT NOT NULL
      REFERENCES workflows(id) ON DELETE RESTRICT,
    event_type TEXT NOT NULL,
    agent TEXT,
    details TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS workflow_artifacts (
    id TEXT PRIMARY KEY,
    workflow_id TEXT NOT NULL
      REFERENCES workflows(id) ON DELETE RESTRICT,
    agent TEXT NOT NULL,
    artifact_type TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_workflows_created_at
    ON workflows (created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_workflow_events_workflow_id
    ON workflow_events (workflow_id, created_at, id);
  CREATE INDEX IF NOT EXISTS idx_workflow_artifacts_workflow_id
    ON workflow_artifacts (workflow_id, created_at, id);
`);

// Parameterised prepared statements (user input is never interpolated into SQL).
const stmtInsertWorkflow = db.prepare(
  'INSERT INTO workflows (id, request, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
);
const stmtGetWorkflow = db.prepare(
  'SELECT id, request, status, created_at, updated_at FROM workflows WHERE id = ?'
);
const stmtListWorkflows = db.prepare(
  'SELECT id, request, status, created_at, updated_at FROM workflows ORDER BY created_at DESC, id DESC LIMIT 100'
);
const stmtUpdateStatus = db.prepare(
  'UPDATE workflows SET status = ?, updated_at = ? WHERE id = ?'
);
const stmtInsertEvent = db.prepare(
  'INSERT INTO workflow_events (workflow_id, event_type, agent, details, created_at) VALUES (?, ?, ?, ?, ?)'
);
const stmtGetEvent = db.prepare(
  'SELECT id, workflow_id, event_type, agent, details, created_at FROM workflow_events WHERE id = ?'
);
const stmtListEvents = db.prepare(
  'SELECT id, workflow_id, event_type, agent, details, created_at FROM workflow_events WHERE workflow_id = ? ORDER BY created_at ASC, id ASC'
);
const stmtInsertArtifact = db.prepare(
  'INSERT INTO workflow_artifacts (id, workflow_id, agent, artifact_type, content, created_at) VALUES (?, ?, ?, ?, ?, ?)'
);
const stmtGetArtifact = db.prepare(
  'SELECT id, workflow_id, agent, artifact_type, content, created_at FROM workflow_artifacts WHERE id = ?'
);
const stmtListArtifacts = db.prepare(
  'SELECT id, workflow_id, agent, artifact_type, content, created_at FROM workflow_artifacts WHERE workflow_id = ? ORDER BY created_at ASC, id ASC'
);

// ── Public API ───────────────────────────────────────────────────────────────
/**
 * Create a new workflow in CREATED state and log the initial event.
 * Returns the stored workflow row.
 */
export function createWorkflow(request) {
  assertNonEmptyString(request, 'request', MAX_REQUEST_LENGTH);
  const id = randomUUID();
  const now = Date.now();
  try {
    db.exec('BEGIN');
    stmtInsertWorkflow.run(id, request.trim(), 'CREATED', now, now);
    stmtInsertEvent.run(id, 'WORKFLOW_CREATED', null, null, now);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore rollback failure */ }
    throw err;
  }
  return getWorkflow(id);
}

/**
 * Fetch a single workflow by id. Returns the row, or null if not found.
 */
export function getWorkflow(id) {
  assertNonEmptyString(id, 'id', MAX_ID_LENGTH);
  return stmtGetWorkflow.get(id) ?? null;
}

/**
 * List up to 100 most recent workflows, newest first.
 */
export function listWorkflows() {
  return stmtListWorkflows.all();
}

/**
 * Transition a workflow to one of the allowed statuses and log a
 * STATUS_CHANGED event carrying the previous status.
 * Returns the updated workflow row.
 */
export function updateWorkflowStatus(id, status) {
  assertNonEmptyString(id, 'id', MAX_ID_LENGTH);
  if (typeof status !== 'string' || !STATUS_SET.has(status)) {
    throw new RangeError(
      `status must be one of: ${WORKFLOW_STATUSES.join(', ')} (got ${JSON.stringify(status)})`
    );
  }
  const existing = stmtGetWorkflow.get(id);
  if (!existing) throw new Error(`workflow not found: ${id}`);
  const now = Date.now();
  try {
    db.exec('BEGIN');
    stmtUpdateStatus.run(status, now, id);
    stmtInsertEvent.run(
      id,
      'STATUS_CHANGED',
      null,
      JSON.stringify({ from: existing.status, to: status }),
      now
    );
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore rollback failure */ }
    throw err;
  }
  return getWorkflow(id);
}

/**
 * Append an audit event to a workflow's event log.
 * agent and details may be null; details must be a pre-serialised string
 * (JSON.stringify objects in the caller). Returns the stored event row.
 */
export function addWorkflowEvent(workflowId, event_type, agent, details) {
  assertNonEmptyString(workflowId, 'workflowId', MAX_ID_LENGTH);
  assertNonEmptyString(event_type, 'event_type', MAX_EVENT_TYPE_LENGTH);
  const storedAgent = assertNullableString(agent, 'agent', MAX_AGENT_LENGTH);
  const storedDetails = assertNullableString(details, 'details', MAX_DETAILS_LENGTH);
  if (!stmtGetWorkflow.get(workflowId)) {
    throw new Error(`workflow not found: ${workflowId}`);
  }
  const now = Date.now();
  const result = stmtInsertEvent.run(workflowId, event_type, storedAgent, storedDetails, now);
  return stmtGetEvent.get(result.lastInsertRowid);
}

/**
 * Fetch a workflow's full event log, oldest first.
 */
export function getWorkflowEvents(workflowId) {
  assertNonEmptyString(workflowId, 'workflowId', MAX_ID_LENGTH);
  return stmtListEvents.all(workflowId);
}

// ── Artifacts (full agent outputs that are too large for audit events) ─────

/**
 * Store a full agent output (design / implementation) against a workflow.
 * Returns the stored artifact row.
 *
 * Content must fit in MAX_ARTIFACT_CONTENT_LENGTH (2 MB) — agent outputs
 * already live in memory once the LLM returns them, so the cap only guards
 * against pathological payloads.
 */
export function saveArtifact(workflowId, agent, artifactType, content) {
  assertNonEmptyString(workflowId, 'workflowId', MAX_ID_LENGTH);
  if (!stmtGetWorkflow.get(workflowId)) {
    throw new Error(`workflow not found: ${workflowId}`);
  }
  assertNonEmptyString(agent, 'agent', MAX_AGENT_LENGTH);
  assertNonEmptyString(artifactType, 'artifact_type', MAX_EVENT_TYPE_LENGTH);
  if (typeof content !== 'string' || content === '') {
    throw new TypeError('content must be a non-empty string');
  }
  if (content.length > MAX_ARTIFACT_CONTENT_LENGTH) {
    throw new RangeError(`artifact content must be at most ${MAX_ARTIFACT_CONTENT_LENGTH} characters`);
  }
  const id = randomUUID();
  stmtInsertArtifact.run(id, workflowId, agent, artifactType, content, Date.now());
  return stmtGetArtifact.get(id);
}

/**
 * Fetch a single artifact by id. Returns the row, or null if not found.
 */
export function getArtifact(id) {
  assertNonEmptyString(id, 'id', MAX_ID_LENGTH);
  return stmtGetArtifact.get(id) ?? null;
}

/**
 * Fetch a workflow's artifacts, oldest first.
 */
export function getWorkflowArtifacts(workflowId) {
  assertNonEmptyString(workflowId, 'workflowId', MAX_ID_LENGTH);
  return stmtListArtifacts.all(workflowId);
}

/**
 * Release the SQLite connection (for tests / shutdown).
 */
export function close() {
  db.close();
}