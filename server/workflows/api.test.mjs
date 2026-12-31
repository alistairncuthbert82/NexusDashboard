/**
 * Phase 1B API tests — NEXUS multi-agent workflow engine
 *
 * Run: node server/workflows/api.test.mjs
 *
 * Boots the standalone router (server/workflows/router.mjs) on an ephemeral
 * port against a throwaway SQLite DB in the OS temp dir, then exercises
 * every endpoint + the state machine over real HTTP (global fetch).
 * No external test framework, zero new dependencies.
 *
 * Covers:
 *   [0] state machine unit checks (transitions, terminal states)
 *   [1] workflow CRUD endpoints (201/200/400/404, ?limit)
 *   [2] status lifecycle over HTTP (200 valid / 409 illegal / 400 invalid)
 *   [3] audit events over HTTP (201/200/400/404)
 *   [4] router safety (malformed JSON, unknown routes, meta endpoint)
 */

import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import express from 'express';

// Fresh temp DB — must be set BEFORE the router module loads (it resolves
// its DB path at import time), hence the dynamic imports below.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-workflows-api-test-'));
process.env.WORKFLOW_DATA_DIR = tmpDir;

const { workflowsRouter } = await import('./router.mjs');
const db = await import('./database.mjs');
const machine = await import('./machine.mjs');

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL  ${name}\n        ${String(err.message).replace(/\n/g, '\n        ')}`);
  }
}

// Minimal express app mimicking server/index.mjs (json parser + router).
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(workflowsRouter);
// Mirror index.mjs's central error handler so JSON parse failures (bad
// syntax, JSON `null`) become 400 JSON responses exactly like in prod.
app.use((err, req, res, _next) => {
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: 'Invalid JSON body.' });
    return;
  }
  const status = Number.isInteger(err.status) ? err.status : 500;
  res.status(status).json({ error: status >= 500 ? 'Internal server error.' : err.message || 'Error' });
});

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;

async function api(method, urlPath, body) {
  const res = await fetch(base + urlPath, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON body (e.g. express default 400 HTML) */
  }
  return { status: res.status, data };
}

console.log('\n[0] State machine (unit)');

await check('covers all 11 statuses, terminals are dead ends', () => {
  const keys = Object.keys(machine.ALLOWED_TRANSITIONS);
  assert.equal(keys.length, 11);
  assert.deepEqual([...keys].sort(), [...db.WORKFLOW_STATUSES].sort());
  for (const s of ['COMPLETED', 'REJECTED', 'FAILED', 'CANCELLED']) {
    assert.ok(machine.isTerminal(s), `${s} must be terminal`);
    assert.equal(machine.ALLOWED_TRANSITIONS[s].length, 0);
  }
  assert.ok(!machine.isTerminal('DESIGNING'));
});

await check('happy path is fully connectable', () => {
  const path_ = [
    'CREATED', 'DESIGNING', 'AWAITING_DESIGN_APPROVAL', 'DESIGN_APPROVED', 'IMPLEMENTING',
    'REVIEWING', 'AWAITING_FINAL_APPROVAL', 'COMPLETED',
  ];
  for (let i = 0; i < path_.length - 1; i++) {
    assert.ok(machine.canTransition(path_[i], path_[i + 1]), `${path_[i]} -> ${path_[i + 1]}`);
  }
});

await check('skipping stages and resurrecting terminals is rejected', () => {
  assert.ok(!machine.canTransition('CREATED', 'COMPLETED'), 'no skipping design');
  assert.ok(!machine.canTransition('CREATED', 'IMPLEMENTING'), 'no skipping design phase');
  assert.ok(!machine.canTransition('AWAITING_DESIGN_APPROVAL', 'IMPLEMENTING'), 'no skipping the approval gate');
  assert.ok(!machine.canTransition('COMPLETED', 'DESIGNING'), 'terminal stays terminal');
  assert.ok(!machine.canTransition('FAILED', 'CREATED'), 'no retry from FAILED');
  assert.ok(!machine.canTransition('nonsense', 'DESIGNING'), 'unknown from-state');
  assert.throws(() => machine.assertTransition('CREATED', 'COMPLETED'), machine.WorkflowTransitionError);
  assert.doesNotThrow(() => machine.assertTransition('CREATED', 'DESIGNING'));
});

await check('revision loops are legal (reject -> redo)', () => {
  assert.ok(machine.canTransition('AWAITING_DESIGN_APPROVAL', 'DESIGNING'), 'design revision');
  assert.ok(machine.canTransition('REVIEWING', 'IMPLEMENTING'), 'implementation revision');
  assert.ok(machine.canTransition('AWAITING_FINAL_APPROVAL', 'REVIEWING'), 'final review revision');
});

console.log('\n[1] Workflow CRUD over HTTP');

let wf1 = null;
await check('POST /api/workflows creates (201) with id + CREATED status', async () => {
  const { status, data } = await api('POST', '/api/workflows', { request: '  Build a reports dashboard  ' });
  assert.equal(status, 201);
  assert.ok(typeof data.id === 'string' && data.id.length > 0);
  assert.equal(data.status, 'CREATED');
  assert.equal(data.request, 'Build a reports dashboard'); // trimmed
  assert.ok(data.created_at > 0 && data.updated_at >= data.created_at);
  wf1 = data;
});

await check('POST rejects missing / non-string / empty request (400)', async () => {
  for (const body of [{}, { request: 42 }, { request: '   ' }, null]) {
    const { status, data } = await api('POST', '/api/workflows', body);
    assert.equal(status, 400, `body ${JSON.stringify(body)} should be 400`);
    assert.ok(String(data.error).length > 0);
  }
});

await check('GET /api/workflows lists (200) newest-first; ?limit works', async () => {
  const second = await api('POST', '/api/workflows', { request: 'second workflow' });
  assert.equal(second.status, 201);
  const { status, data } = await api('GET', '/api/workflows');
  assert.equal(status, 200);
  assert.ok(Array.isArray(data) && data.length === 2);
  assert.equal(data[0].id, second.data.id, 'newest first');
  const limited = await api('GET', '/api/workflows?limit=1');
  assert.equal(limited.status, 200);
  assert.equal(limited.data.length, 1);
  const bad = await api('GET', '/api/workflows?limit=0');
  assert.equal(bad.status, 400);
});

await check('GET /api/workflows/:id returns the row; unknown id is 404', async () => {
  const { status, data } = await api('GET', `/api/workflows/${wf1.id}`);
  assert.equal(status, 200);
  assert.equal(data.request, 'Build a reports dashboard');
  const missing = await api('GET', '/api/workflows/does-not-exist');
  assert.equal(missing.status, 404);
});

console.log('\n[2] Status lifecycle over HTTP');

await check('legal transitions apply (200) and bump updated_at', async () => {
  const { status, data } = await api('PATCH', `/api/workflows/${wf1.id}/status`, { status: 'DESIGNING' });
  assert.equal(status, 200);
  assert.equal(data.status, 'DESIGNING');
  assert.ok(data.updated_at >= wf1.updated_at);
});

await check('illegal transition is 409 with allowed targets', async () => {
  const { status, data } = await api('PATCH', `/api/workflows/${wf1.id}/status`, { status: 'COMPLETED' });
  assert.equal(status, 409);
  assert.equal(data.from, 'DESIGNING');
  assert.equal(data.to, 'COMPLETED');
  assert.ok(Array.isArray(data.allowed) && data.allowed.includes('AWAITING_DESIGN_APPROVAL'));
  const after = await api('GET', `/api/workflows/${wf1.id}`);
  assert.equal(after.data.status, 'DESIGNING', 'state unchanged after rejected attempt');
});

await check('invalid status values are 400 (unknown / lowercase / type / missing)', async () => {
  for (const body of [{ status: 'NOT_A_STATUS' }, { status: 'designing' }, { status: 7 }, {}]) {
    const { status } = await api('PATCH', `/api/workflows/${wf1.id}/status`, body);
    assert.equal(status, 400, `body ${JSON.stringify(body)} should be 400`);
  }
});

await check('PATCH on unknown workflow is 404', async () => {
  const { status } = await api('PATCH', '/api/workflows/ghost/status', { status: 'DESIGNING' });
  assert.equal(status, 404);
});

await check('full happy path to COMPLETED, then terminal lock (409)', async () => {
  const created = await api('POST', '/api/workflows', { request: 'lifecycle run' });
  const id = created.data.id;
  const steps = ['DESIGNING', 'AWAITING_DESIGN_APPROVAL', 'DESIGN_APPROVED', 'IMPLEMENTING', 'REVIEWING', 'AWAITING_FINAL_APPROVAL', 'COMPLETED'];
  for (const next of steps) {
    const { status, data } = await api('PATCH', `/api/workflows/${id}/status`, { status: next });
    assert.equal(status, 200, `transition to ${next}`);
    assert.equal(data.status, next);
  }
  const again = await api('PATCH', `/api/workflows/${id}/status`, { status: 'DESIGNING' });
  assert.equal(again.status, 409, 'COMPLETED is terminal');
});

console.log('\n[3] Audit events over HTTP');

await check('POST event (201) stores agent/details; nulls allowed', async () => {
  const { status, data } = await api('POST', `/api/workflows/${wf1.id}/events`, { event_type: 'DESIGNER_DONE', agent: 'designer' });
  assert.equal(status, 201);
  assert.equal(data.event_type, 'DESIGNER_DONE');
  assert.equal(data.agent, 'designer');
  assert.equal(data.details, null);
  const bare = await api('POST', `/api/workflows/${wf1.id}/events`, { event_type: 'NOTE' });
  assert.equal(bare.status, 201);
});

await check('POST event rejects missing event_type (400) and unknown workflow (404)', async () => {
  const bad = await api('POST', `/api/workflows/${wf1.id}/events`, { agent: 'x' });
  assert.equal(bad.status, 400);
  const missing = await api('POST', '/api/workflows/ghost/events', { event_type: 'X' });
  assert.equal(missing.status, 404);
});

await check('GET events returns full trail oldest-first (incl. STATUS_CHANGED)', async () => {
  const { status, data } = await api('GET', `/api/workflows/${wf1.id}/events`);
  assert.equal(status, 200);
  assert.ok(data.length >= 3, `expected >= 3 events (CREATED + STATUS_CHANGED + 2 custom), got ${data.length}`);
  assert.equal(data[0].event_type, 'WORKFLOW_CREATED');
  const sc = data.find((e) => e.event_type === 'STATUS_CHANGED');
  assert.ok(sc, 'status change audited');
  assert.equal(JSON.parse(sc.details).from, 'CREATED');
  assert.equal(JSON.parse(sc.details).to, 'DESIGNING');
  assert.ok(data.every((e) => e.workflow_id === wf1.id), 'FK integrity in payload');
  const limited = await api('GET', `/api/workflows/${wf1.id}/events?limit=2`);
  assert.equal(limited.data.length, 2);
  const missing = await api('GET', '/api/workflows/ghost/events');
  assert.equal(missing.status, 404);
});

console.log('\n[4] Router safety & meta');

await check('malformed JSON body -> 400, server stays up', async () => {
  const res = await fetch(`${base}/api/workflows`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"request": broken',
  });
  assert.equal(res.status, 400);
  const stillUp = await api('GET', '/api/workflows');
  assert.equal(stillUp.status, 200);
});

await check('unknown routes -> 404 (router does not swallow them)', async () => {
  const { status } = await api('GET', '/api/definitely-not-here');
  assert.equal(status, 404);
});

await check('GET _meta/statuses exposes the machine (static beats :id)', async () => {
  const { status, data } = await api('GET', '/api/workflows/_meta/statuses');
  assert.equal(status, 200);
  assert.equal(data.statuses.length, 11);
  assert.ok(Array.isArray(data.transitions.CREATED));
  assert.equal(data.transitions.COMPLETED.length, 0);
});

// ── Summary + cleanup ────────────────────────────────────────────────────
console.log(`\n${passed} passed, ${failed} failed`);

try {
  server.close();
  await once(server, 'close');
} catch {
  /* already closed */
}
db.close();
try {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`Temp DB removed: ${tmpDir}`);
} catch (err) {
  console.log(`(kept temp dir ${tmpDir}: ${err.message})`);
}
process.exit(failed > 0 ? 1 : 0);