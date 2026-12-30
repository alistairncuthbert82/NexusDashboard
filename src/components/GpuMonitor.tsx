import { useEffect, useRef, useState } from 'react';
import { Cpu, WifiOff } from 'lucide-react';

interface GpuSample {
  utilization: number;
  vramUsed: number;
  vramTotal: number;
  temperature: number;
}

type GpuState = 'loading' | 'online' | 'offline';

const HISTORY_LEN = 60;
const POLL_MS = 5000;

function Sparkline({ values, max, color }: { values: number[]; max: number; color: string }) {
  const W = 200;
  const H = 40;
  if (values.length < 2) {
    return (
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-10" preserveAspectRatio="none">
        <line x1="0" y1={H / 2} x2={W} y2={H / 2} stroke="#2d2d44" strokeWidth="1" strokeDasharray="4 4" />
      </svg>
    );
  }
  const step = W / (values.length - 1);
  const norm = (v: number) => H - 2 - (Math.min(v, max) / max) * (H - 6);
  const line = values.map((v, i) => `${i === 0 ? 'M' : 'L'}${(i * step).toFixed(1)},${norm(v).toFixed(1)}`).join(' ');
  const area = `${line} L${W},${H} L0,${H} Z`;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-10 gpu-sparkline" preserveAspectRatio="none" style={{ color }}>
      <defs>
        <linearGradient id={`gpu-fill-${color.replace(/[^a-z0-9]/gi, '')}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.35" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#gpu-fill-${color.replace(/[^a-z0-9]/gi, '')})`} />
      <path className="gpu-line" d={line} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function StatCard({ label, value, unit, history, max, color }: {
  label: string;
  value: string;
  unit?: string;
  history: number[];
  max: number;
  color: string;
}) {
  return (
    <div className="p-3 rounded-lg cyber-card gpu-stat-card">
      <div className="flex items-baseline justify-between mb-1">
        <span className="gpu-stat-card__label">{label}</span>
        <span className="gpu-stat-card__value">
          {value}
          {unit ? <span> {unit}</span> : null}
        </span>
      </div>
      <Sparkline values={history} max={max} color={color} />
    </div>
  );
}

/**
 * GpuMonitor — polls the local GPU monitor service (proxied at /gpu by Vite,
 * served by gpu-monitor/server.mjs on :8765) every 5s and renders rolling
 * neon sparklines for utilization, VRAM and temperature. Degrades to a
 * styled offline card when the service is unreachable.
 */
export default function GpuMonitor() {
  const [state, setState] = useState<GpuState>('loading');
  const [sample, setSample] = useState<GpuSample | null>(null);
  const history = useRef<GpuSample[]>([]);
  const [tick, setTick] = useState(0); // forces re-render after history mutation

  useEffect(() => {
    let cancelled = false;

    async function poll() {
      try {
        const res = await fetch('/gpu');
        const data = await res.json();
        if (cancelled) return;
        const gpu = data?.result?.[0];
        if (!res.ok || !gpu) throw new Error('no gpu');
        const next: GpuSample = {
          utilization: gpu['utilization.gpu'] ?? 0,
          vramUsed: gpu['memory.used'] ?? 0,
          vramTotal: gpu['memory.total'] ?? 1,
          temperature: gpu['temperature.gpu'] ?? 0,
        };
        const h = history.current;
        h.push(next);
        if (h.length > HISTORY_LEN) h.shift();
        setSample(next);
        setState('online');
        setTick((t) => t + 1);
      } catch {
        if (!cancelled) setState((s) => (s === 'loading' ? 'offline' : s));
      }
    }

    poll();
    const id = window.setInterval(poll, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  const h = history.current;
  const last = h[h.length - 1];
  const vramPct = last && last.vramTotal > 0 ? Math.round((last.vramUsed / last.vramTotal) * 100) : 0;

  if (state === 'offline' || (state === 'loading' && tick === 0 && !sample)) {
    return (
      <div className="p-4 rounded-lg gpu-offline flex items-start gap-3">
        <WifiOff className="w-5 h-5 mt-0.5 shrink-0" />
        <div className="text-xs leading-relaxed">
          <div className="font-bold tracking-widest mb-1">GPU MONITOR OFFLINE</div>
          <p className="text-amber-300/70">
            Run <code className="px-1 py-0.5 bg-black/40 rounded text-[10px]">node gpu-monitor/server.mjs</code> to
            enable live GPU telemetry. Retrying every {POLL_MS / 1000}s…
          </p>
        </div>
      </div>
    );
  }

  if (!last) {
    return (
      <div className="p-4 rounded-lg cyber-card flex items-center gap-3 text-xs text-slate-400">
        <Cpu className="w-5 h-5 text-[#00f2fe] animate-pulse" />
        Awaiting first GPU sample…
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between px-1">
        <span className="flex items-center gap-2 text-[11px] tracking-widest text-slate-400 uppercase">
          <Cpu className="w-4 h-4 text-[#00f2fe]" />
          NVIDIA GPU telemetry
        </span>
        <span className="text-[10px] text-slate-500 font-mono">poll {POLL_MS / 1000}s</span>
      </div>

      <StatCard
        label="Utilization"
        value={`${last.utilization}`}
        unit="%"
        history={h.map((s) => s.utilization)}
        max={100}
        color="#00f2fe"
      />
      <StatCard
        label="VRAM"
        value={`${(last.vramUsed / 1024).toFixed(1)} / ${(last.vramTotal / 1024).toFixed(0)}`}
        unit={`GB · ${vramPct}%`}
        history={h.map((s) => (s.vramTotal > 0 ? (s.vramUsed / s.vramTotal) * 100 : 0))}
        max={100}
        color="#a855f7"
      />
      <StatCard
        label="Temperature"
        value={`${last.temperature}`}
        unit="°C"
        history={h.map((s) => s.temperature)}
        max={100}
        color="#ff2a5a"
      />
    </div>
  );
}
