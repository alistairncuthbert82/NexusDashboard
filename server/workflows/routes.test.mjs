/**
 * Phase 1D — secure workflow API routes (routes.mjs) tests.
 * Run with: node server/workflows/routes.test.mjs
 *
 * Conventions mirror api.test.mjs: standalone node script, node:assert,
 * temp WORKFLOW_DATA_DIR, ephemeral port, global fetch, no new deps.
 * The "mocked service" is a real local HTTP server speaking the Open WebUI
 * chat-completions protocol, standing in for the agent gateway — so the full
 * path HTTP -> routes -> orchestrator -> agents.callAgent -> fetch is
 * exercised with no external network.
 *
 * Covers:
 *   [0] auth: 403 disabled default / 401 missing+wrong token / 200 valid
 *   [1] POST /api/workflows: 201+design / 400 invalid / 502 LLM fail /
 *       502 unreachable / 503 gateway unconfigured — FAILED rows audited
 *   [2] GET list / by id / ?limit / 404 / 400 (invalid ids)
 *   [3] GET events: full audit trail preserved, no key leakage
 *   [4] approve: 200 DESIGN_APPROVED / 409 / 400 / 404 — FORGE never auto-invoked
 *   [5] implement: 201 REVIEWING / 400 bad body / 404 / 409 wrong state / 502 FORGE fail
 *   [6] reject: 200+reason audit / 400 / 409 / 404 / legal from REVIEWING
 *   [7] cancel: 200 / 409 / 404
 *   [8] security: no rows from unauth, no key/stack leaks, 413, 400 bad JSON
 *   [9] artifacts: full outputs beyond the event cap (list/get/cross-wf 404s)
 *   [10] review: 201 AWAITING_FINAL_APPROVAL / 400 bad body / 404 / 409 wrong
 *       state / 502 SENTINEL fail (row FAILED, no leak) / 502 missing material
 *       (row untouched) / full REVIEW artifact
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import express from 'express';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-workflows-routes-'));
process.env.WORKFLOW_DATA_DIR = tmpDir;
delete process.env.WORKFLOW_API_TOKEN; // start disabled (secure default)

// ------------------------------------------------ mocked LLM service (local)
const MOCK_KEY = 'sk-mock-test-key-0123456789';
const MOCK_DESIGN = '# Design\n\n1. Add a queue worker\n2. Add rate limits\n3. Add tests';
// Outputs beyond the audit event cap (10k) — the artifact pipeline's inputs.
const BIG_DESIGN = `# Large design document\n${'x'.repeat(19_875)}\nTAIL-DESIGN-MARKER`;
const BIG_FORGE = `# Large implementation\n${'y'.repeat(19_875)}\nTAIL-FORGE-MARKER`;
const mock = { mode: 'ok', calls: [] };
const llm = http.createServer((req, res) => {
  let data = '';
  req.on('data', (c) => { data += c; });
  req.on('end', () => {
    let parsed = {};
    try { parsed = JSON.parse(data); } catch { /* keep {} */ }
    mock.calls.push({ url: req.url, auth: req.headers.authorization ?? null, body: parsed });
    if (mock.mode === 'big') {
      const content = parsed?.model === 'forge' ? BIG_FORGE : BIG_DESIGN;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
    } else if (mock.mode === 'ok') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: MOCK_DESIGN } }] }));
    } else {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'upstream failure: api key sk-leak-123 was rejected' }));
    }
  });
});
await new Promise((resolve) => llm.listen(0, '127.0.0.1', resolve));
const llmUrl = `http://127.0.0.1:${llm.address().port}`;
process.env.OPEN_WEBUI_URL = llmUrl;
process.env.OPEN_WEBUI_API_KEY = MOCK_KEY;

// ---------------------------------------------------------------- app under test
const { workflowsApiRouter } = await import('./routes.mjs');
const db = await import('./database.mjs');

const app = express();
app.use(workflowsApiRouter);
app.use((req, res) => res.status(404).json({ error: `No such route: ${req.method} ${req.originalUrl}` }));
app.use((err, _req, res, _next) => {
  const status = Number.isInteger(err.status) ? err.status : 500;
  res.status(status).json({ error: status >= 500 ? 'Internal server error.' : err.message || 'Error' });
});
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;

const TOKEN = 'phase1d-route-token-123456';
const allBodies = [];

async function api(method, urlPath, { body, raw, token, headers = {} } = {}) {
  const h = { ...headers };
  if (token !== undefined) h.authorization = `Bearer ${token}`;
  let payload = undefined;
  if (raw !== undefined) { h['content-type'] = 'application/json'; payload = raw; }
  else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(base + urlPath, { method, headers: h, body: payload, signal: AbortSignal.timeout(5000) });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  allBodies.push(data);
  return { status: res.status, data, text };
}

let passed = 0;
let failed = 0;

let okWf = null;
let failed500 = null;
let unreachable = null;
let unconfigured = null;

// --------------------------------------------------------------- [0] auth
console.log('\n[0] authentication');
await check('403 when WORKFLOW_API_TOKEN is unset (secure default, all verbs)', async () => {
  assert.equal(process.env.WORKFLOW_API_TOKEN, undefined);
  assert.equal((await api('GET', '/api/workflows')).status, 403);
  assert.equal((await api('POST', '/api/workflows', { body: { request: 'x' } })).status, 403);
  assert.equal((await api('GET', '/api/workflows/anything/events')).status, 403);
});
process.env.WORKFLOW_API_TOKEN = TOKEN;
await check('401 when the token is missing or wrong (never a leak)', async () => {
  const none = await api('GET', '/api/workflows');
  assert.equal(none.status, 401);
  assert.match(none.data.message, /token/i);
  const wrong = await api('POST', '/api/workflows', { body: { request: 'x' }, token: 'attacker-guess' });
  assert.equal(wrong.status, 401);
  assert.ok(!wrong.text.includes(TOKEN));
});
await check('200 with a valid Bearer token and with the x-workflow-token header', async () => {
  const bearer = await api('GET', '/api/workflows', { token: TOKEN });
  assert.equal(bearer.status, 200);
  assert.deepEqual(bearer.data, []);
  const alt = await api('GET', '/api/workflows', { headers: { 'x-workflow-token': TOKEN } });
  assert.equal(alt.status, 200);
});
await check('rejected creates leave no rows behind', () => {
  assert.equal(db.listWorkflows().length, 0);
});

// ------------------------------------------------------- [1] start (mocked)
console.log('\n[1] POST /api/workflows (mocked ARCHITECT)');
await check('201 + AWAITING_DESIGN_APPROVAL + design; request trimmed', async () => {
  const r = await api('POST', '/api/workflows', { body: { request: '  Build the reports dashboard  ' }, token: TOKEN });
  assert.equal(r.status, 201);
  assert.match(r.data.id, /^[0-9a-f-]{36}$/);
  assert.equal(r.data.status, 'AWAITING_DESIGN_APPROVAL');
  assert.equal(r.data.request, 'Build the reports dashboard');
  assert.equal(r.data.design, MOCK_DESIGN);
  okWf = r.data;
});
await check('mock LLM called exactly once: key in header only, model architect, no stream', () => {
  assert.equal(mock.calls.length, 1);
  const call = mock.calls[0];
  assert.ok(call.url.endsWith('/api/chat/completions'));
  assert.equal(call.auth, `Bearer ${MOCK_KEY}`);
  assert.equal(call.body.model, 'architect');
  assert.equal(call.body.stream, false);
  assert.ok(call.body.messages.some((m) => m.role === 'system'));
  assert.ok(call.body.messages.some((m) => m.content.includes('Build the reports dashboard')));
  assert.ok(!JSON.stringify(call.body).includes(MOCK_KEY), 'key must not travel in the body');
});
await check('400 on invalid bodies; unknown fields (agent pickers) rejected', async () => {
  const badBodies = [
    {}, { request: 42 }, { request: '   ' },
    { request: 'x', agent: 'FORGE' }, { request: 'x', run: true }, [1, 2], 'hello',
  ];
  for (const bad of badBodies) {
    const r = await api('POST', '/api/workflows', { body: bad, token: TOKEN });
    assert.equal(r.status, 400, `expected 400 for ${JSON.stringify(bad)}: got ${JSON.stringify(r.data)}`);
    assert.equal(typeof r.data.error, 'string');
    assert.ok(!('stack' in r.data));
  }
  assert.equal(db.listWorkflows().length, 1, 'no rows from invalid bodies');
});

// (hoisted) assertion runner — same convention as api.test.mjs
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL ${name}`);
    console.error(String(err?.stack ?? err).split('\n').map((l) => `       ${l}`).join('\n'));
  }
}

await check('502 when LLM returns 500; row FAILED; sanitized, no key/prompt leak', async () => {
  mock.mode = 'error500';
  let r;
  try {
    r = await api('POST', '/api/workflows', { body: { request: 'PROMPTSECRETTXT build it' }, token: TOKEN });
  } finally {
    mock.mode = 'ok';
  }
  assert.equal(r.status, 502);
  assert.equal(typeof r.data.error, 'string');
  assert.ok(!('stack' in r.data));
  assert.ok(!r.text.includes('PROMPTSECRETTXT'));
  assert.ok(!r.text.includes('sk-leak-123'));
  assert.ok(!r.text.includes(MOCK_KEY));
  assert.match(r.data.workflow_id, /^[0-9a-f-]{36}$/);
  failed500 = r.data.workflow_id;
  const row = await api('GET', `/api/workflows/${failed500}`, { token: TOKEN });
  assert.equal(row.status, 200);
  assert.equal(row.data.status, 'FAILED');
  const ev = await api('GET', `/api/workflows/${failed500}/events`, { token: TOKEN });
  const types = ev.data.map((e) => e.event_type);
  assert.ok(types.includes('DESIGN_FAILED'));
  assert.ok(!types.includes('DESIGN_PROPOSED'), 'no design was ever proposed');
  const failed = JSON.parse(ev.data.find((e) => e.event_type === 'DESIGN_FAILED').details);
  assert.ok(!failed.message.includes('sk-leak-123'));
  assert.ok(!failed.message.includes('PROMPTSECRETTXT'));
});
await check('502 when the LLM service is unreachable; row FAILED', async () => {
  const saved = process.env.OPEN_WEBUI_URL;
  process.env.OPEN_WEBUI_URL = 'http://127.0.0.1:1';
  let r;
  try {
    r = await api('POST', '/api/workflows', { body: { request: 'unreachable test' }, token: TOKEN });
  } finally {
    process.env.OPEN_WEBUI_URL = saved;
  }
  assert.equal(r.status, 502);
  unreachable = r.data.workflow_id;
  assert.equal((await api('GET', `/api/workflows/${unreachable}`, { token: TOKEN })).data.status, 'FAILED');
});
await check('503 when the agent gateway is unconfigured; row FAILED', async () => {
  const savedUrl = process.env.OPEN_WEBUI_URL;
  const savedKey = process.env.OPEN_WEBUI_API_KEY;
  delete process.env.OPEN_WEBUI_URL;
  delete process.env.OPEN_WEBUI_API_KEY;
  let r;
  try {
    r = await api('POST', '/api/workflows', { body: { request: 'unconfigured test' }, token: TOKEN });
  } finally {
    process.env.OPEN_WEBUI_URL = savedUrl;
    process.env.OPEN_WEBUI_API_KEY = savedKey;
  }
  assert.equal(r.status, 503);
  assert.match(r.data.error, /design phase failed/i);
  unconfigured = r.data.workflow_id;
  assert.equal((await api('GET', `/api/workflows/${unconfigured}`, { token: TOKEN })).data.status, 'FAILED');
});

// ---------------------------------------------------------------- [2] reads
console.log('\n[2] reads');
await check('GET /api/workflows lists all 4, newest first', async () => {
  const r = await api('GET', '/api/workflows', { token: TOKEN });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.map((w) => w.id), [unconfigured, unreachable, failed500, okWf.id]);
});
await check('GET /api/workflows?limit=2 caps the list', async () => {
  const r = await api('GET', '/api/workflows?limit=2', { token: TOKEN });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.map((w) => w.id), [unconfigured, unreachable]);
});
await check('GET /api/workflows/:id -> 200 with the stored row', async () => {
  const r = await api('GET', `/api/workflows/${okWf.id}`, { token: TOKEN });
  assert.equal(r.status, 200);
  assert.equal(r.data.id, okWf.id);
  assert.equal(r.data.request, 'Build the reports dashboard');
});
await check('GET unknown id -> 404', async () => {
  const r = await api('GET', '/api/workflows/00000000-0000-0000-0000-000000000000', { token: TOKEN });
  assert.equal(r.status, 404);
});
await check('GET oversized id -> 400 (validated before the store)', async () => {
  assert.equal((await api('GET', `/api/workflows/${'x'.repeat(129)}`, { token: TOKEN })).status, 400);
});

// --------------------------------------------------------------- [3] events
console.log('\n[3] audit trail');
await check('GET events: full ordered trail incl. stored design + exact hops', async () => {
  const r = await api('GET', `/api/workflows/${okWf.id}/events`, { token: TOKEN });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.map((e) => e.event_type), [
    'WORKFLOW_CREATED', 'STATUS_CHANGED', 'DESIGN_STARTED', 'DESIGN_PROPOSED', 'STATUS_CHANGED', 'DESIGN_COMPLETED',
  ]);
  const proposed = JSON.parse(r.data.find((e) => e.event_type === 'DESIGN_PROPOSED').details);
  assert.equal(proposed.agent, 'ARCHITECT');
  assert.equal(proposed.design, MOCK_DESIGN);
  assert.deepEqual(
    r.data.filter((e) => e.event_type === 'STATUS_CHANGED').map((e) => JSON.parse(e.details)),
    [{ from: 'CREATED', to: 'DESIGNING' }, { from: 'DESIGNING', to: 'AWAITING_DESIGN_APPROVAL' }]
  );
});
await check('events never contain the API key', async () => {
  const r = await api('GET', `/api/workflows/${okWf.id}/events`, { token: TOKEN });
  assert.ok(!r.text.includes(MOCK_KEY));
});
await check('GET events for unknown id -> 404', async () => {
  assert.equal((await api('GET', '/api/workflows/00000000-0000-0000-0000-000000000000/events', { token: TOKEN })).status, 404);
});

// --------------------------------------------------------------- [4] approve
console.log('\n[4] approve (explicit human gate)');
await check('approve -> 200 DESIGN_APPROVED; FORGE never auto-invoked', async () => {
  const before = mock.calls.length;
  const r = await api('POST', `/api/workflows/${okWf.id}/approve`, { token: TOKEN });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'DESIGN_APPROVED');
  assert.equal(mock.calls.length, before, 'approve must not call any agent');
  const ev = await api('GET', `/api/workflows/${okWf.id}/events`, { token: TOKEN });
  assert.ok(ev.data.some((e) => e.event_type === 'DESIGN_APPROVED'));
  const hops = ev.data.filter((e) => e.event_type === 'STATUS_CHANGED').map((e) => JSON.parse(e.details));
  assert.deepEqual(hops.at(-1), { from: 'AWAITING_DESIGN_APPROVAL', to: 'DESIGN_APPROVED' });
});
await check('approve again -> 409 with from/to/allowed', async () => {
  const r = await api('POST', `/api/workflows/${okWf.id}/approve`, { token: TOKEN });
  assert.equal(r.status, 409);
  assert.equal(r.data.from, 'DESIGN_APPROVED');
  assert.equal(r.data.to, 'DESIGN_APPROVED'); // the attempted target
  assert.deepEqual(r.data.allowed, ['IMPLEMENTING', 'REJECTED', 'FAILED', 'CANCELLED']);
});
await check('approve with a body -> 400 (takes no payload)', async () => {
  const r = await api('POST', `/api/workflows/${okWf.id}/approve`, { body: { force: true }, token: TOKEN });
  assert.equal(r.status, 400);
});
await check('approve unknown id -> 404', async () => {
  const r = await api('POST', '/api/workflows/00000000-0000-0000-0000-000000000000/approve', { token: TOKEN });
  assert.equal(r.status, 404);
});

// ------------------------------------------------------------- [5] implement
console.log('\n[5] implement (FORGE stage, explicit human trigger)');
let forged = null;
await check('implement -> 201 REVIEWING + implementation; FORGE called once with design + instruction', async () => {
  const before = mock.calls.length;
  const r = await api('POST', `/api/workflows/${okWf.id}/implement`, { body: { instruction: 'Prefer middleware over a proxy' }, token: TOKEN });
  assert.equal(r.status, 201);
  assert.equal(r.data.id, okWf.id);
  assert.equal(r.data.state, 'REVIEWING');
  assert.equal(r.data.implementation, MOCK_DESIGN);
  forged = r.data.id;
  const calls = mock.calls.slice(before);
  assert.equal(calls.length, 1, 'FORGE called exactly once');
  assert.equal(calls[0].body.model, 'forge');
  assert.equal(calls[0].auth, `Bearer ${MOCK_KEY}`);
  const userMsg = calls[0].body.messages.find((m) => m.role === 'user');
  assert.ok(userMsg.content.includes(MOCK_DESIGN), 'prompt carries the approved design');
  assert.ok(userMsg.content.includes('Build the reports dashboard'), 'prompt carries the task');
  assert.ok(userMsg.content.includes('Prefer middleware over a proxy'), 'instruction appended');
  assert.ok(!JSON.stringify(calls[0].body).includes(MOCK_KEY), 'key must not travel in the body');
});
await check('implement: exact audit hops DESIGN_APPROVED -> IMPLEMENTING -> REVIEWING', async () => {
  const ev = await api('GET', `/api/workflows/${forged}/events`, { token: TOKEN });
  const hops = ev.data.filter((e) => e.event_type === 'STATUS_CHANGED').map((e) => JSON.parse(e.details));
  assert.deepEqual(hops.slice(-2), [
    { from: 'DESIGN_APPROVED', to: 'IMPLEMENTING' },
    { from: 'IMPLEMENTING', to: 'REVIEWING' },
  ]);
  const out = ev.data.find((e) => e.event_type === 'FORGE_OUTPUT');
  assert.equal(out.agent, 'FORGE');
  assert.equal(out.details, MOCK_DESIGN, 'raw output persisted as event data only');
});
await check('implement with no body is legal (instruction optional) -> 201', async () => {
  const c = await api('POST', '/api/workflows', { body: { request: 'no-instruction forge' }, token: TOKEN });
  assert.equal(c.status, 201);
  const ap = await api('POST', `/api/workflows/${c.data.id}/approve`, { token: TOKEN });
  assert.equal(ap.status, 200);
  const r = await api('POST', `/api/workflows/${c.data.id}/implement`, { token: TOKEN });
  assert.equal(r.status, 201);
  assert.equal(r.data.state, 'REVIEWING');
});
await check('implement rejects bad bodies (400): invalid/oversized instruction, unknown fields', async () => {
  const c = await api('POST', '/api/workflows', { body: { request: 'bad-body forge' }, token: TOKEN });
  assert.equal(c.status, 201);
  assert.equal((await api('POST', `/api/workflows/${c.data.id}/approve`, { token: TOKEN })).status, 200);
  const badBodies = [
    { instruction: 42 }, { instruction: '   ' }, { instruction: 'x'.repeat(5001) },
    { instruction: 'x', agent: 'FORGE' }, [1, 2],
  ];
  for (const bad of badBodies) {
    const r = await api('POST', `/api/workflows/${c.data.id}/implement`, { body: bad, token: TOKEN });
    assert.equal(r.status, 400, `expected 400 for ${JSON.stringify(bad).slice(0, 80)}: got ${JSON.stringify(r.data)}`);
    assert.equal(typeof r.data.error, 'string');
    assert.ok(!('stack' in r.data));
  }
  assert.equal((await api('GET', `/api/workflows/${c.data.id}`, { token: TOKEN })).data.status, 'DESIGN_APPROVED', 'state unchanged after 400s');
});

await check('implement before approval -> 409 with from/to/allowed', async () => {
  const c = await api('POST', '/api/workflows', { body: { request: 'unapproved forge' }, token: TOKEN });
  assert.equal(c.status, 201);
  const r = await api('POST', `/api/workflows/${c.data.id}/implement`, { body: { instruction: 'x' }, token: TOKEN });
  assert.equal(r.status, 409);
  assert.equal(r.data.from, 'AWAITING_DESIGN_APPROVAL');
  assert.equal(r.data.to, 'IMPLEMENTING');
  assert.deepEqual(r.data.allowed, ['DESIGN_APPROVED', 'DESIGNING', 'REJECTED', 'FAILED', 'CANCELLED']);
});
await check('implement twice -> 409 (REVIEWING is not DESIGN_APPROVED)', async () => {
  const r = await api('POST', `/api/workflows/${forged}/implement`, { token: TOKEN });
  assert.equal(r.status, 409);
  assert.equal(r.data.from, 'REVIEWING');
  assert.equal(r.data.to, 'IMPLEMENTING');
});
await check('implement unknown id -> 404; without a token -> 401', async () => {
  assert.equal((await api('POST', '/api/workflows/00000000-0000-0000-0000-000000000000/implement', { token: TOKEN })).status, 404);
  const anon = await api('POST', `/api/workflows/${forged}/implement`, { body: { instruction: 'x' } });
  assert.equal(anon.status, 401);
});
await check('FORGE failure -> 502, row FAILED, FORGE_FAILED audited, no key/prompt leak', async () => {
  const c = await api('POST', '/api/workflows', { body: { request: 'FORGESECRETTXT failing forge' }, token: TOKEN });
  assert.equal(c.status, 201);
  assert.equal((await api('POST', `/api/workflows/${c.data.id}/approve`, { token: TOKEN })).status, 200);
  mock.mode = 'error500';
  let r;
  try {
    r = await api('POST', `/api/workflows/${c.data.id}/implement`, { body: { instruction: 'FORGESECRETTXT' }, token: TOKEN });
  } finally {
    mock.mode = 'ok';
  }
  assert.equal(r.status, 502);
  assert.match(r.data.workflow_id, /^[0-9a-f-]{36}$/);
  assert.equal(typeof r.data.error, 'string');
  assert.ok(!('stack' in r.data));
  assert.ok(!r.text.includes('sk-leak-123'));
  assert.ok(!r.text.includes(MOCK_KEY));
  assert.ok(!r.text.includes('FORGESECRETTXT'));
  const row = await api('GET', `/api/workflows/${c.data.id}`, { token: TOKEN });
  assert.equal(row.data.status, 'FAILED');
  const ev = await api('GET', `/api/workflows/${c.data.id}/events`, { token: TOKEN });
  const types = ev.data.map((e) => e.event_type);
  assert.ok(types.includes('FORGE_FAILED'));
  assert.ok(!types.includes('FORGE_OUTPUT'), 'no implementation was ever produced');
  const failedRow = ev.data.find((e) => e.event_type === 'FORGE_FAILED');
  assert.equal(failedRow.agent, 'FORGE');
  const failed = JSON.parse(failedRow.details);
  assert.ok(!failed.message.includes('sk-leak-123'));
  assert.ok(!failed.message.includes('FORGESECRETTXT'));
});

// --------------------------------------------------------------- [6] reject
console.log('\n[6] reject (reason mandatory)');
let rejected = null;
await check('reject with reason -> 200 REJECTED + audited reason', async () => {
  const c = await api('POST', '/api/workflows', { body: { request: 'rejectable task' }, token: TOKEN });
  assert.equal(c.status, 201);
  rejected = c.data.id;
  const r = await api('POST', `/api/workflows/${rejected}/reject`, { body: { reason: 'Out of scope' }, token: TOKEN });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'REJECTED');
  const ev = await api('GET', `/api/workflows/${rejected}/events`, { token: TOKEN });
  const rej = ev.data.find((e) => e.event_type === 'WORKFLOW_REJECTED');
  assert.equal(JSON.parse(rej.details).reason, 'Out of scope');
});
await check('reject without/invalid/extra reason -> 400', async () => {
  for (const body of [{}, { reason: 5 }, { reason: '   ' }, { reason: 'x', extra: 1 }]) {
    const r = await api('POST', `/api/workflows/${rejected}/reject`, { body, token: TOKEN });
    assert.equal(r.status, 400, `expected 400 for ${JSON.stringify(body)}`);
  }
});
await check('reject a terminal workflow again -> 409 (allowed: [])', async () => {
  const r = await api('POST', `/api/workflows/${rejected}/reject`, { body: { reason: 'again' }, token: TOKEN });
  assert.equal(r.status, 409);
  assert.equal(r.data.from, 'REJECTED');
  assert.deepEqual(r.data.allowed, []);
});
await check('reject unknown id -> 404', async () => {
  const r = await api('POST', '/api/workflows/00000000-0000-0000-0000-000000000000/reject', { body: { reason: 'x' }, token: TOKEN });
  assert.equal(r.status, 404);
});
await check('reject from REVIEWING is legal (state machine, not the route)', async () => {
  const c = await api('POST', '/api/workflows', { body: { request: 'reviewing reject test' }, token: TOKEN });
  const id = c.data.id;
  db.updateWorkflowStatus(id, 'IMPLEMENTING'); // raw store setup: the API never allows this hop
  db.updateWorkflowStatus(id, 'REVIEWING');
  const r = await api('POST', `/api/workflows/${id}/reject`, { body: { reason: 'flaky design' }, token: TOKEN });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'REJECTED');
});

// --------------------------------------------------------------- [7] cancel
console.log('\n[7] cancel');
await check('cancel -> 200 CANCELLED + audited', async () => {
  const c = await api('POST', '/api/workflows', { body: { request: 'cancellable task' }, token: TOKEN });
  const id = c.data.id;
  const r = await api('POST', `/api/workflows/${id}/cancel`, { token: TOKEN });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'CANCELLED');
  const ev = await api('GET', `/api/workflows/${id}/events`, { token: TOKEN });
  assert.ok(ev.data.some((e) => e.event_type === 'WORKFLOW_CANCELLED'));
});
await check('cancel twice -> 409', async () => {
  const c = await api('POST', '/api/workflows', { body: { request: 'cancellable twice' }, token: TOKEN });
  const id = c.data.id;
  assert.equal((await api('POST', `/api/workflows/${id}/cancel`, { token: TOKEN })).status, 200);
  const r = await api('POST', `/api/workflows/${id}/cancel`, { token: TOKEN });
  assert.equal(r.status, 409);
  assert.equal(r.data.from, 'CANCELLED');
});
await check('cancel a FAILED workflow -> 409', async () => {
  const r = await api('POST', `/api/workflows/${failed500}/cancel`, { token: TOKEN });
  assert.equal(r.status, 409);
});
await check('cancel unknown id -> 404', async () => {
  const r = await api('POST', '/api/workflows/00000000-0000-0000-0000-000000000000/cancel', { token: TOKEN });
  assert.equal(r.status, 404);
});

// ------------------------------------------------------------- [8] security
console.log('\n[8] security invariants');
await check('unauthenticated POSTs create no rows', async () => {
  const before = db.listWorkflows().length;
  assert.equal((await api('POST', '/api/workflows', { body: { request: 'nope' } })).status, 401);
  assert.equal(db.listWorkflows().length, before);
});
await check('no response body ever contains the API key or a stack', () => {
  for (const body of allBodies) {
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    assert.ok(!text.includes(MOCK_KEY), `key leaked in: ${text.slice(0, 120)}`);
    if (body && typeof body === 'object' && !Array.isArray(body)) assert.ok(!('stack' in body));
  }
});
await check('413 on oversized body; nothing created', async () => {
  const before = db.listWorkflows().length;
  const r = await api('POST', '/api/workflows', { body: { request: 'x'.repeat(300 * 1024) }, token: TOKEN });
  assert.equal(r.status, 413);
  assert.match(r.data.error, /too large/i);
  assert.equal(db.listWorkflows().length, before);
});
await check('413 on oversized body even when a looser host parser runs first (integrated mount)', async () => {
  // Simulates server/index.mjs: the host app parses JSON with a 16mb limit
  // BEFORE the router. body-parser then sets req._body and our scoped
  // 256kb parser skips — only the Content-Length guard can still 413.
  const hostApp = express();
  hostApp.use(express.json({ limit: '16mb' }));
  hostApp.use(workflowsApiRouter);
  hostApp.use((req, res) => res.status(404).json({ error: 'nope' }));
  const hostServer = hostApp.listen(0, '127.0.0.1');
  await new Promise((r) => hostServer.once('listening', r));
  try {
    const before = db.listWorkflows().length;
    const payload = JSON.stringify({ request: 'x'.repeat(300 * 1024) });
    const res = await fetch('http://127.0.0.1:' + hostServer.address().port + '/api/workflows', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body: payload,
      signal: AbortSignal.timeout(5000),
    });
    const text = await res.text();
    const data = JSON.parse(text);
    assert.equal(res.status, 413, text);
    assert.match(data.error, /too large/i);
    assert.equal(db.listWorkflows().length, before);
  } finally {
    hostServer.close();
  }
});
await check('400 on malformed JSON', async () => {
  const r = await api('POST', '/api/workflows', { raw: '{ not json', token: TOKEN });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /json/i);
});
await check('unknown route -> 404 (no fallthrough)', async () => {
  assert.equal((await api('GET', '/api/workflows/x/y/z/events', { token: TOKEN })).status, 404);
});

// ------------------------------------------------------------ [9] artifacts
console.log('\n[9] artifacts (full outputs beyond the event cap)');

let bigWf = null;
await check('POST /workflows with a 20k-char design -> 201; response carries the FULL design', async () => {
  assert.ok(BIG_DESIGN.length > db.MAX_DETAILS_LENGTH, 'fixture must exceed the event cap');
  mock.mode = 'big';
  let r;
  try {
    r = await api('POST', '/api/workflows', { body: { request: 'big output task' }, token: TOKEN });
  } finally {
    mock.mode = 'ok';
  }
  assert.equal(r.status, 201);
  bigWf = r.data.id;
  assert.equal(r.data.design, BIG_DESIGN, 'full design returned, not a preview');
  const ev = await api('GET', `/api/workflows/${bigWf}/events`, { token: TOKEN });
  assert.equal(ev.status, 200);
  const proposed = JSON.parse(ev.data.find((e) => e.event_type === 'DESIGN_PROPOSED').details);
  assert.equal(proposed.truncated, true);
  assert.ok(proposed.artifact_id, 'event references the artifact');
  assert.equal(proposed.size, BIG_DESIGN.length);
  assert.ok(proposed.design.length < BIG_DESIGN.length, 'inline copy is bounded');
});

await check('GET /artifacts -> 200 with the FULL design content', async () => {
  const r = await api('GET', `/api/workflows/${bigWf}/artifacts`, { token: TOKEN });
  assert.equal(r.status, 200);
  assert.equal(r.data.length, 1);
  assert.match(r.data[0].id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(r.data[0].workflow_id, bigWf);
  assert.equal(r.data[0].agent, 'ARCHITECT');
  assert.equal(r.data[0].artifact_type, 'DESIGN');
  assert.equal(r.data[0].content, BIG_DESIGN);
  assert.equal(typeof r.data[0].created_at, 'number');
});

await check('GET /artifacts/:artifactId -> 200 full content', async () => {
  const list = await api('GET', `/api/workflows/${bigWf}/artifacts`, { token: TOKEN });
  const r = await api('GET', `/api/workflows/${bigWf}/artifacts/${list.data[0].id}`, { token: TOKEN });
  assert.equal(r.status, 200);
  assert.equal(r.data.id, list.data[0].id);
  assert.equal(r.data.artifact_type, 'DESIGN');
  assert.equal(r.data.content, BIG_DESIGN);
});

await check('implement with a 20k-char FORGE output -> 201 with the FULL implementation (regression fix)', async () => {
  assert.ok(BIG_FORGE.length > db.MAX_DETAILS_LENGTH, 'fixture must exceed the event cap');
  mock.mode = 'big';
  let r;
  try {
    assert.equal((await api('POST', `/api/workflows/${bigWf}/approve`, { token: TOKEN })).status, 200);
    r = await api('POST', `/api/workflows/${bigWf}/implement`, { token: TOKEN });
  } finally {
    mock.mode = 'ok';
  }
  assert.equal(r.status, 201);
  assert.equal(r.data.id, bigWf);
  assert.equal(r.data.state, 'REVIEWING');
  assert.equal(r.data.implementation, BIG_FORGE, 'implementation must be the full text, not a truncated preview');
  assert.match(r.data.artifact_id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
});

await check('GET /artifacts lists both outputs oldest-first', async () => {
  const r = await api('GET', `/api/workflows/${bigWf}/artifacts`, { token: TOKEN });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.map((a) => a.artifact_type), ['DESIGN', 'IMPLEMENTATION']);
  assert.equal(r.data[0].content, BIG_DESIGN);
  assert.equal(r.data[1].content, BIG_FORGE);
  assert.equal(r.data[1].agent, 'FORGE');
});

await check('404s: unknown workflow, unknown artifact id, cross-workflow artifact', async () => {
  assert.equal((await api('GET', '/api/workflows/00000000-0000-0000-0000-000000000000/artifacts', { token: TOKEN })).status, 404);
  assert.equal((await api('GET', `/api/workflows/${bigWf}/artifacts/00000000-0000-0000-0000-000000000000`, { token: TOKEN })).status, 404);
  // bigWf's DESIGN artifact must NOT be readable under a different workflow
  const list = await api('GET', `/api/workflows/${bigWf}/artifacts`, { token: TOKEN });
  const designId = list.data[0].id;
  assert.equal((await api('GET', `/api/workflows/${okWf.id}/artifacts/${designId}`, { token: TOKEN })).status, 404);
});

await check('400 oversized artifact id; 401 without a token', async () => {
  assert.equal((await api('GET', `/api/workflows/${bigWf}/artifacts/${'x'.repeat(129)}`, { token: TOKEN })).status, 400);
  assert.equal((await api('GET', `/api/workflows/${bigWf}/artifacts`, {})).status, 401);
});

// --------------------------------------------------------------- [10] review
console.log('\n[10] review (SENTINEL stage, explicit human trigger)');
let reviewed = null;
await check('review -> 201 AWAITING_FINAL_APPROVAL + review; SENTINEL called once with design + implementation', async () => {
  const c = await api('POST', '/api/workflows', { body: { request: 'reviewable task' }, token: TOKEN });
  assert.equal(c.status, 201);
  reviewed = c.data.id;
  assert.equal((await api('POST', `/api/workflows/${reviewed}/approve`, { token: TOKEN })).status, 200);
  assert.equal((await api('POST', `/api/workflows/${reviewed}/implement`, { token: TOKEN })).status, 201);
  const before = mock.calls.length;
  const r = await api('POST', `/api/workflows/${reviewed}/review`, { token: TOKEN });
  assert.equal(r.status, 201);
  assert.equal(r.data.id, reviewed);
  assert.equal(r.data.state, 'AWAITING_FINAL_APPROVAL');
  assert.equal(r.data.review, MOCK_DESIGN);
  assert.equal(r.data.artifact_id, null);
  const calls = mock.calls.slice(before);
  assert.equal(calls.length, 1, 'SENTINEL called exactly once');
  assert.equal(calls[0].body.model, 'sentinel');
  assert.equal(calls[0].auth, `Bearer ${MOCK_KEY}`);
  const userMsg = calls[0].body.messages.find((m) => m.role === 'user');
  assert.ok(userMsg.content.includes('Perform a structured security and code review'), 'review framing');
  assert.ok(userMsg.content.includes(MOCK_DESIGN), 'prompt carries the design + implementation');
  assert.ok(userMsg.content.includes('reviewable task'), 'prompt carries the task');
  assert.ok(!JSON.stringify(calls[0].body).includes(MOCK_KEY), 'key must not travel in the body');
});
await check('review: exact audit hop REVIEWING -> AWAITING_FINAL_APPROVAL + SENTINEL_REVIEWED event', async () => {
  const ev = await api('GET', `/api/workflows/${reviewed}/events`, { token: TOKEN });
  const hops = ev.data.filter((e) => e.event_type === 'STATUS_CHANGED').map((e) => JSON.parse(e.details));
  assert.deepEqual(hops.at(-1), { from: 'REVIEWING', to: 'AWAITING_FINAL_APPROVAL' });
  const rec = ev.data.find((e) => e.event_type === 'SENTINEL_REVIEWED');
  assert.equal(rec.agent, 'SENTINEL');
  assert.equal(rec.details, MOCK_DESIGN, 'small review stored inline (exact legacy shape)');
});
await check('review rejects any body (400): instruction / agent pickers / arrays', async () => {
  const badBodies = [
    { instruction: 'x' }, { agent: 'SENTINEL' }, { instruction: 'x', agent: 'SENTINEL' }, [1, 2],
  ];
  for (const bad of badBodies) {
    const r = await api('POST', `/api/workflows/${reviewed}/review`, { body: bad, token: TOKEN });
    assert.equal(r.status, 400, `expected 400 for ${JSON.stringify(bad)}: got ${JSON.stringify(r.data)}`);
    assert.equal(typeof r.data.error, 'string');
    assert.ok(!('stack' in r.data));
  }
  assert.equal((await api('GET', `/api/workflows/${reviewed}`, { token: TOKEN })).data.status, 'AWAITING_FINAL_APPROVAL', 'state unchanged after 400s');
});
await check('review before approval -> 409 (AWAITING_DESIGN_APPROVAL, state unchanged)', async () => {
  const c = await api('POST', '/api/workflows', { body: { request: 'early review' }, token: TOKEN });
  assert.equal(c.status, 201);
  const r = await api('POST', `/api/workflows/${c.data.id}/review`, { token: TOKEN });
  assert.equal(r.status, 409);
  assert.equal(r.data.from, 'AWAITING_DESIGN_APPROVAL');
  assert.equal(r.data.to, 'AWAITING_FINAL_APPROVAL');
  assert.deepEqual(r.data.allowed, ['DESIGN_APPROVED', 'DESIGNING', 'REJECTED', 'FAILED', 'CANCELLED']);
  assert.equal((await api('GET', `/api/workflows/${c.data.id}`, { token: TOKEN })).data.status, 'AWAITING_DESIGN_APPROVAL');
});
await check('review before implement -> 409 (DESIGN_APPROVED, state unchanged)', async () => {
  const c = await api('POST', '/api/workflows', { body: { request: 'pre-forge review' }, token: TOKEN });
  assert.equal(c.status, 201);
  assert.equal((await api('POST', `/api/workflows/${c.data.id}/approve`, { token: TOKEN })).status, 200);
  const r = await api('POST', `/api/workflows/${c.data.id}/review`, { token: TOKEN });
  assert.equal(r.status, 409);
  assert.equal(r.data.from, 'DESIGN_APPROVED');
  assert.equal(r.data.to, 'AWAITING_FINAL_APPROVAL');
  assert.deepEqual(r.data.allowed, ['IMPLEMENTING', 'REJECTED', 'FAILED', 'CANCELLED']);
  assert.equal((await api('GET', `/api/workflows/${c.data.id}`, { token: TOKEN })).data.status, 'DESIGN_APPROVED');
});
await check('review twice -> 409 (AWAITING_FINAL_APPROVAL is not REVIEWING)', async () => {
  const r = await api('POST', `/api/workflows/${reviewed}/review`, { token: TOKEN });
  assert.equal(r.status, 409);
  assert.equal(r.data.from, 'AWAITING_FINAL_APPROVAL');
  assert.equal(r.data.to, 'AWAITING_FINAL_APPROVAL'); // the attempted target
  assert.deepEqual(r.data.allowed, ['COMPLETED', 'REVIEWING', 'REJECTED', 'FAILED', 'CANCELLED']);
});
await check('review unknown id -> 404; without a token -> 401', async () => {
  assert.equal((await api('POST', '/api/workflows/00000000-0000-0000-0000-000000000000/review', { token: TOKEN })).status, 404);
  const anon = await api('POST', `/api/workflows/${reviewed}/review`, { body: {} });
  assert.equal(anon.status, 401);
  assert.ok(!anon.text.includes(TOKEN));
});

await check('review with missing implementation -> 502; SENTINEL never invoked; row untouched', async () => {
  const c = await api('POST', '/api/workflows', { body: { request: 'phantom review' }, token: TOKEN });
  assert.equal(c.status, 201);
  const id = c.data.id;
  db.updateWorkflowStatus(id, 'IMPLEMENTING'); // raw store setup: the API never allows this hop
  db.updateWorkflowStatus(id, 'REVIEWING');
  const before = mock.calls.length;
  const r = await api('POST', `/api/workflows/${id}/review`, { token: TOKEN });
  assert.equal(r.status, 502);
  assert.match(r.data.workflow_id, /^[0-9a-f-]{36}$/);
  assert.equal(typeof r.data.error, 'string');
  assert.ok(!('stack' in r.data));
  assert.ok(!r.text.includes('phantom review'), 'no request text in the error');
  assert.equal(mock.calls.length, before, 'SENTINEL never invoked when material is missing');
  assert.equal((await api('GET', `/api/workflows/${id}`, { token: TOKEN })).data.status, 'REVIEWING', 'no side effects');
  const ev = await api('GET', `/api/workflows/${id}/events`, { token: TOKEN });
  assert.ok(!ev.data.some((e) => e.event_type === 'SENTINEL_REVIEWED'), 'no review was ever produced');
  assert.ok(!ev.data.some((e) => e.event_type === 'SENTINEL_FAILED'), 'a reject is not a failure');
});
await check('SENTINEL failure -> 502, row FAILED, SENTINEL_FAILED audited, no key/prompt leak', async () => {
  const c = await api('POST', '/api/workflows', { body: { request: 'SENTINELSECRETTXT failing review' }, token: TOKEN });
  assert.equal(c.status, 201);
  assert.equal((await api('POST', `/api/workflows/${c.data.id}/approve`, { token: TOKEN })).status, 200);
  assert.equal((await api('POST', `/api/workflows/${c.data.id}/implement`, { token: TOKEN })).status, 201);
  mock.mode = 'error500';
  let r;
  try {
    r = await api('POST', `/api/workflows/${c.data.id}/review`, { token: TOKEN });
  } finally {
    mock.mode = 'ok';
  }
  assert.equal(r.status, 502);
  assert.match(r.data.workflow_id, /^[0-9a-f-]{36}$/);
  assert.equal(typeof r.data.error, 'string');
  assert.ok(!('stack' in r.data));
  assert.ok(!r.text.includes('sk-leak-123'));
  assert.ok(!r.text.includes(MOCK_KEY));
  assert.ok(!r.text.includes('SENTINELSECRETTXT'));
  const row = await api('GET', `/api/workflows/${c.data.id}`, { token: TOKEN });
  assert.equal(row.data.status, 'FAILED');
  const ev = await api('GET', `/api/workflows/${c.data.id}/events`, { token: TOKEN });
  const types = ev.data.map((e) => e.event_type);
  assert.ok(types.includes('SENTINEL_FAILED'));
  assert.ok(!types.includes('SENTINEL_REVIEWED'), 'no review was ever produced');
  const failedRow = ev.data.find((e) => e.event_type === 'SENTINEL_FAILED');
  assert.equal(failedRow.agent, 'SENTINEL');
  const failed = JSON.parse(failedRow.details);
  assert.ok(!failed.message.includes('sk-leak-123'));
  assert.ok(!failed.message.includes('SENTINELSECRETTXT'));
});
await check('review with a 20k-char SENTINEL output -> 201 with the FULL review; stored as REVIEW artifact', async () => {
  assert.ok(BIG_DESIGN.length > db.MAX_DETAILS_LENGTH, 'fixture must exceed the event cap');
  mock.mode = 'big';
  let r;
  try {
    const c = await api('POST', '/api/workflows', { body: { request: 'big review task' }, token: TOKEN });
    assert.equal(c.status, 201);
    const id = c.data.id;
    assert.equal((await api('POST', `/api/workflows/${id}/approve`, { token: TOKEN })).status, 200);
    assert.equal((await api('POST', `/api/workflows/${id}/implement`, { token: TOKEN })).status, 201);
    r = await api('POST', `/api/workflows/${id}/review`, { token: TOKEN });
    assert.equal(r.status, 201);
    assert.equal(r.data.state, 'AWAITING_FINAL_APPROVAL');
    assert.equal(r.data.review, BIG_DESIGN, 'full review returned, not a preview');
    assert.match(r.data.artifact_id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    const ev = await api('GET', `/api/workflows/${id}/events`, { token: TOKEN });
    const reviewedEvent = ev.data.find((e) => e.event_type === 'SENTINEL_REVIEWED');
    assert.equal(reviewedEvent.agent, 'SENTINEL');
    const rec = JSON.parse(reviewedEvent.details);
    assert.equal(rec.truncated, true);
    assert.equal(rec.artifact_id, r.data.artifact_id, 'event references the artifact');
    assert.equal(rec.artifact_type, 'REVIEW');
    assert.equal(rec.size, BIG_DESIGN.length);
    assert.ok(rec.preview.length < BIG_DESIGN.length, 'inline copy is bounded');
    const list = await api('GET', `/api/workflows/${id}/artifacts`, { token: TOKEN });
    assert.deepEqual(list.data.map((a) => a.artifact_type), ['DESIGN', 'IMPLEMENTATION', 'REVIEW']);
    const review = list.data.find((a) => a.artifact_type === 'REVIEW');
    assert.equal(review.id, r.data.artifact_id);
    assert.equal(review.agent, 'SENTINEL');
    assert.equal(review.content, BIG_DESIGN, 'full review recoverable via the artifact');
  } finally {
    mock.mode = 'ok';
  }
});

// --------------------------------------------------------------- [11] complete
console.log('\n[11] complete (final human approval gate)');
let completedWf = null;
await check('complete from AWAITING_FINAL_APPROVAL -> 200 COMPLETED; no agent invoked', async () => {
  const c = await api('POST', '/api/workflows', { body: { request: 'completable task' }, token: TOKEN });
  assert.equal(c.status, 201);
  completedWf = c.data.id;
  assert.equal((await api('POST', `/api/workflows/${completedWf}/approve`, { token: TOKEN })).status, 200);
  assert.equal((await api('POST', `/api/workflows/${completedWf}/implement`, { token: TOKEN })).status, 201);
  assert.equal((await api('POST', `/api/workflows/${completedWf}/review`, { token: TOKEN })).status, 201);
  const before = mock.calls.length;
  const r = await api('POST', `/api/workflows/${completedWf}/complete`, { body: {}, token: TOKEN });
  assert.equal(r.status, 200);
  assert.equal(r.data.id, completedWf);
  assert.equal(r.data.status, 'COMPLETED');
  assert.equal(mock.calls.length, before, 'no agent is invoked on completion');
});
await check('complete: exact audit hop AWAITING_FINAL_APPROVAL -> COMPLETED + FINAL_APPROVED event', async () => {
  const ev = await api('GET', `/api/workflows/${completedWf}/events`, { token: TOKEN });
  const hops = ev.data.filter((e) => e.event_type === 'STATUS_CHANGED').map((e) => JSON.parse(e.details));
  assert.deepEqual(hops.at(-1), { from: 'AWAITING_FINAL_APPROVAL', to: 'COMPLETED' });
  const rec = ev.data.find((e) => e.event_type === 'FINAL_APPROVED');
  assert.ok(rec, 'FINAL_APPROVED event recorded');
  assert.equal(rec.agent, null);
});
await check('complete preserves the FULL existing workflow history (all prior events intact)', async () => {
  const ev = await api('GET', `/api/workflows/${completedWf}/events`, { token: TOKEN });
  const types = ev.data.map((e) => e.event_type);
  for (const expected of ['WORKFLOW_CREATED', 'DESIGN_STARTED', 'DESIGN_PROPOSED', 'DESIGN_COMPLETED', 'DESIGN_APPROVED', 'FORGE_OUTPUT', 'SENTINEL_REVIEWED', 'FINAL_APPROVED']) {
    assert.ok(types.includes(expected), `history retains ${expected}`);
  }
  const design = ev.data.find((e) => e.event_type === 'DESIGN_PROPOSED');
  assert.ok(design.details.includes('Add a queue worker'), 'original design text still recoverable');
});

await check('artifacts remain fully accessible after completion', async () => {
  mock.mode = 'big';
  try {
    const c = await api('POST', '/api/workflows', { body: { request: 'big completable task' }, token: TOKEN });
    assert.equal(c.status, 201);
    const id = c.data.id;
    assert.equal((await api('POST', `/api/workflows/${id}/approve`, { token: TOKEN })).status, 200);
    assert.equal((await api('POST', `/api/workflows/${id}/implement`, { token: TOKEN })).status, 201);
    assert.equal((await api('POST', `/api/workflows/${id}/review`, { token: TOKEN })).status, 201);
    const before = await api('GET', `/api/workflows/${id}/artifacts`, { token: TOKEN });
    assert.deepEqual(before.data.map((a) => a.artifact_type), ['DESIGN', 'IMPLEMENTATION', 'REVIEW']);
    const r = await api('POST', `/api/workflows/${id}/complete`, { body: {}, token: TOKEN });
    assert.equal(r.status, 200);
    assert.equal(r.data.status, 'COMPLETED');
    const after = await api('GET', `/api/workflows/${id}/artifacts`, { token: TOKEN });
    assert.equal(after.status, 200);
    assert.deepEqual(after.data.map((a) => a.artifact_type), ['DESIGN', 'IMPLEMENTATION', 'REVIEW']);
    for (const a of after.data) {
      const one = await api('GET', `/api/workflows/${id}/artifacts/${a.id}`, { token: TOKEN });
      assert.equal(one.status, 200, `artifact ${a.id} readable after completion`);
      assert.equal(one.data.id, a.id);
      assert.equal(one.data.workflow_id, id);
    }
  } finally {
    mock.mode = 'ok';
  }
});
await check('repeat completion -> 409 (already COMPLETED, allowed: [])', async () => {
  const r = await api('POST', `/api/workflows/${completedWf}/complete`, { body: {}, token: TOKEN });
  assert.equal(r.status, 409);
  assert.equal(r.data.from, 'COMPLETED');
  assert.equal(r.data.to, 'COMPLETED');
  assert.deepEqual(r.data.allowed, []);
  assert.equal((await api('GET', `/api/workflows/${completedWf}`, { token: TOKEN })).data.status, 'COMPLETED');
});
await check('completion from other states -> 409 with from/to/allowed', async () => {
  const c = await api('POST', '/api/workflows', { body: { request: 'early complete' }, token: TOKEN });
  assert.equal(c.status, 201);
  let r = await api('POST', `/api/workflows/${c.data.id}/complete`, { body: {}, token: TOKEN });
  assert.equal(r.status, 409);
  assert.equal(r.data.from, 'AWAITING_DESIGN_APPROVAL');
  assert.equal(r.data.to, 'COMPLETED');
  assert.deepEqual(r.data.allowed, ['DESIGN_APPROVED', 'DESIGNING', 'REJECTED', 'FAILED', 'CANCELLED']);
  assert.equal((await api('GET', `/api/workflows/${c.data.id}`, { token: TOKEN })).data.status, 'AWAITING_DESIGN_APPROVAL');
  const c2 = await api('POST', '/api/workflows', { body: { request: 'mid complete' }, token: TOKEN });
  assert.equal(c2.status, 201);
  db.updateWorkflowStatus(c2.data.id, 'REVIEWING');
  r = await api('POST', `/api/workflows/${c2.data.id}/complete`, { body: {}, token: TOKEN });
  assert.equal(r.status, 409);
  assert.equal(r.data.from, 'REVIEWING');
  assert.equal(r.data.to, 'COMPLETED');
  assert.deepEqual(r.data.allowed, ['AWAITING_FINAL_APPROVAL', 'IMPLEMENTING', 'REJECTED', 'FAILED', 'CANCELLED']);
  assert.equal((await api('GET', `/api/workflows/${c2.data.id}`, { token: TOKEN })).data.status, 'REVIEWING');
  const c3 = await api('POST', '/api/workflows', { body: { request: 'failing complete' }, token: TOKEN });
  assert.equal(c3.status, 201);
  db.updateWorkflowStatus(c3.data.id, 'FAILED');
  r = await api('POST', `/api/workflows/${c3.data.id}/complete`, { body: {}, token: TOKEN });
  assert.equal(r.status, 409);
  assert.equal(r.data.from, 'FAILED');
  assert.deepEqual(r.data.allowed, []);
});
await check('complete unknown id -> 404', async () => {
  assert.equal((await api('POST', '/api/workflows/00000000-0000-0000-0000-000000000000/complete', { body: {}, token: TOKEN })).status, 404);
});

await check('complete rejects invalid bodies (400); malformed JSON -> 400; no side effects', async () => {
  const badBodies = [{ reason: 'x' }, { agent: 'FORGE' }, { instruction: 'deploy now' }, [1, 2]];
  for (const bad of badBodies) {
    const r = await api('POST', `/api/workflows/${completedWf}/complete`, { body: bad, token: TOKEN });
    assert.equal(r.status, 400, `expected 400 for ${JSON.stringify(bad)}: got ${JSON.stringify(r.data)}`);
    assert.equal(typeof r.data.error, 'string');
    assert.ok(!('stack' in r.data));
  }
  const malformed = await api('POST', `/api/workflows/${completedWf}/complete`, { raw: '{not-json', token: TOKEN });
  assert.equal(malformed.status, 400);
  assert.equal((await api('GET', `/api/workflows/${completedWf}`, { token: TOKEN })).data.status, 'COMPLETED', 'state unchanged by rejected bodies');
});
await check('complete requires auth: 401 without/wrong token; 403 when the token is unset', async () => {
  const none = await api('POST', `/api/workflows/${completedWf}/complete`, { body: {} });
  assert.equal(none.status, 401);
  const wrong = await api('POST', `/api/workflows/${completedWf}/complete`, { body: {}, token: 'attacker-guess' });
  assert.equal(wrong.status, 401);
  assert.ok(!wrong.text.includes(TOKEN));
  const saved = process.env.WORKFLOW_API_TOKEN;
  delete process.env.WORKFLOW_API_TOKEN;
  let r;
  try {
    r = await api('POST', `/api/workflows/${completedWf}/complete`, { body: {}, token: TOKEN });
  } finally {
    process.env.WORKFLOW_API_TOKEN = saved;
  }
  assert.equal(r.status, 403);
  assert.equal((await api('GET', `/api/workflows/${completedWf}`, { token: TOKEN })).data.status, 'COMPLETED');
});

// ------------------------------------------------------------------ summary
server.close();
llm.close();
db.close();
fs.rmSync(tmpDir, { recursive: true, force: true });
const total = passed + failed;
console.log(`\n${passed}/${total} checks passed${failed ? ` — ${failed} FAILED` : ''}`);
process.exit(failed === 0 ? 0 : 1);