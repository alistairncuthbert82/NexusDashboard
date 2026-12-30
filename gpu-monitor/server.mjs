import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const PORT = 8765;

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'GET' || req.url !== '/gpu') {
    res.writeHead(404);
    return res.end(JSON.stringify({ error: 'Not found' }));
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

    const metrics = {
      name,
      utilisation: Number(utilisation),
      memoryUsed: Number(memoryUsed),
      memoryTotal: Number(memoryTotal),
      temperature: Number(temperature)
    };

    if (
      !name ||
      Object.entries(metrics)
        .filter(([key]) => key !== 'name')
        .some(([, value]) => !Number.isFinite(value)) ||
      metrics.memoryTotal <= 0
    ) {
      throw new Error('Invalid GPU metrics');
    }

    res.writeHead(200);
    res.end(JSON.stringify(metrics));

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