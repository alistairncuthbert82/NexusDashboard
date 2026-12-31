// server/workflows/database.test.mjs
//
// Phase 1A verification for server/workflows/database.mjs.
// Standalone script (no test framework, no external deps).
//
// Run:
//   node server/workflows/database.test.mjs
//
// Uses a throwaway WORKFLOW_DATA_DIR in the OS temp folder so the real
// /app/data/workflows.db (Docker volume) is never touched. Exits 0 on
// success, 1 if any check fails.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-workflows-test-'));
process.env.WORKFLOW_DATA_DIR = tmpDir;

// Import AFTER setting the env override so the module opens the temp DB.
const wf = await import('./database.mjs');

let passed = 0;
let failed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    failures.push({ name, err });
    console.log(`  FAIL  ${name}`);
    console.log(`        ${err.message}`);
  }
}

function throws(fn, errType, messagePart) {
  let threw = false;
  try {
    fn();
  } catch (err) {
    threw = true;
    if (errType) assert.ok(err instanceof errType, `expected ${errType.name}, got ${err.constructor.name}`);
    if (messagePart) assert.ok(String(err.message).includes(messagePart),
      `expected message to include ${JSON.stringify(messagePart)}, got ${JSON.stringify(err.message)}`);
  }
  assert.ok(threw, 'expected function to throw');
}

// ── Schema ───────────────────────────────────────────────────────────────────
console.log('\n[1] Schema');

check('workflows.db created in WORKFLOW_DATA_DIR', () => {
  const dbFile = path.join(tmpDir, 'workflows.db');
  assert.ok(fs.existsSync(dbFile), `missing ${dbFile}`);
  assert.equal(wf.DB_PATH, dbFile);
});

check('all tables and indexes exist (independent connection)', () => {
  const probe = new DatabaseSync(path.join(tmpDir, 'workflows.db'));
  try {
    const objects = probe.prepare(
      "SELECT name, type FROM sqlite_master WHERE name IN ('workflows','workflow_events','workflow_artifacts','idx_workflows_created_at','idx_workflow_events_workflow_id','idx_workflow_artifacts_workflow_id')"
    ).all().map((r) => `${r.type}:${r.name}`).sort();
    assert.deepEqual(objects, [
      'index:idx_workflow_artifacts_workflow_id',
      'index:idx_workflow_events_workflow_id',
      'index:idx_workflows_created_at',
      'table:workflow_artifacts',
      'table:workflow_events',
      'table:workflows',
    ]);
    const cols = probe.prepare('PRAGMA table_info(workflow_events)').all().map((c) => c.name);
    assert.deepEqual(cols, ['id', 'workflow_id', 'event_type', 'agent', 'details', 'created_at']);
    const wfCols = probe.prepare('PRAGMA table_info(workflows)').all().map((c) => c.name);
    assert.deepEqual(wfCols, ['id', 'request', 'status', 'created_at', 'updated_at']);
    const artCols = probe.prepare('PRAGMA table_info(workflow_artifacts)').all().map((c) => c.name);
    assert.deepEqual(artCols, ['id', 'workflow_id', 'agent', 'artifact_type', 'content', 'created_at']);
    // FK is declared on workflow_events.workflow_id
    const fks = probe.prepare('PRAGMA foreign_key_list(workflow_events)').all();
    assert.equal(fks.length, 1);
    assert.equal(fks[0].table, 'workflows');
    assert.equal(fks[0].to, 'id');
    // Same RESTRICT-FK convention on workflow_artifacts
    const artFks = probe.prepare('PRAGMA foreign_key_list(workflow_artifacts)').all();
    assert.equal(artFks.length, 1);
    assert.equal(artFks[0].table, 'workflows');
    assert.equal(artFks[0].to, 'id');
  } finally {
    probe.close();
  }
});

check('SQLite enforces the foreign key (raw insert, rolled back)', () => {
  const probe = new DatabaseSync(path.join(tmpDir, 'workflows.db'));
  try {
    probe.exec('PRAGMA foreign_keys = ON;');
    let fkError = null;
    try {
      probe.prepare(
        "INSERT INTO workflow_events (workflow_id, event_type, created_at) VALUES ('no-such-workflow', 'X', 1)"
      ).run();
    } catch (err) {
      fkError = err;
    }
    assert.ok(fkError, 'expected a foreign key violation');
    assert.match(String(fkError.message), /foreign key/i);
  } finally {
    try { probe.exec('ROLLBACK'); } catch { /* no active transaction */ }
    probe.close();
  }
});

// ── Workflow CRUD ────────────────────────────────────────────────────────────
console.log('\n[2] Workflow creation & retrieval');

let wf1 = null;
let wf2 = null;

check('createWorkflow returns a CREATED row with id/timestamps', () => {
  const before = Date.now();
  wf1 = wf.createWorkflow('Add rate limiting to the public API');
  assert.ok(wf1.id && typeof wf1.id === 'string');
  assert.match(wf1.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(wf1.request, 'Add rate limiting to the public API');
  assert.equal(wf1.status, 'CREATED');
  assert.equal(typeof wf1.created_at, 'number');
  assert.equal(typeof wf1.updated_at, 'number');
  assert.ok(wf1.created_at >= before && wf1.created_at <= Date.now());
  assert.equal(wf1.updated_at, wf1.created_at);
});

check('getWorkflow returns the stored row; unknown id returns null', () => {
  const row = wf.getWorkflow(wf1.id);
  assert.deepEqual(row, wf1);
  assert.equal(wf.getWorkflow('00000000-0000-0000-0000-000000000000'), null);
});

check('createWorkflow trims surrounding whitespace', () => {
  const w = wf.createWorkflow('   build a widget   ');
  assert.equal(w.request, 'build a widget');
});

check('listWorkflows returns rows newest-first, includes both workflows', () => {
  const before = Date.now();
  wf2 = wf.createWorkflow('Second request for ordering checks');
  assert.ok(wf2.created_at >= before);
  const list = wf.listWorkflows();
  assert.ok(Array.isArray(list) && list.length >= 2);
  assert.equal(list[0].id, wf2.id, 'newest workflow should be first');
  assert.ok(list.some((w) => w.id === wf1.id));
  for (let i = 1; i < list.length; i += 1) {
    assert.ok(list[i - 1].created_at >= list[i].created_at, 'created_at must be descending');
  }
});

// ── Event logging ────────────────────────────────────────────────────────────
console.log('\n[3] Event logging');

let ev1 = null;
let ev2 = null;

check('addWorkflowEvent stores and returns the event row', () => {
  ev1 = wf.addWorkflowEvent(wf1.id, 'DESIGN_STARTED', 'architect', JSON.stringify({ phase: 1 }));
  assert.ok(Number.isInteger(ev1.id) && ev1.id > 0);
  assert.equal(ev1.workflow_id, wf1.id);
  assert.equal(ev1.event_type, 'DESIGN_STARTED');
  assert.equal(ev1.agent, 'architect');
  assert.equal(ev1.details, '{"phase":1}');
  assert.equal(typeof ev1.created_at, 'number');
});

check('agent and details accept null', () => {
  const ev = wf.addWorkflowEvent(wf1.id, 'NOTE', null, null);
  assert.equal(ev.agent, null);
  assert.equal(ev.details, null);
});

check('getWorkflowEvents returns all events oldest-first', () => {
  ev2 = wf.addWorkflowEvent(wf1.id, 'DESIGN_PROPOSED', 'architect', 'plan v1');
  const events = wf.getWorkflowEvents(wf1.id);
  assert.ok(events.length >= 3, `expected >= 3 events, got ${events.length}`);
  // First event is the WORKFLOW_CREATED event logged at creation time.
  assert.equal(events[0].event_type, 'WORKFLOW_CREATED');
  assert.ok(events.map((e) => e.id).includes(ev1.id));
  assert.ok(events.map((e) => e.id).includes(ev2.id));
  for (let i = 1; i < events.length; i += 1) {
    assert.ok(events[i].id >= events[i - 1].id, 'event ids must be ascending');
  }
});

check('addWorkflowEvent rejects unknown workflow / bad fields', () => {
  throws(() => wf.addWorkflowEvent('no-such-workflow', 'X'), Error, 'not found');
  throws(() => wf.addWorkflowEvent(wf1.id, ''), TypeError, 'event_type');
  throws(() => wf.addWorkflowEvent(wf1.id, 'X', 42), TypeError, 'agent');
  throws(() => wf.addWorkflowEvent(wf1.id, 'X', null, { not: 'a string' }), TypeError, 'details');
});

// ── Status lifecycle ─────────────────────────────────────────────────────────
console.log('\n[4] Status validation & lifecycle');

check('updateWorkflowStatus applies a valid status and bumps updated_at', () => {
  const updated = wf.updateWorkflowStatus(wf1.id, 'DESIGNING');
  assert.equal(updated.status, 'DESIGNING');
  assert.ok(updated.updated_at >= wf1.created_at);
});

check('every allowed status is accepted', () => {
  for (const status of wf.WORKFLOW_STATUSES) {
    const row = wf.updateWorkflowStatus(wf1.id, status);
    assert.equal(row.status, status);
  }
});

check('updateWorkflowStatus logs a STATUS_CHANGED audit event', () => {
  const events = wf.getWorkflowEvents(wf1.id).filter((e) => e.event_type === 'STATUS_CHANGED');
  assert.ok(events.length >= wf.WORKFLOW_STATUSES.length, 'each change should be audited');
  const last = JSON.parse(events[events.length - 1].details);
  assert.ok('from' in last && 'to' in last);
});

check('invalid statuses are rejected (enum, case, type, missing id)', () => {
  throws(() => wf.updateWorkflowStatus(wf1.id, 'NOT_A_STATUS'), RangeError, 'status must be one of');
  throws(() => wf.updateWorkflowStatus(wf1.id, 'designing'), RangeError);
  throws(() => wf.updateWorkflowStatus(wf1.id, 'designing '), RangeError);
  throws(() => wf.updateWorkflowStatus(wf1.id, 42), RangeError);
  throws(() => wf.updateWorkflowStatus(wf1.id, null), RangeError);
  throws(() => wf.updateWorkflowStatus('missing-id', 'DESIGNING'), Error, 'not found');
});

check('status set is exactly the 11 required values', () => {
  assert.deepEqual([...wf.WORKFLOW_STATUSES].sort(), [
    'AWAITING_DESIGN_APPROVAL',
    'AWAITING_FINAL_APPROVAL',
    'CANCELLED',
    'COMPLETED',
    'CREATED',
    'DESIGNING',
    'DESIGN_APPROVED',
    'FAILED',
    'IMPLEMENTING',
    'REJECTED',
    'REVIEWING',
  ]);
  assert.throws(() => { wf.WORKFLOW_STATUSES.push('X'); }, TypeError, 'exported set must be frozen');
});

// ── Input validation & safety ────────────────────────────────────────────────
console.log('\n[5] Input validation & safety');

check('createWorkflow rejects empty / non-string requests', () => {
  throws(() => wf.createWorkflow(''), TypeError, 'request');
  throws(() => wf.createWorkflow('   '), TypeError, 'request');
  throws(() => wf.createWorkflow(null), TypeError, 'request');
  throws(() => wf.createWorkflow(42), TypeError, 'request');
  throws(() => wf.createWorkflow({ req: 'x' }), TypeError, 'request');
  throws(() => wf.createWorkflow('a'.repeat(50_001)), RangeError, 'request');
});

check('ids are validated (empty / wrong type / too long)', () => {
  throws(() => wf.getWorkflow(''), TypeError, 'id');
  throws(() => wf.getWorkflow(null), TypeError, 'id');
  throws(() => wf.getWorkflow('x'.repeat(129)), RangeError, 'id');
  throws(() => wf.getWorkflow(42), TypeError, 'id');
});

check('SQL injection attempts are stored literally, tables survive', () => {
  const evil = wf.createWorkflow("'); DROP TABLE workflows; --");
  assert.equal(wf.getWorkflow(evil.id).request, "'); DROP TABLE workflows; --");
  const probe = new DatabaseSync(path.join(tmpDir, 'workflows.db'));
  try {
    const stillThere = probe.prepare(
      "SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('workflows','workflow_events')"
    ).get();
    assert.equal(stillThere.n, 2);
  } finally {
    probe.close();
  }
});

check('data persists to disk and is readable by a fresh connection', () => {
  const probe = new DatabaseSync(path.join(tmpDir, 'workflows.db'));
  try {
    const row = probe.prepare('SELECT status FROM workflows WHERE id = ?').get(wf1.id);
    assert.ok(row, 'workflow row must be on disk');
    const count = probe.prepare('SELECT count(*) AS n FROM workflow_events WHERE workflow_id = ?').get(wf1.id);
    assert.ok(count.n >= 10, `expected audit trail of >= 10 events, got ${count.n}`);
  } finally {
    probe.close();
  }
});

// ── Artifacts (full agent outputs beyond the audit event cap) ───────────────
console.log('\n[6] Artifacts');

let art1 = null;

check('saveArtifact stores and returns the full row', () => {
  const content = 'x'.repeat(15_000); // larger than MAX_DETAILS_LENGTH — exactly what artifacts are for
  art1 = wf.saveArtifact(wf1.id, 'FORGE', 'IMPLEMENTATION', content);
  assert.match(art1.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(art1.workflow_id, wf1.id);
  assert.equal(art1.agent, 'FORGE');
  assert.equal(art1.artifact_type, 'IMPLEMENTATION');
  assert.equal(art1.content, content);
  assert.equal(art1.content.length, 15_000);
  assert.equal(typeof art1.created_at, 'number');
});

check('content beyond MAX_DETAILS_LENGTH is allowed (artifacts exist for this)', () => {
  assert.ok(art1.content.length > wf.MAX_DETAILS_LENGTH, `15_000 > ${wf.MAX_DETAILS_LENGTH}`);
  assert.ok(wf.MAX_DETAILS_LENGTH < wf.MAX_ARTIFACT_CONTENT_LENGTH, 'caps must be ordered');
});

check('getArtifact returns the stored row; unknown id -> null', () => {
  assert.deepEqual(wf.getArtifact(art1.id), art1);
  assert.equal(wf.getArtifact('00000000-0000-0000-0000-000000000000'), null);
});

check('getWorkflowArtifacts lists oldest-first; empty for a workflow with none', () => {
  const second = wf.saveArtifact(wf1.id, 'ARCHITECT', 'DESIGN', 'a design document');
  const list = wf.getWorkflowArtifacts(wf1.id);
  assert.equal(list.length, 2);
  assert.equal(list[0].id, art1.id, 'oldest artifact first');
  assert.equal(list[1].id, second.id);
  assert.ok(list[1].created_at >= list[0].created_at);
  assert.deepEqual(wf.getWorkflowArtifacts(wf2.id), [], 'wf2 never stored an artifact');
});

check('validation: unknown workflow, empty content, oversized content, bad fields', () => {
  throws(() => wf.saveArtifact('no-such-workflow', 'FORGE', 'IMPLEMENTATION', 'x'), Error, 'not found');
  throws(() => wf.saveArtifact(wf1.id, 'FORGE', 'IMPLEMENTATION', ''), TypeError, 'content');
  throws(() => wf.saveArtifact(wf1.id, 'FORGE', 'IMPLEMENTATION', null), TypeError, 'content');
  throws(() => wf.saveArtifact(wf1.id, 'FORGE', 'IMPLEMENTATION', 42), TypeError, 'content');
  throws(() => wf.saveArtifact(wf1.id, '', 'IMPLEMENTATION', 'x'), TypeError, 'agent');
  throws(() => wf.saveArtifact(wf1.id, 'FORGE', '', 'x'), TypeError, 'artifact_type');
  throws(
    () => wf.saveArtifact(wf1.id, 'FORGE', 'IMPLEMENTATION', 'a'.repeat(wf.MAX_ARTIFACT_CONTENT_LENGTH + 1)),
    RangeError,
    'artifact content'
  );
});

check('artifacts persist to disk and are readable by a fresh connection', () => {
  const probe = new DatabaseSync(path.join(tmpDir, 'workflows.db'));
  try {
    const row = probe.prepare('SELECT content FROM workflow_artifacts WHERE id = ?').get(art1.id);
    assert.ok(row, 'artifact row must be on disk');
    assert.equal(row.content.length, 15_000);
  } finally {
    probe.close();
  }
});

// ── Summary ──────────────────────────────────────────────────────────────────
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log('\nFailed checks:');
  for (const { name, err } of failures) {
    console.log(`  - ${name}: ${err.message}`);
  }
}

// Cleanup: close the module connection, remove the temp DB directory.
wf.close();
try {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`\nTemp DB removed: ${tmpDir}`);
} catch (err) {
  console.log(`\n(kept temp dir ${tmpDir}: ${err.message})`);
}
process.exit(failed > 0 ? 1 : 0);