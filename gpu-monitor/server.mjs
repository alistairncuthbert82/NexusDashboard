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