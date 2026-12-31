import http from 'node:http';
import os from 'node:os';
import { statfs } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const PORT = 8765;

// ── Real system telemetry ─────────────────────────────────────────────
// CPU busy % is sampled as a difference of os.cpus() idle times between
// consecutive requests. A small ring buffer of deltas keeps the number
// stable across consecutive polls without growing unbounded.
const CPU_HISTORY = 12; // ~6s of samples retained

function readCpuTimes() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle;
  }
  return { idle, total };
}

let lastCpu = null;
const cpuDeltas = [];

function sampleCpu() {
  const now = readCpuTimes();
  if (lastCpu) {
    const idleDelta = now.idle - lastCpu.idle;
    const totalDelta = now.total - lastCpu.total;
    if (totalDelta > 0) {
      const busy = Math.max(0, Math.min(100, Math.round(((totalDelta - idleDelta) / totalDelta) * 100)));
      cpuDeltas.push(busy);
      if (cpuDeltas.length > CPU_HISTORY) cpuDeltas.shift();
    }
  }
  lastCpu = now;
  return cpuDeltas.length > 0 ? cpuDeltas[cpuDeltas.length - 1] : null;
}

// Warm up the sampler once at startup (fire-and-forget, don't hold the process open).
const cpuWarmup = setTimeout(() => sampleCpu(), 0);
if (typeof cpuWarmup.unref === 'function') cpuWarmup.unref();

function readDisk() {
  // Best-effort filesystem usage for the process's own working directory.
  const target = process.env.DISK_PATH || process.cwd();
  return statfs(target)
    .then((stats) => {
      if (!stats.blocks || !(stats.blocks > 0)) return null;
      const used = stats.blocks - stats.bavail;
      if (!(used >= 0)) return null;
      return {
        usedGB: Math.round((used * stats.bsize) / 1e9 * 10) / 10,
        totalGB: Math.round((stats.blocks * stats.bsize) / 1e9 * 10) / 10,
        pct: Math.round((used / stats.blocks) * 100)
      };
    })
    .catch(() => null);
}

async function buildSystemSample() {
  const cpu = sampleCpu();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const cpus = os.cpus();
  const disk = await readDisk();

  return {
    cpu: {
      usage: cpu ?? 0,
      onlineCores: cpus.length,
      model: cpus[0]?.model ? cpus[0].model.trim() : undefined
    },
    memory: {
      usedGB: Math.round(((totalMem - freeMem) / 1e9) * 10) / 10,
      totalGB: Math.round((totalMem / 1e9) * 10) / 10,
      pct: totalMem > 0 ? Math.round(((totalMem - freeMem) / totalMem) * 100) : 0
    },
    disk: disk ?? null,
    uptimeSec: Math.round(os.uptime()),
    platform: `${os.platform()} ${os.release()}`,
    nodeVersion: process.version
  };
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'GET' || (req.url !== '/gpu' && req.url !== '/system')) {
    res.writeHead(404);
    return res.end(JSON.stringify({ error: 'Not found' }));
  }

  if (req.url === '/system') {
    try {
      const sample = await buildSystemSample();
      res.writeHead(200);
      res.end(JSON.stringify(sample));
    } catch (error) {
      console.error('System telemetry error:', error.message);
      res.writeHead(503);
      res.end(JSON.stringify({ error: 'System telemetry unavailable' }));
    }
    return;
  }

  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      [
        '--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu',
        '--format=csv,noheader,nounits'
      ],
      {
        timeout: 5000,
        windowsHide: true
      }
    );

    const values = stdout.trim().split(/\r?\n/)[0]
      .split(',')
      .map(v => v.trim());

    if (values.length !== 5) {
      throw new Error('Invalid GPU response');
    }

    const [name, utilisation, memoryUsed, memoryTotal, temperature] = values;

    // Contract with src/components/GpuMonitor.tsx (reads data.result[0] with
    // nvidia-smi style keys): { result: [ { name, 'utilization.gpu', 'memory.used', 'memory.total', 'temperature.gpu' } ] }
    const sample = {
      name,
      'utilization.gpu': Number(utilisation),
      'memory.used': Number(memoryUsed),
      'memory.total': Number(memoryTotal),
      'temperature.gpu': Number(temperature)
    };

    if (
      !name ||
      Object.entries(sample)
        .filter(([key]) => key !== 'name')
        .some(([, value]) => !Number.isFinite(value)) ||
      sample['memory.total'] <= 0
    ) {
      throw new Error('Invalid GPU metrics');
    }

    res.writeHead(200);
    res.end(JSON.stringify({ result: [sample] }));

  } catch (error) {
    console.error('GPU monitoring error:', error.message);

    res.writeHead(503);
    res.end(JSON.stringify({
      error: 'GPU monitoring unavailable'
    }));
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`GPU Monitor running at http://127.0.0.1:${PORT}`);
});