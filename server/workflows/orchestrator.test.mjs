/**
 * Phase 1C — orchestrator + agent gateway tests.
 * Run with: node server/workflows/orchestrator.test.mjs
 *
 * Conventions mirror database.test.mjs / api.test.mjs: standalone node script,
 * node:assert, temp WORKFLOW_DATA_DIR, no network (agent calls are injected;
 * the real agents.callAgent is exercised with a stubbed global fetch).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-workflows-orch-'));
process.env.WORKFLOW_DATA_DIR = tmpDir;
delete process.env.OPEN_WEBUI_URL;
delete process.env.OPEN_WEBUI_API_KEY;

const orch = await import('./orchestrator.mjs');
const db = await import('./database.mjs');
const machine = await import('./machine.mjs');
const agents = await import('./agents.mjs');

let passed = 0;
let failed = 0;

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

/** Mock agent that only answers ARCHITECT and records every call. */
function makeMockAgent(designText = '# Design\n\n1. Add a queue worker\n2. Add limits') {
  const calls = [];
  const agent = async (id, prompt) => {
    calls.push({ id, prompt });
    if (id !== 'ARCHITECT') throw new Error(`mock agent: unexpected id ${id}`);
    return designText;
  };
  return { agent, calls };
}

/** Mock agent that answers ARCHITECT and FORGE, recording every call. */
function makeForgeAgent(forgeText = '# Implementation\n\n```js\nexport function rateLimit(ms) { return setTimeout(ms); }\n```') {
  const calls = [];
  const agent = async (id, prompt) => {
    calls.push({ id, prompt });
    if (id === 'ARCHITECT') return '# Design\n\n1. Add a queue worker\n2. Add limits';
    if (id === 'FORGE') return forgeText;
    throw new Error(`mock agent: unexpected id ${id}`);
  };
  return { agent, calls };
}

const failingAgent = (err) => async () => { throw err; };

// ---------------------------------------------------------------- [1] happy path
console.log('\n[1] startWorkflow happy path');
const mock = makeMockAgent();
let wf;
await check('startWorkflow returns { id, state, design } and parks at AWAITING_DESIGN_APPROVAL', async () => {
  wf = await orch.startWorkflow('Add rate limiting to the public API', { callAgent: mock.agent });
  assert.match(wf.id, /^[0-9a-f-]{36}$/);
  assert.equal(wf.state, 'AWAITING_DESIGN_APPROVAL');
  assert.equal(typeof wf.design, 'string');
  assert.ok(wf.design.length > 0);
  const row = db.getWorkflow(wf.id);
  assert.equal(row.status, 'AWAITING_DESIGN_APPROVAL');
  assert.equal(row.request, 'Add rate limiting to the public API');
});
await check('only ARCHITECT was invoked, with a prompt containing the task', () => {
  assert.equal(mock.calls.length, 1);
  assert.equal(mock.calls[0].id, 'ARCHITECT');
  assert.ok(mock.calls[0].prompt.includes('Add rate limiting to the public API'));
});
await check('audit trail is complete and ordered, design stored on DESIGN_PROPOSED', () => {
  const events = db.getWorkflowEvents(wf.id);
  assert.deepEqual(events.map((e) => e.event_type), [
    'WORKFLOW_CREATED',
    'STATUS_CHANGED',
    'DESIGN_STARTED',
    'DESIGN_PROPOSED',
    'STATUS_CHANGED',
    'DESIGN_COMPLETED',
  ]);
  const proposed = events.find((e) => e.event_type === 'DESIGN_PROPOSED');
  const details = JSON.parse(proposed.details);
  assert.equal(details.agent, 'ARCHITECT');
  assert.ok(details.design.includes('queue worker'));
});
await check('STATUS_CHANGED events record the exact from/to hops', () => {
  const changes = db.getWorkflowEvents(wf.id)
    .filter((e) => e.event_type === 'STATUS_CHANGED')
    .map((e) => JSON.parse(e.details));
  assert.deepEqual(changes, [
    { from: 'CREATED', to: 'DESIGNING' },
    { from: 'DESIGNING', to: 'AWAITING_DESIGN_APPROVAL' },
  ]);
});

// ---------------------------------------------------------- [2] approve (human gate)
console.log('\n[2] approveDesign (human gate)');
await check('approveDesign moves AWAITING_DESIGN_APPROVAL -> DESIGN_APPROVED without calling FORGE', () => {
  const before = mock.calls.length;
  const updated = orch.approveDesign(wf.id);
  assert.equal(updated.status, 'DESIGN_APPROVED');
  assert.ok(db.getWorkflowEvents(wf.id).some((e) => e.event_type === 'DESIGN_APPROVED'));
  assert.equal(mock.calls.length, before, 'no agent calls after approval — FORGE must stay explicit');
});
await check('approveDesign rejects any state other than AWAITING_DESIGN_APPROVAL (409)', () => {
  assert.throws(() => orch.approveDesign(wf.id), (err) => {
    assert.ok(err instanceof machine.WorkflowTransitionError);
    assert.equal(err.code, 'WORKFLOW_TRANSITION');
    assert.equal(err.status, 409);
    return true;
  });
});
await check('approveDesign validates the id and unknown ids (404)', () => {
  assert.throws(() => orch.approveDesign(''), TypeError);
  assert.throws(() => orch.approveDesign(42), TypeError);
  assert.throws(() => orch.approveDesign('x'.repeat(129)), RangeError, 'id too long');
  assert.throws(() => orch.approveDesign('not-a-uuid'), orch.WorkflowNotFoundError);
  assert.throws(() => orch.approveDesign('00000000-0000-0000-0000-000000000000'), orch.WorkflowNotFoundError);
});

// ---------------------------------------------------------------- [3] rejection
console.log('\n[3] rejectWorkflow');
const mock3 = makeMockAgent();
await check('rejectWorkflow records the human reason and ends the workflow', async () => {
  const w = await orch.startWorkflow('Design the auth overhaul', { callAgent: mock3.agent });
  const updated = orch.rejectWorkflow(w.id, 'Budget is too high');
  assert.equal(updated.status, 'REJECTED');
  const ev = db.getWorkflowEvents(w.id).find((e) => e.event_type === 'WORKFLOW_REJECTED');
  assert.ok(ev);
  assert.equal(JSON.parse(ev.details).reason, 'Budget is too high');
});
await check('rejectWorkflow refuses terminal states, empty reasons, unknown ids', async () => {
  const w = await orch.startWorkflow('Another task', { callAgent: mock3.agent });
  orch.rejectWorkflow(w.id, 'no longer needed');
  assert.throws(() => orch.rejectWorkflow(w.id, 'again'), machine.WorkflowTransitionError);
  const w2 = await orch.startWorkflow('Third task', { callAgent: mock3.agent });
  assert.throws(() => orch.rejectWorkflow(w2.id, ''), TypeError);
  assert.throws(() => orch.rejectWorkflow(w2.id, 'x'.repeat(2001)), RangeError);
  assert.throws(
    () => orch.rejectWorkflow('00000000-0000-0000-0000-000000000000', 'r'),
    orch.WorkflowNotFoundError
  );
});

// ---------------------------------------------------------------- [4] cancellation
console.log('\n[4] cancelWorkflow');
await check('cancelWorkflow ends an active (CREATED) workflow with an audit event', () => {
  const w = db.createWorkflow('Task that should be cancelled');
  const updated = orch.cancelWorkflow(w.id);
  assert.equal(updated.status, 'CANCELLED');
  assert.ok(db.getWorkflowEvents(w.id).some((e) => e.event_type === 'WORKFLOW_CANCELLED'));
});
await check('cancelWorkflow refuses terminal states and unknown ids', async () => {
  const w = await orch.startWorkflow('Cancel after reject', { callAgent: makeMockAgent().agent });
  orch.rejectWorkflow(w.id, 'rejected first'); // legal: AWAITING_DESIGN_APPROVAL -> REJECTED
  assert.throws(() => orch.cancelWorkflow(w.id), machine.WorkflowTransitionError);
  assert.throws(() => orch.cancelWorkflow('00000000-0000-0000-0000-000000000000'), orch.WorkflowNotFoundError);
});
await check('rejectWorkflow is NOT legal from CREATED (machine allows only DESIGNING/FAILED/CANCELLED)', () => {
  const w = db.createWorkflow('Reject from CREATED test');
  assert.throws(() => orch.rejectWorkflow(w.id, 'nope'), machine.WorkflowTransitionError);
  assert.equal(db.getWorkflow(w.id).status, 'CREATED', 'row untouched by rejected attempt');
});

// ------------------------------------------------- [5] invalid transitions (machine)
console.log('\n[5] invalid transitions are impossible');
await check('a forced terminal state (COMPLETED) blocks approve/reject/cancel', () => {
  const w = db.createWorkflow('Forced terminal state test');
  db.updateWorkflowStatus(w.id, 'COMPLETED'); // raw DB write to simulate a completed workflow
  assert.throws(() => orch.approveDesign(w.id), machine.WorkflowTransitionError);
  assert.throws(() => orch.rejectWorkflow(w.id, 'r'), machine.WorkflowTransitionError);
  assert.throws(() => orch.cancelWorkflow(w.id), machine.WorkflowTransitionError);
  // And the DB row is untouched by the attempts:
  assert.equal(db.getWorkflow(w.id).status, 'COMPLETED');
});
await check('approveDesign from CREATED is rejected (not just AWAITING_DESIGN_APPROVAL)', () => {
  const w = db.createWorkflow('Approve too early test');
  assert.throws(() => orch.approveDesign(w.id), machine.WorkflowTransitionError);
});

// ------------------------------------------------------------ [6] agent failure
console.log('\n[6] ARCHITECT failure path');
await check('failure marks workflow FAILED, never leaves it DESIGNING', async () => {
  const leaky = new Error('upstream 500: key sk-abcd1234abcdef1234 was rejected');
  let thrown = null;
  try {
    await orch.startWorkflow('Sensitive SECRETPROMPTTEXT task', { callAgent: failingAgent(leaky) });
  } catch (err) {
    thrown = err;
  }
  assert.ok(thrown instanceof orch.WorkflowDesignError, 'expected WorkflowDesignError');
  assert.equal(thrown.status, 502);
  assert.equal(thrown.workflowId?.length, 36);
  const row = db.getWorkflow(thrown.workflowId);
  assert.equal(row.status, 'FAILED');
  const events = db.getWorkflowEvents(thrown.workflowId).map((e) => e.event_type);
  assert.ok(events.includes('DESIGN_FAILED'));
  assert.ok(!events.includes('DESIGN_PROPOSED'), 'no design was ever proposed');
});
await check('DESIGN_FAILED event is sanitised: no key, no request prompt', async () => {
  const leaky = new Error('upstream 500: key sk-abcd1234abcdef1234 was rejected');
  let id;
  try {
    await orch.startWorkflow('Sensitive SECRETPROMPTTEXT task', { callAgent: failingAgent(leaky) });
  } catch (err) {
    id = err.workflowId;
  }
  const ev = db.getWorkflowEvents(id).find((e) => e.event_type === 'DESIGN_FAILED');
  assert.ok(ev);
  assert.ok(!ev.details.includes('sk-abcd1234abcdef1234'), 'key must be redacted');
  assert.ok(!ev.details.includes('SECRETPROMPTTEXT'), 'request prompt must never be logged');
  assert.ok(ev.details.length < 1000, 'details must stay bounded');
  const parsed = JSON.parse(ev.details);
  assert.ok(parsed.name && parsed.message);
});
await check('empty / non-string ARCHITECT output is treated as a failure', async () => {
  for (const bad of ['', null, { design: 'x' }]) {
    let id;
    try {
      await orch.startWorkflow('bad output task', { callAgent: async () => bad });
      throw new Error('should have thrown');
    } catch (err) {
      assert.ok(err instanceof orch.WorkflowDesignError, `expected WorkflowDesignError for ${String(bad)}`);
      id = err.workflowId;
    }
    assert.equal(db.getWorkflow(id).status, 'FAILED');
  }
});
await check('startWorkflow validates the request before any side effect', async () => {
  const before = db.listWorkflows().length;
  await assert.rejects(orch.startWorkflow('', { callAgent: mock.agent }), TypeError);
  await assert.rejects(orch.startWorkflow(null, { callAgent: mock.agent }), TypeError);
  await assert.rejects(orch.startWorkflow(42, { callAgent: mock.agent }), TypeError);
  await assert.rejects(orch.startWorkflow('a'.repeat(50_001), { callAgent: mock.agent }), RangeError);
  assert.equal(db.listWorkflows().length, before, 'no workflow row may exist on invalid input');
});

// ------------------------------------------------- [7] runForge (FORGE stage)
console.log('\n[7] runForge (implementation stage)');
await check('runForge runs DESIGN_APPROVED -> IMPLEMENTING -> REVIEWING and returns { id, state }', async () => {
  const forge = makeForgeAgent();
  const w = await orch.startWorkflow('Rate-limit the API', { callAgent: forge.agent });
  orch.approveDesign(w.id); // -> DESIGN_APPROVED
  const before = forge.calls.length;
  const result = await orch.runForge(w.id, { callAgent: forge.agent, instruction: 'Prefer middleware over a proxy' });
  assert.equal(result.id, w.id);
  assert.equal(result.status, 'REVIEWING');
  assert.equal(db.getWorkflow(w.id).status, 'REVIEWING');
  assert.equal(forge.calls.length, before + 1);
  assert.equal(forge.calls.at(-1).id, 'FORGE');
  assert.ok(forge.calls.at(-1).prompt.includes('queue worker'), 'prompt must include the approved design');
  assert.ok(forge.calls.at(-1).prompt.includes('Prefer middleware over a proxy'));
});
await check('runForge persists FORGE_OUTPUT with the raw text and a full audit trail', async () => {
  const forge = makeForgeAgent('# Impl\n\nconst rateLimiter = require("express-rate-limit");');
  const w = await orch.startWorkflow('Another rate-limit task', { callAgent: forge.agent });
  orch.approveDesign(w.id);
  await orch.runForge(w.id, { callAgent: forge.agent });
  const events = db.getWorkflowEvents(w.id);
  const types = events.map((e) => e.event_type);
  assert.deepEqual(types.slice(-3), ['STATUS_CHANGED', 'FORGE_OUTPUT', 'STATUS_CHANGED']);
  const out = events.find((e) => e.event_type === 'FORGE_OUTPUT');
  assert.equal(out.details, '# Impl\n\nconst rateLimiter = require("express-rate-limit");');
  assert.equal(out.agent, 'FORGE');
});
await check('runForge works with no instruction (design only)', async () => {
  const forge = makeForgeAgent();
  const w = await orch.startWorkflow('Task without instruction', { callAgent: forge.agent });
  orch.approveDesign(w.id);
  const result = await orch.runForge(w.id, { callAgent: forge.agent });
  assert.equal(result.status, 'REVIEWING');
  assert.ok(forge.calls.at(-1).prompt.includes('queue worker'));
});
await check('runForge refuses states other than DESIGN_APPROVED (409)', async () => {
  const forge = makeForgeAgent();
  const w = await orch.startWorkflow('Not approved yet', { callAgent: forge.agent });
  assert.equal(db.getWorkflow(w.id).status, 'AWAITING_DESIGN_APPROVAL');
  await assert.rejects(orch.runForge(w.id, { callAgent: forge.agent }), machine.WorkflowTransitionError);
  assert.equal(db.getWorkflow(w.id).status, 'AWAITING_DESIGN_APPROVAL', 'row untouched');
});
await check('runForge unknown id -> WorkflowNotFoundError', async () => {
  await assert.rejects(orch.runForge('00000000-0000-0000-0000-000000000000', { callAgent: makeForgeAgent().agent }), orch.WorkflowNotFoundError);
});
await check('runForge validates instruction (empty / wrong type are 400-level TypeErrors)', async () => {
  const forge = makeForgeAgent();
  const w = await orch.startWorkflow('Instruction validation task', { callAgent: forge.agent });
  orch.approveDesign(w.id);
  await assert.rejects(orch.runForge(w.id, { callAgent: forge.agent, instruction: '' }), TypeError);
  await assert.rejects(orch.runForge(w.id, { callAgent: forge.agent, instruction: '   ' }), TypeError);
  await assert.rejects(orch.runForge(w.id, { callAgent: forge.agent, instruction: 42 }), TypeError);
});
await check('FORGE failure marks the workflow FAILED with a FORGE_FAILED event, never leaves it IMPLEMENTING', async () => {
  const boom = new Error('upstream 500: key sk-abcd1234abcdef1234 was rejected');
  const w = await orch.startWorkflow('Forge failure task', { callAgent: makeForgeAgent().agent });
  orch.approveDesign(w.id);
  let thrown = null;
  try {
    await orch.runForge(w.id, { callAgent: failingAgent(boom) });
  } catch (err) {
    thrown = err;
  }
  assert.ok(thrown instanceof orch.WorkflowImplementationError, 'expected WorkflowImplementationError');
  assert.equal(thrown.status, 502);
  assert.equal(thrown.workflowId, w.id);
  assert.equal(db.getWorkflow(w.id).status, 'FAILED');
  const ev = db.getWorkflowEvents(w.id).find((e) => e.event_type === 'FORGE_FAILED');
  assert.ok(ev);
  assert.ok(!ev.details.includes('sk-abcd1234abcdef1234'), 'key must be redacted');
  assert.ok(ev.details.length < 1000, 'details must stay bounded');
});
await check('empty / non-string FORGE output is treated as a failure', async () => {
  for (const bad of ['', null, { code: 'x' }]) {
    const agent = async (id, prompt) => {
      if (id === 'ARCHITECT') return '# Design';
      return bad;
    };
    const w = await orch.startWorkflow('bad forge output', { callAgent: agent });
    orch.approveDesign(w.id);
    let id;
    try {
      await orch.runForge(w.id, { callAgent: agent });
      throw new Error('should have thrown');
    } catch (err) {
      assert.ok(err instanceof orch.WorkflowImplementationError, `expected WorkflowImplementationError for ${JSON.stringify(bad)}`);
      id = err.workflowId;
    }
    assert.equal(db.getWorkflow(id).status, 'FAILED');
  }
});

// --------------------------------------- [9] agents.mjs gateway (stubbed fetch)
// ------------------------------------------- [8] artifacts (large outputs)
console.log('\n[8] artifacts: outputs beyond the audit event cap');
const BIG_DESIGN = `# Large design\n${'d'.repeat(19_900)}\nTAIL-DESIGN-SENTINEL`;
const BIG_FORGE = `# Large implementation\n${'f'.repeat(19_900)}\nTAIL-FORGE-SENTINEL`;

await check('both fixture outputs exceed the inline event cap', () => {
  assert.ok(BIG_DESIGN.length > db.MAX_DETAILS_LENGTH, `BIG_DESIGN is ${BIG_DESIGN.length} chars`);
  assert.ok(BIG_FORGE.length > db.MAX_DETAILS_LENGTH, `BIG_FORGE is ${BIG_FORGE.length} chars`);
});

let bigDesignWf = null;
await check('design > 9k -> DESIGN artifact with FULL content; DESIGN_PROPOSED carries a bounded reference', async () => {
  const agent = async (id) => (id === 'ARCHITECT' ? BIG_DESIGN : 'ignored');
  bigDesignWf = await orch.startWorkflow('Large design task', { callAgent: agent });
  assert.equal(bigDesignWf.design, BIG_DESIGN, 'startWorkflow still returns the full design');
  const artifacts = db.getWorkflowArtifacts(bigDesignWf.id);
  assert.equal(artifacts.length, 1);
  assert.equal(artifacts[0].agent, 'ARCHITECT');
  assert.equal(artifacts[0].artifact_type, 'DESIGN');
  assert.equal(artifacts[0].content, BIG_DESIGN, 'artifact holds the FULL design');
  const proposed = db.getWorkflowEvents(bigDesignWf.id).find((e) => e.event_type === 'DESIGN_PROPOSED');
  const details = JSON.parse(proposed.details);
  assert.equal(details.artifact_id, artifacts[0].id);
  assert.equal(details.artifact_type, 'DESIGN');
  assert.equal(details.size, BIG_DESIGN.length);
  assert.equal(details.truncated, true);
  assert.ok(details.design.length < BIG_DESIGN.length, 'inline copy is a bounded preview');
  assert.ok(proposed.details.length <= db.MAX_DETAILS_LENGTH, 'event details stay within the DB cap');
});

await check('runForge recovers the FULL design from the artifact (tail sentinel in the FORGE prompt)', async () => {
  const forge = makeForgeAgent();
  orch.approveDesign(bigDesignWf.id);
  const result = await orch.runForge(bigDesignWf.id, { callAgent: forge.agent });
  assert.equal(result.status, 'REVIEWING');
  assert.ok(
    forge.calls.at(-1).prompt.includes('TAIL-DESIGN-SENTINEL'),
    'loadDesign must resolve the full content from the artifact'
  );
});

await check('FORGE output > event cap -> IMPLEMENTATION artifact; bounded envelope event; getForgeOutput resolves full text', async () => {
  const forge = makeForgeAgent(BIG_FORGE);
  const w = await orch.startWorkflow('Large forge task', { callAgent: forge.agent });
  orch.approveDesign(w.id);
  await orch.runForge(w.id, { callAgent: forge.agent });
  const out = db.getWorkflowEvents(w.id).find((e) => e.event_type === 'FORGE_OUTPUT');
  const envelope = JSON.parse(out.details);
  assert.equal(envelope.artifact_type, 'IMPLEMENTATION');
  assert.equal(envelope.truncated, true);
  assert.equal(envelope.size, BIG_FORGE.length);
  assert.equal(envelope.preview, BIG_FORGE.slice(0, 500));
  assert.ok(out.details.length <= db.MAX_DETAILS_LENGTH, 'event stays within the cap');
  const artifacts = db.getWorkflowArtifacts(w.id);
  assert.equal(artifacts.length, 1);
  assert.equal(artifacts[0].agent, 'FORGE');
  assert.equal(artifacts[0].artifact_type, 'IMPLEMENTATION');
  assert.equal(artifacts[0].content, BIG_FORGE, 'artifact holds the FULL implementation');
  const resolved = orch.getForgeOutput(w.id);
  assert.equal(resolved.content, BIG_FORGE, 'full implementation recovered from the artifact');
  assert.equal(resolved.artifactId, artifacts[0].id);
});

await check('boundary: 10_000 chars stays inline (legacy shape), 10_001 goes to an artifact', async () => {
  const atCap = 'z'.repeat(db.MAX_DETAILS_LENGTH);
  const inlineForge = makeForgeAgent(atCap);
  const w1 = await orch.startWorkflow('Boundary inline task', { callAgent: inlineForge.agent });
  orch.approveDesign(w1.id);
  await orch.runForge(w1.id, { callAgent: inlineForge.agent });
  const out1 = db.getWorkflowEvents(w1.id).find((e) => e.event_type === 'FORGE_OUTPUT');
  assert.equal(out1.details, atCap, 'legacy shape: raw text as details');
  assert.deepEqual(db.getWorkflowArtifacts(w1.id), [], 'no artifact at the cap');
  assert.deepEqual(orch.getForgeOutput(w1.id), { content: atCap, artifactId: null });

  const overCap = 'z'.repeat(db.MAX_DETAILS_LENGTH + 1);
  const overForge = makeForgeAgent(overCap);
  const w2 = await orch.startWorkflow('Boundary artifact task', { callAgent: overForge.agent });
  orch.approveDesign(w2.id);
  await orch.runForge(w2.id, { callAgent: overForge.agent });
  const artifacts = db.getWorkflowArtifacts(w2.id);
  assert.equal(artifacts.length, 1);
  assert.equal(artifacts[0].content, overCap);
  assert.equal(orch.getForgeOutput(w2.id).content, overCap);
});

await check('getForgeOutput: no implementation yet -> nulls; unknown id -> WorkflowNotFoundError', async () => {
  const w = db.createWorkflow('never forged');
  assert.deepEqual(orch.getForgeOutput(w.id), { content: null, artifactId: null });
  assert.throws(() => orch.getForgeOutput('00000000-0000-0000-0000-000000000000'), orch.WorkflowNotFoundError);
});

console.log('\n[9] agents.callAgent gateway safety');
await check('only the whitelisted agents are accepted (exact case, no NEXUS/PIXEL)', async () => {
  for (const bad of ['NEXUS', 'PIXEL', 'EVALUATOR', 'architect', 'Architect', 42, null, '']) {
    await assert.rejects(agents.callAgent(bad, 'hi'), agents.UnknownAgentError);
  }
});
await check('prompt is validated before any network activity', async () => {
  await assert.rejects(agents.callAgent('ARCHITECT', ''), TypeError);
  await assert.rejects(agents.callAgent('ARCHITECT', '   '), TypeError);
  await assert.rejects(agents.callAgent('ARCHITECT', null), TypeError);
  await assert.rejects(agents.callAgent('ARCHITECT', 'a'.repeat(50_001)), RangeError);
});
await check('secure no-op default when OPEN_WEBUI_URL is unset', async () => {
  delete process.env.OPEN_WEBUI_URL;
  delete process.env.OPEN_WEBUI_API_KEY;
  await assert.rejects(agents.callAgent('ARCHITECT', 'design'), agents.AgentNotConfiguredError);
});
const realFetch = globalThis.fetch;
function openWebUIResponse(content, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({ choices: [{ message: { content } }] }),
  };
}
await check('posts to Open WebUI, sends the key only as a header, returns content', async () => {
  process.env.OPEN_WEBUI_URL = 'http://127.0.0.1:39999';
  process.env.OPEN_WEBUI_API_KEY = 'sk-test-key-1234567890abcdef';
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url, init });
    return openWebUIResponse('# Plan\n1. step');
  };
  try {
    const out = await agents.callAgent('ARCHITECT', 'Design a queue service');
    assert.ok(out.includes('Plan'));
    assert.equal(seen.length, 1);
    assert.match(seen[0].url, /http:\/\/127\.0\.0\.1:39999\/api\/chat\/completions$/);
    const body = JSON.parse(seen[0].init.body);
    assert.equal(body.model, 'architect');
    assert.equal(body.stream, false);
    assert.ok(body.messages.some((m) => m.content.includes('Design a queue service')));
    assert.ok(body.messages.some((m) => m.role === 'system'));
    assert.equal(seen[0].init.headers.Authorization, 'Bearer sk-test-key-1234567890abcdef');
    assert.ok(!JSON.stringify(body).includes('sk-test-key-1234567890abcdef'), 'key must not be in body');
  } finally {
    globalThis.fetch = realFetch;
  }
});
await check('upstream HTTP failure surfaces a safe error (no body/key leakage)', async () => {
  process.env.OPEN_WEBUI_URL = 'http://127.0.0.1:39999';
  globalThis.fetch = async () =>
    openWebUIResponse('api key sk-hidden-999 is invalid', 500);
  try {
    await assert.rejects(agents.callAgent('SENTINEL', 'review'), (err) => {
      assert.ok(err instanceof agents.AgentCallError);
      assert.match(err.message, /500/);
      assert.ok(!err.message.includes('sk-hidden-999'));
      return true;
    });
  } finally {
    globalThis.fetch = realFetch;
  }
  delete process.env.OPEN_WEBUI_URL;
  delete process.env.OPEN_WEBUI_API_KEY;
});
await check('empty upstream content is rejected', async () => {
  process.env.OPEN_WEBUI_URL = 'http://127.0.0.1:39999';
  globalThis.fetch = async () => openWebUIResponse('   ');
  try {
    await assert.rejects(agents.callAgent('FORGE', 'build'), agents.AgentCallError);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.OPEN_WEBUI_URL;
    delete process.env.OPEN_WEBUI_API_KEY;
  }
});

// ------------------------------- [10] runSentinel (SENTINEL review stage)
console.log('\n[10] runSentinel (review stage, explicit)');

function makeSentinelAgent(reviewText = '# Review\n\n1. No critical vulnerabilities\n2. Add input validation') {
  const calls = [];
  const agent = async (id, prompt) => {
    calls.push({ id, prompt });
    if (id === 'ARCHITECT') return '# Design\n\n1. Add a queue worker\n2. Add limits';
    if (id === 'FORGE') return '# Implementation\n\nexport function rateLimit(ms) { return ms; }';
    if (id === 'SENTINEL') return reviewText;
    throw new Error(`mock agent: unexpected id ${id}`);
  };
  return { agent, calls };
}

async function forgeToReviewing(agent) {
  const w = await orch.startWorkflow('Sentinel stage task', { callAgent: agent });
  orch.approveDesign(w.id);
  await orch.runForge(w.id, { callAgent: agent });
  return w.id;
}

await check('runSentinel: REVIEWING -> AWAITING_FINAL_APPROVAL; SENTINEL called once with task + full design + full implementation', async () => {
  const { agent, calls } = makeSentinelAgent('# Review\n\n## Security\n- Low: none found\n\n## Improvements\n- Add tests');
  const id = await forgeToReviewing(agent);
  assert.equal(db.getWorkflow(id).status, 'REVIEWING');
  const updated = await orch.runSentinel(id, { callAgent: agent });
  assert.equal(updated.status, 'AWAITING_FINAL_APPROVAL');
  assert.ok(calls.some((c) => c.id === 'SENTINEL'), 'SENTINEL was invoked');
  assert.equal(calls.filter((c) => c.id === 'SENTINEL').length, 1, 'SENTINEL invoked exactly once');
  const prompt = calls.find((c) => c.id === 'SENTINEL').prompt;
  assert.ok(prompt.includes('Sentinel stage task'), 'prompt includes the original request');
  assert.ok(prompt.includes('# Design'), 'prompt includes the full design');
  assert.ok(prompt.includes('export function rateLimit'), 'prompt includes the full implementation');
  assert.ok(/UNTRUSTED DATA/i.test(prompt), 'design/implementation framed as untrusted data');
  const events = db.getWorkflowEvents(id);
  const reviewed = events.find((e) => e.event_type === 'SENTINEL_REVIEWED');
  assert.ok(reviewed, 'SENTINEL_REVIEWED event recorded');
  assert.equal(reviewed.agent, 'SENTINEL');
  assert.equal(reviewed.details, '# Review\n\n## Security\n- Low: none found\n\n## Improvements\n- Add tests', 'small review stored inline');
  const hops = events
    .filter((e) => e.event_type === 'STATUS_CHANGED')
    .map((e) => JSON.parse(e.details));
  assert.ok(hops.some((h) => h.from === 'REVIEWING' && h.to === 'AWAITING_FINAL_APPROVAL'), 'transition recorded');
});

await check('runSentinel: cannot run before FORGE (AWAITING_DESIGN_APPROVAL / DESIGN_APPROVED) -> WorkflowTransitionError(409, to AWAITING_FINAL_APPROVAL)', async () => {
  const { agent, calls } = makeSentinelAgent();
  const w = await orch.startWorkflow('Pre-forge review attempt', { callAgent: agent });
  await assert.rejects(
    orch.runSentinel(w.id, { callAgent: agent }),
    (err) => err instanceof machine.WorkflowTransitionError
      && err.from === 'AWAITING_DESIGN_APPROVAL'
      && err.to === 'AWAITING_FINAL_APPROVAL'
      && err.status === 409
  );
  assert.equal(db.getWorkflow(w.id).status, 'AWAITING_DESIGN_APPROVAL', 'state unchanged on 409');
  assert.ok(!calls.some((c) => c.id === 'SENTINEL'), 'SENTINEL never called on 409');
  orch.approveDesign(w.id);
  await assert.rejects(
    orch.runSentinel(w.id, { callAgent: agent }),
    (err) => err instanceof machine.WorkflowTransitionError && err.from === 'DESIGN_APPROVED'
  );
});

await check('runSentinel: not auto-triggered — only an explicit call advances REVIEWING; a second call is a 409', async () => {
  const { agent } = makeSentinelAgent();
  const id = await forgeToReviewing(agent);
  assert.equal(db.getWorkflow(id).status, 'REVIEWING', 'still REVIEWING after forge — review never auto-runs');
  await orch.runSentinel(id, { callAgent: agent });
  await assert.rejects(
    orch.runSentinel(id, { callAgent: agent }),
    (err) => err instanceof machine.WorkflowTransitionError && err.from === 'AWAITING_FINAL_APPROVAL'
  );
  assert.equal(db.getWorkflow(id).status, 'AWAITING_FINAL_APPROVAL', 'review never auto-approves');
});

await check('runSentinel: unknown id -> WorkflowNotFoundError(404)', async () => {
  await assert.rejects(
    orch.runSentinel('00000000-0000-0000-0000-000000000000'),
    (err) => err instanceof orch.WorkflowNotFoundError && err.status === 404
  );
});

await check('runSentinel: prompt contains the FULL design and FULL implementation resolved from workflow_artifacts', async () => {
  const calls = [];
  const bigAgent = async (id, prompt) => {
    calls.push({ id, prompt });
    if (id === 'ARCHITECT') return BIG_DESIGN;
    if (id === 'FORGE') return BIG_FORGE;
    if (id === 'SENTINEL') return '# Review\n\n## Findings\nnone';
    throw new Error(`mock agent: unexpected id ${id}`);
  };
  const w = await orch.startWorkflow('Large review input', { callAgent: bigAgent });
  orch.approveDesign(w.id);
  await orch.runForge(w.id, { callAgent: bigAgent });
  await orch.runSentinel(w.id, { callAgent: bigAgent });
  const sentinelCall = calls[calls.length - 1];
  assert.equal(sentinelCall.id, 'SENTINEL');
  assert.ok(sentinelCall.prompt.includes('TAIL-DESIGN-SENTINEL'), 'full design (artifact tail) in SENTINEL prompt');
  assert.ok(sentinelCall.prompt.includes('TAIL-FORGE-SENTINEL'), 'full implementation (artifact tail) in SENTINEL prompt');
  assert.ok(sentinelCall.prompt.length > 20_000, 'prompt holds the full text, not a preview');
});

await check('runSentinel: review > 10k chars -> FULL REVIEW artifact + bounded event envelope; getSentinelReview resolves full text', async () => {
  const bigReview = `# Large review\n${'r'.repeat(19_875)}\nTAIL-REVIEW-MARKER`;
  const { agent } = makeSentinelAgent(bigReview);
  const id = await forgeToReviewing(agent);
  await orch.runSentinel(id, { callAgent: agent });
  const artifacts = db.getWorkflowArtifacts(id).filter((a) => a.artifact_type === 'REVIEW');
  assert.equal(artifacts.length, 1);
  assert.equal(artifacts[0].agent, 'SENTINEL');
  assert.equal(artifacts[0].content, bigReview, 'full review stored in artifact');
  const event = db.getWorkflowEvents(id).find((e) => e.event_type === 'SENTINEL_REVIEWED');
  assert.ok(event.details.length <= db.MAX_DETAILS_LENGTH, 'event envelope within cap');
  const envelope = JSON.parse(event.details);
  assert.equal(envelope.artifact_type, 'REVIEW');
  assert.equal(envelope.artifact_id, artifacts[0].id);
  assert.equal(envelope.truncated, true);
  assert.equal(envelope.size, bigReview.length);
  assert.ok(envelope.preview.length > 0 && envelope.preview.length <= 500, 'bounded preview');
  const resolved = orch.getSentinelReview(id);
  assert.equal(resolved.content, bigReview, 'getSentinelReview returns the full text');
  assert.equal(resolved.artifactId, artifacts[0].id);
});

await check('runSentinel: review exactly at the 10k cap is inline; just above is an artifact', async () => {
  const atCap = 'x'.repeat(10_000);
  const { agent: a1 } = makeSentinelAgent(atCap);
  const id1 = await forgeToReviewing(a1);
  await orch.runSentinel(id1, { callAgent: a1 });
  assert.equal(orch.getSentinelReview(id1).artifactId, null, 'at cap -> inline, no artifact');
  const aboveCap = 'y'.repeat(10_001);
  const { agent: a2 } = makeSentinelAgent(aboveCap);
  const id2 = await forgeToReviewing(a2);
  await orch.runSentinel(id2, { callAgent: a2 });
  const r2 = orch.getSentinelReview(id2);
  assert.ok(r2.artifactId, 'above cap -> artifact');
  assert.equal(r2.content, aboveCap);
});

await check('runSentinel: SENTINEL failure -> FAILED + sanitised SENTINEL_FAILED; key redacted; never left in REVIEWING', async () => {
  const { agent } = makeSentinelAgent();
  const id = await forgeToReviewing(agent);
  const failingAgent = async (agentId) => {
    if (agentId === 'SENTINEL') {
      throw new Error('sentinel backend exploded key=sk-abcdefghijklmnopqrstuvwxyz123456 Bearer secrettoken');
    }
    return '# Review';
  };
  await assert.rejects(
    orch.runSentinel(id, { callAgent: failingAgent }),
    (err) => {
      assert.ok(err instanceof orch.WorkflowReviewError);
      assert.equal(err.status, 502);
      assert.ok(!String(err.message).includes('sk-abc'), 'key redacted in error message');
      return true;
    }
  );
  assert.equal(db.getWorkflow(id).status, 'FAILED', 'workflow marked FAILED');
  const failure = db.getWorkflowEvents(id).find((e) => e.event_type === 'SENTINEL_FAILED');
  assert.ok(failure, 'SENTINEL_FAILED event recorded');
  assert.equal(failure.agent, 'SENTINEL');
  const parsed = JSON.parse(failure.details);
  assert.equal(parsed.message.includes('sk-abc'), false, 'key redacted in audit event');
  assert.equal(parsed.message.includes('Sentinel stage task'), false, 'request prompt not in audit event');
  assert.ok(!JSON.stringify(failure).includes('stack'));
});

await check('runSentinel: empty / non-string SENTINEL output -> FAILED + SENTINEL_FAILED + WorkflowReviewError(502)', async () => {
  for (const bad of ['', '   ', null, { review: 'x' }]) {
    const { agent } = makeSentinelAgent(bad);
    const id = await forgeToReviewing(agent);
    await assert.rejects(
      orch.runSentinel(id, { callAgent: agent }),
      (err) => err instanceof orch.WorkflowReviewError && err.status === 502
    );
    assert.equal(db.getWorkflow(id).status, 'FAILED');
    assert.ok(db.getWorkflowEvents(id).some((e) => e.event_type === 'SENTINEL_FAILED'));
  }
});

await check('runSentinel: REVIEWING without an implementation -> 502 reject, SENTINEL never called, state left in REVIEWING', async () => {
  const { agent, calls } = makeSentinelAgent('# Review');
  const w = await orch.startWorkflow('No implementation review', { callAgent: agent });
  orch.approveDesign(w.id);
  db.updateWorkflowStatus(w.id, 'IMPLEMENTING');
  db.updateWorkflowStatus(w.id, 'REVIEWING'); // direct hops: no FORGE_OUTPUT event exists
  assert.equal(db.getWorkflow(w.id).status, 'REVIEWING');
  await assert.rejects(
    orch.runSentinel(w.id, { callAgent: agent }),
    (err) => err instanceof orch.WorkflowReviewError && err.status === 502
  );
  assert.equal(db.getWorkflow(w.id).status, 'REVIEWING', 'rejected without side effects');
  assert.ok(!calls.some((c) => c.id === 'SENTINEL'), 'SENTINEL never called');
  assert.ok(!db.getWorkflowEvents(w.id).some((e) => e.event_type === 'SENTINEL_FAILED'), 'no failure event on reject');
});

// ------------------------------- [11] SENTINEL timeout (WORKFLOW_SENTINEL_TIMEOUT_MS)
console.log('\n[11] SENTINEL timeout (WORKFLOW_SENTINEL_TIMEOUT_MS)');

function makeOptionsSpy() {
  const calls = [];
  const agent = async (id, prompt, opts) => {
    calls.push({ id, opts });
    if (id === 'ARCHITECT') return '# Design\n\n1. Add a queue worker\n2. Add limits';
    if (id === 'FORGE') return '# Implementation\n\nexport function rateLimit(ms) { return ms; }';
    if (id === 'SENTINEL') return '# Review\n\n1. no critical findings';
    throw new Error(`mock agent: unexpected id ${id}`);
  };
  return { agent, calls };
}

await check('default: SENTINEL gets 180000 ms; ARCHITECT/FORGE keep the 60000 ms gateway default', async () => {
  delete process.env.WORKFLOW_SENTINEL_TIMEOUT_MS;
  const { agent, calls } = makeOptionsSpy();
  const w = await orch.startWorkflow('Timeout default task', { callAgent: agent });
  orch.approveDesign(w.id);
  await orch.runForge(w.id, { callAgent: agent });
  await orch.runSentinel(w.id, { callAgent: agent });
  const byId = Object.fromEntries(calls.map((c) => [c.id, c.opts]));
  assert.equal(byId.SENTINEL.timeoutMs, 180000, 'SENTINEL receives the 180 s default');
  assert.equal(byId.ARCHITECT, undefined, 'ARCHITECT receives no override — 60 s gateway default applies');
  assert.equal(byId.FORGE, undefined, 'FORGE receives no override — 60 s gateway default applies');
  assert.equal(agents.DEFAULT_TIMEOUT_MS, 60000, 'gateway default timeout is still 60000 ms');
  assert.equal(agents.SENTINEL_TIMEOUT_DEFAULT_MS, 180000, 'SENTINEL default is 180000 ms');
});

await check('configured WORKFLOW_SENTINEL_TIMEOUT_MS reaches SENTINEL only', async () => {
  process.env.WORKFLOW_SENTINEL_TIMEOUT_MS = '240000';
  try {
    const { agent, calls } = makeOptionsSpy();
    const w = await orch.startWorkflow('Timeout configured task', { callAgent: agent });
    orch.approveDesign(w.id);
    await orch.runForge(w.id, { callAgent: agent });
    await orch.runSentinel(w.id, { callAgent: agent });
    const byId = Object.fromEntries(calls.map((c) => [c.id, c.opts]));
    assert.equal(byId.SENTINEL.timeoutMs, 240000, 'SENTINEL receives the configured budget');
    assert.equal(byId.ARCHITECT, undefined, 'ARCHITECT still receives no override');
    assert.equal(byId.FORGE, undefined, 'FORGE still receives no override');
  } finally {
    delete process.env.WORKFLOW_SENTINEL_TIMEOUT_MS;
  }
});

await check('invalid WORKFLOW_SENTINEL_TIMEOUT_MS falls back to 180000 ms', () => {
  const invalid = [undefined, null, '', '   ', 'abc', '12.5', '0', '-1000', 'Infinity', 'NaN', true, {}, 1.5];
  for (const bad of invalid) {
    assert.equal(
      agents.getSentinelTimeoutMs({ WORKFLOW_SENTINEL_TIMEOUT_MS: bad }),
      180000,
      `invalid value ${JSON.stringify(bad)} must fall back to the 180000 ms default`,
    );
  }
  assert.equal(agents.getSentinelTimeoutMs({}), 180000, 'missing env var -> default');
  assert.equal(agents.getSentinelTimeoutMs(undefined), 180000, 'no env at all -> default');
});

await check('timeout stays inside [1000, 300000] — capped at 300000 ms', () => {
  assert.equal(agents.getSentinelTimeoutMs({ WORKFLOW_SENTINEL_TIMEOUT_MS: '1000' }), 1000, 'min honoured');
  assert.equal(agents.getSentinelTimeoutMs({ WORKFLOW_SENTINEL_TIMEOUT_MS: 300000 }), 300000, 'max honoured');
  assert.equal(agents.getSentinelTimeoutMs({ WORKFLOW_SENTINEL_TIMEOUT_MS: '299999' }), 299999, 'just under max honoured');
  assert.equal(agents.getSentinelTimeoutMs({ WORKFLOW_SENTINEL_TIMEOUT_MS: '999' }), 180000, 'below min -> default');
  assert.equal(agents.getSentinelTimeoutMs({ WORKFLOW_SENTINEL_TIMEOUT_MS: '400000' }), 180000, 'above max -> default (effective timeout never exceeds the 300000 ms cap)');
  for (const v of ['1', '500', '999', '1000', '250000', '300000', '300001', '999999999', '-5', 'abc', 1.5, null]) {
    const t = agents.getSentinelTimeoutMs({ WORKFLOW_SENTINEL_TIMEOUT_MS: v });
    assert.ok(Number.isInteger(t) && t >= 1000 && t <= 300000, `${JSON.stringify(v)} -> ${t} ms (must stay inside [1000, 300000])`);
  }
});

await check('timed-out SENTINEL call marks the workflow FAILED (SENTINEL_FAILED) — exactly once, no re-run', async () => {
  const id = await forgeToReviewing(makeSentinelAgent().agent);
  let calls = 0;
  const failingAgent = async (agentId) => {
    if (agentId === 'SENTINEL') {
      calls += 1;
      throw new agents.AgentCallError('agent request timed out after 180000ms');
    }
    return '# Review';
  };
  await assert.rejects(
    orch.runSentinel(id, { callAgent: failingAgent }),
    (err) => err instanceof orch.WorkflowReviewError && /timed out/.test(err.message),
  );
  assert.equal(calls, 1, 'SENTINEL was called exactly once — no automatic retry');
  assert.equal(db.getWorkflow(id).status, 'FAILED');
  assert.ok(db.getWorkflowEvents(id).some((e) => e.event_type === 'SENTINEL_FAILED'));
});

await check('end-to-end: real gateway honours the SENTINEL budget (a hung LLM aborts at 1000 ms, not the 60 s default)', async () => {
  const id = await forgeToReviewing(makeSentinelAgent().agent);
  process.env.OPEN_WEBUI_URL = 'http://127.0.0.1:39999';
  process.env.WORKFLOW_SENTINEL_TIMEOUT_MS = '1000';
  const hangingFetch = (_url, init) => new Promise((_resolve, reject) => {
    // Simulate a server that never responds; only the AbortSignal settles it.
    if (init && init.signal) {
      init.signal.addEventListener('abort', () => reject(new Error('aborted (simulated hung LLM)')));
    }
  });
  globalThis.fetch = hangingFetch;
  let failure = null;
  let elapsed = -1;
  try {
    const started = Date.now();
    // Internal guard: if the SENTINEL budget were not applied (60 s default),
    // fail fast instead of hanging the suite.
    const outcome = await Promise.race([
      orch.runSentinel(id).then(
        (row) => ({ ok: true, row }),
        (err) => ({ ok: false, err }),
      ),
      new Promise((resolve) => setTimeout(
        () => resolve({ ok: false, err: new Error('test guard: SENTINEL timeout did not fire within 10000 ms') }),
        10000,
      )),
    ]);
    elapsed = Date.now() - started;
    failure = outcome.ok
      ? new Error('runSentinel resolved although the SENTINEL call should have timed out')
      : outcome.err;
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.OPEN_WEBUI_URL;
    delete process.env.WORKFLOW_SENTINEL_TIMEOUT_MS;
  }
  assert.ok(
    failure instanceof orch.WorkflowReviewError,
    `expected WorkflowReviewError, got: ${failure ? `${failure.constructor.name}: ${failure.message}` : 'nothing'}`,
  );
  assert.match(String(failure.message), /timed out/);
  assert.ok(elapsed < 10_000, `timeout fired within the SENTINEL budget (elapsed ${elapsed} ms) — not the 60 s gateway default`);
  assert.equal(db.getWorkflow(id).status, 'FAILED');
  assert.ok(db.getWorkflowEvents(id).some((e) => e.event_type === 'SENTINEL_FAILED'));
});

// -------------------------------------------------------------------- summary
console.log('\n' + '='.repeat(50));
console.log(`Phase 1C orchestrator tests: ${passed} passed, ${failed} failed`);
console.log('='.repeat(50));

db.close();
fs.rmSync(tmpDir, { recursive: true, force: true });
process.exit(failed === 0 ? 0 : 1);