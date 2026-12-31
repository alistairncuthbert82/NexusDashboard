/**
 * NEXUS multi-agent workflow engine — API router (Phase 1B)
 *
 * Standalone Express router over the SQLite workflow store (database.mjs)
 * with the status state machine (machine.mjs) enforcing legal transitions.
 * Zero agent calls, zero terminal execution — pure persistence + validation.
 *
 * Endpoints (full paths so the router is self-contained):
 *   POST   /api/workflows                 create a workflow
 *   GET    /api/workflows                 list workflows (?limit=N, newest first)
 *   GET    /api/workflows/:id             fetch one workflow
 *   PATCH  /api/workflows/:id/status      transition status { "status": "..." }
 *   GET    /api/workflows/:id/events      audit trail (?limit=N, oldest first)
 *   POST   /api/workflows/:id/events      append an event { event_type, agent?, details? }
 *   GET    /api/workflows/_meta/statuses  statuses + allowed transitions
 *
 * Status mapping: 400 bad input · 404 unknown workflow · 409 illegal
 * transition · 500 unexpected · 503 database unavailable.
 *
 * Mounted in server/index.mjs (`app.use(workflowsRouter)`) and usable on
 * its own (tests, future microservice split).
 *
 * @module workflows/router
 */

import express from 'express';
import * as db from './database.mjs';
import { WORKFLOW_STATUSES } from './database.mjs';
import { ALLOWED_TRANSITIONS, WorkflowTransitionError, assertTransition } from './machine.mjs';

const STATUS_SET = new Set(WORKFLOW_STATUSES);
const STATUS_LIST = WORKFLOW_STATUSES.join(', ');

export const workflowsRouter = express.Router();

// Inside server/index.mjs the app-level express.json() has already parsed
// req.body (express skips re-parsing, so this is a no-op). Standalone it
// keeps payloads bounded — workflow input is text; 256 KB is generous.
workflowsRouter.use(express.json({ limit: '256kb' }));

/**
 * Run a synchronous handler, mapping domain errors to HTTP responses so
 * raw stacks never reach clients or the app-level error handler.
 */
const wrap = (fn) => (req, res) => {
  try {
    fn(req, res);
  } catch (err) {
    if (err instanceof WorkflowTransitionError) {
      res.status(409).json({ error: err.message, from: err.from, to: err.to, allowed: err.allowed });
      return;
    }
    if (err instanceof TypeError || err instanceof RangeError) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof Error && /^workflow not found/i.test(err.message)) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }
    if (err instanceof Error && /SQLITE|database is locked/i.test(err.message)) {
      res.status(503).json({ error: 'Database unavailable. Try again.' });
      return;
    }
    console.error('[workflows] unexpected error:', err);
    res.status(500).json({ error: 'Internal server error.' });
  }
};

/** Fetch a workflow or send 404; returns the row on success. */
function requireWorkflow(res, id) {
  const wf = db.getWorkflow(id);
  if (!wf) {
    res.status(404).json({ error: 'Workflow not found.' });
    return null;
  }
  return wf;
}

/** Optional ?limit=N query param -> positive integer or undefined. */
function parseLimit(req) {
  const raw = req.query.limit;
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new RangeError('limit must be a positive integer');
  return n;
}

// ── Workflows ────────────────────────────────────────────────────────────

/** POST /api/workflows — { "request": "..." } -> 201 + workflow row */
workflowsRouter.post('/api/workflows', wrap((req, res) => {
  const workflow = db.createWorkflow(req.body?.request);
  res.status(201).json(workflow);
}));

/** GET /api/workflows?limit=N -> 200 + array (newest first) */
workflowsRouter.get('/api/workflows', wrap((req, res) => {
  const limit = parseLimit(req);
  const rows = db.listWorkflows(); // DB caps at 100 rows, newest first
  res.json(limit === undefined ? rows : rows.slice(0, limit));
}));

/** GET /api/workflows/:id -> 200 + row | 404 */
workflowsRouter.get('/api/workflows/:id', wrap((req, res) => {
  const workflow = requireWorkflow(res, req.params.id);
  if (workflow) res.json(workflow);
}));

/**
 * PATCH /api/workflows/:id/status — { "status": "DESIGNING" }
 * 200 + updated row | 400 bad status | 404 unknown id | 409 illegal step
 */
workflowsRouter.patch('/api/workflows/:id/status', wrap((req, res) => {
  const workflow = requireWorkflow(res, req.params.id);
  if (!workflow) return;
  const next = req.body?.status;
  if (typeof next !== 'string' || !STATUS_SET.has(next)) {
    throw new RangeError(`status must be one of: ${STATUS_LIST}`);
  }
  assertTransition(workflow.status, next); // 409 via WorkflowTransitionError
  const updated = db.updateWorkflowStatus(workflow.id, next);
  res.json(updated);
}));

// ── Audit events ─────────────────────────────────────────────────────────

/** GET /api/workflows/:id/events?limit=N -> 200 + array (oldest first) */
workflowsRouter.get('/api/workflows/:id/events', wrap((req, res) => {
  const workflow = requireWorkflow(res, req.params.id);
  if (!workflow) return;
  const limit = parseLimit(req);
  const rows = db.getWorkflowEvents(workflow.id);
  res.json(limit === undefined ? rows : rows.slice(0, limit));
}));

/**
 * POST /api/workflows/:id/events — { event_type, agent?, details? }
 * -> 201 + event row (agent / details may be null; event_type free-form)
 */
workflowsRouter.post('/api/workflows/:id/events', wrap((req, res) => {
  const workflow = requireWorkflow(res, req.params.id);
  if (!workflow) return;
  const body = req.body ?? {};
  const event = db.addWorkflowEvent(
    workflow.id,
    body.event_type,
    body.agent ?? null,
    body.details ?? null,
  );
  res.status(201).json(event);
}));

/**
 * GET /api/workflows/_meta/statuses -> 200 + { statuses, transitions }
 * (Static segment — Express 5 matches it ahead of /:id.)
 */
workflowsRouter.get('/api/workflows/_meta/statuses', (req, res) => {
  res.json({ statuses: WORKFLOW_STATUSES, transitions: ALLOWED_TRANSITIONS });
});

export default workflowsRouter;