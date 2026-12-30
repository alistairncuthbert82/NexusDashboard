import { spawn } from 'node:child_process';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tmp = await mkdtemp(path.join(os.tmpdir(), 'pixel-e2e-'));
const dataDir = path.join(tmp, 'data');
const uploadsDir = path.join(dataDir, 'uploads');

const server = spawn(process.execPath, ['server/index.mjs'], {
  cwd: __dirname,
  env: { ...process.env, PIXEL_DATA_DIR: dataDir, PORT: '3217' },
  stdio: ['ignore', 'pipe', 'pipe']
});

let serverLog = '';
server.stdout?.on('data', (d) => (serverLog += d.toString()));
server.stderr?.on('data', (d) => (serverLog += d.toString()));
server.on('error', (e) => (serverLog += 'SPAWN ERROR: ' + e.message));

const BASE = 'http://localhost:3217';

async function waitReady() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/images/history`);
      if (r.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

// 1x1 transparent PNG
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push(['PASS', name]);
  } catch (e) {
    results.push(['FAIL', `${name} — ${e.message}`]);
  }
}

function finish(code) {
  try { server.kill('SIGKILL'); } catch { /* ignore */ }
  rm(tmp, { recursive: true, force: true })
    .catch(() => {})
    .finally(() => process.exit(code));
}

if (!(await waitReady())) {
  console.error('SERVER FAILED TO START:\n' + serverLog);
  process.exit(1);
}

let id = null;

await step('POST /api/images/upload returns { id, imageUrl }', async () => {
  const res = await fetch(`${BASE}/api/images/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: 'pixel-test.png', mimeType: 'image/png', dataBase64: PNG_B64 })
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  const data = await res.json();
  if (!data.id || !data.imageUrl) throw new Error('missing id/imageUrl in response');
  id = data.id;
});

await step('uploaded file lands in UPLOADS_DIR', async () => {
  const files = await readdir(uploadsDir);
  if (files.length !== 1) throw new Error(`expected 1 file, got ${files.length} (${files.join(',')})`);
});

await step('GET /api/images/:id serves the PNG bytes', async () => {
  const res = await fetch(`${BASE}/api/images/${id}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (!isPng) throw new Error('response is not PNG (bad magic bytes)');
});

await step('uploaded image appears in /api/images/history with source=local', async () => {
  const hist = await (await fetch(`${BASE}/api/images/history`)).json();
  const row = hist.images?.find((i) => i.id === id);
  if (!row) throw new Error('image not found in history');
  if (row.source && row.source !== 'local') throw new Error(`unexpected source: ${row.source}`);
});

await step('DELETE /api/images/:id removes row and file', async () => {
  const res = await fetch(`${BASE}/api/images/${id}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const hist = await (await fetch(`${BASE}/api/images/history`)).json();
  if (hist.images?.some((i) => i.id === id)) throw new Error('image still present in history');
});

await step('no leftover file in UPLOADS_DIR after delete', async () => {
  const files = await readdir(uploadsDir);
  if (files.length !== 0) throw new Error(`leftover files: ${files.join(',')}`);
});

await step('payload over 10 MB is rejected with a 413 app-level error', async () => {
  const big = Buffer.alloc(10 * 1024 * 1024 + 1, 1); // 10 MB + 1 byte
  const res = await fetch(`${BASE}/api/images/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: 'big.png', mimeType: 'image/png', dataBase64: big.toString('base64') })
  });
  if (res.status !== 413) throw new Error(`expected 413, got ${res.status}`);
  const text = await res.text();
  if (!/exceeds maximum size/i.test(text)) {
    throw new Error(`expected app-level size error, got: ${text.slice(0, 200)}`);
  }
});

for (const [status, name] of results) console.log(`  ${status}  ${name}`);
const allPass = results.every(([s]) => s === 'PASS');
console.log(allPass ? '\nALL E2E TESTS PASSED' : '\nONE OR MORE E2E TESTS FAILED');
finish(allPass ? 0 : 1);
