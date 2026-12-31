import { useState, useEffect } from 'react';
import {
  Database,
  Zap,
  Info as InfoIcon,
  X as XIcon,
  Trash2 as Trash2Icon,
  CircleCheck as CircleCheckIcon,
  CircleX as CircleXIcon,
  Settings as SettingsIcon,
  Cpu,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';

interface Service {
  id: string;
  name: string;
  status: 'online' | 'offline';
  responseTime: number;
}

/** Shape of GET /system (served by gpu-monitor/server.mjs). */
interface SystemSample {
  cpu?: { usage?: number; onlineCores?: number; model?: string };
  memory?: { usedGB?: number; totalGB?: number; pct?: number };
  disk?: { usedGB?: number; totalGB?: number; pct?: number } | null;
  uptimeSec?: number;
  platform?: string;
}

/** Compact GPU reading from GET /gpu (reads data.result[0]). */
interface GpuLite {
  name?: string | null;
  utilization: number;
  vramUsed: number;
  vramTotal: number;
  temperature: number;
}

interface RightSidebarProps {
  autoScroll: boolean;
  onAutoScrollChange: (value: boolean) => void;
  onClearConversations: () => void;
  speakReplies: boolean;
  onSpeakRepliesChange: (value: boolean) => void;
  crtEnabled: boolean;
  onCrtChange: (value: boolean) => void;
}

const COLLAPSE_KEY = 'nexus-right-collapsed';
const SYSTEM_POLL_MS = 5000;

const RightSidebar = ({ autoScroll, onAutoScrollChange, onClearConversations, speakReplies, onSpeakRepliesChange, crtEnabled, onCrtChange }: RightSidebarProps) => {
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('system');
  const [services, setServices] = useState<Service[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Real telemetry from the gpu-monitor service (GET /system). `null` until
  // the first sample arrives; `live` is false when the service is down.
  const [metrics, setMetrics] = useState<{ cpu: number; memory: number; storage: number } | null>(null);
  const [sysMeta, setSysMeta] = useState<{ cores?: number; memTotalGB?: number; diskTotalGB?: number; platform?: string } | null>(null);
  const [live, setLive] = useState(false);
  // GPU stats surfaced in the System Status card (GET /gpu). `gpu` is `null`
  // until the first sample arrives; `gpuLive` is false when the service is down.
  const [gpu, setGpu] = useState<GpuLite | null>(null);
  const [gpuLive, setGpuLive] = useState(false);
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(COLLAPSE_KEY) === 'true';
    } catch {
      return false;
    }
  });

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(COLLAPSE_KEY, String(next));
      } catch {
        // localStorage unavailable — collapse still works for the session.
      }
      return next;
    });
  };

  useEffect(() => {
    // Function to fetch service health data
    const fetchServiceHealth = async () => {
      try {
        const response = await fetch('/api/system/services');
        if (!response.ok) {
          throw new Error(`HTTP error! status: ${response.status}`);
        }
      const data = await response.json();

      if (!response.ok) {
        throw new Error(`Service monitoring failed: ${response.status}`);
      }

      if (!Array.isArray(data.services)) {
        throw new Error('Invalid service monitoring response');
      }

      setServices(data.services);
        setLoading(false);
        setError(null);
      } catch (err) {
        console.error('Failed to fetch service health:', err);
        setLoading(false);
        setError('Failed to load service health');
      }
    };

    // Fetch immediately
    fetchServiceHealth();
    
    // Set up polling every 10 seconds
    const interval = setInterval(fetchServiceHealth, 10000);

    // Cleanup interval on unmount
    return () => {
      clearInterval(interval);
    };
  }, []);

  // Close the settings modal when Escape is pressed
  useEffect(() => {
    if (!isSettingsOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsSettingsOpen(false);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isSettingsOpen]);

  // Poll real system telemetry (CPU / RAM / disk) every 5s.
  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch('/system');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data: SystemSample = await res.json();
        if (cancelled) return;
        setMetrics({
          cpu: Math.round(data.cpu?.usage ?? 0),
          memory: Math.round(data.memory?.pct ?? 0),
          storage: Math.round(data.disk?.pct ?? 0)
        });
        setSysMeta({
          cores: data.cpu?.onlineCores,
          memTotalGB: data.memory?.totalGB,
          diskTotalGB: data.disk?.totalGB,
          platform: data.platform
        });
        setLive(true);
      } catch {
        if (!cancelled) setLive(false);
      }
    };
    poll();
    const id = window.setInterval(poll, SYSTEM_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  // Poll GPU telemetry (utilization / VRAM / temperature) every 5s. Kept
  // separate from the /system poll so a GPU hiccup never drops CPU/RAM/disk.
  useEffect(() => {
    let cancelled = false;
    const pollGpu = async () => {
      try {
        const res = await fetch('/gpu');
        const data = await res.json();
        if (cancelled) return;
        const g = data?.result?.[0];
        if (!res.ok || !g) throw new Error('no gpu');
        setGpu({
          name: g.name ?? null,
          utilization: g['utilization.gpu'] ?? 0,
          vramUsed: g['memory.used'] ?? 0,
          vramTotal: g['memory.total'] ?? 1,
          temperature: g['temperature.gpu'] ?? 0,
        });
        setGpuLive(true);
      } catch {
        if (!cancelled) setGpuLive(false);
      }
    };
    pollGpu();
    const id = window.setInterval(pollGpu, SYSTEM_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  const handleSettingsClick = () => {
    setIsSettingsOpen(true);
  };

  const handleClearConversations = () => {
    const confirmed = window.confirm(
      'Clear all conversation histories for every agent? This cannot be undone.'
    );
    if (confirmed) onClearConversations();
  };

  const loadColor = (value: number) =>
    value >= 85 ? 'text-red-400' : value >= 60 ? 'text-yellow-400' : 'text-green-400';

  // Collapsed rail: a thin strip with an expand chevron.
  if (collapsed) {
    return (
      <div className="w-10 bg-gray-900/50 backdrop-blur-sm border-l border-cyan-500/30 p-2 flex flex-col items-center">
        <button
          type="button"
          onClick={toggleCollapsed}
          title="Expand sidebar"
          aria-label="Expand sidebar"
          className="p-2 rounded-lg hover:bg-gray-800/50 transition-colors text-gray-400 hover:text-cyan-300"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
        <span
          className="mt-4 text-[10px] tracking-[0.3em] text-gray-500 uppercase"
          style={{ writingMode: 'vertical-rl' }}
        >
          NEXUS SYS
        </span>
        <span className="mt-auto h-1.5 w-1.5 rounded-full" style={{ background: live ? '#4ade80' : '#f87171' }} />
      </div>
    );
  }

  return (
    <div className="w-64 bg-gray-900/50 backdrop-blur-sm border-l border-cyan-500/30 p-4 flex flex-col">
      {/* Header with collapse control */}
      <div className="flex items-center justify-between mb-3">
        <span className="text-[10px] tracking-[0.25em] text-gray-500 uppercase">Status Console</span>
        <button
          type="button"
          onClick={toggleCollapsed}
          title="Collapse sidebar"
          aria-label="Collapse sidebar"
          className="p-1.5 rounded-lg hover:bg-gray-800/50 transition-colors text-gray-400 hover:text-cyan-300"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>

      {/* Tab Navigation */}
      <div className="flex space-x-2 mb-4">
        <button
          onClick={() => setActiveTab('system')}
          className={`flex-1 py-2 px-3 rounded-lg text-sm font-medium transition-all duration-200 ${
            activeTab === 'system'
              ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/30'
              : 'bg-gray-800/50 text-gray-400 hover:bg-gray-700/50'
          }`}
        >
          System
        </button>
        <button
          onClick={() => setActiveTab('agents')}
          className={`flex-1 py-2 px-3 rounded-lg text-sm font-medium transition-all duration-200 ${
            activeTab === 'agents'
              ? 'bg-purple-500/20 text-purple-300 border border-purple-500/30'
              : 'bg-gray-800/50 text-gray-400 hover:bg-gray-700/50'
          }`}
        >
          Agents
        </button>
      </div>

      {/* Content based on active tab */}
      {activeTab === 'system' ? (
        <div className="space-y-4">
          <div className="bg-gray-800/50 border border-cyan-500/20 rounded-lg p-3">
            <h3 className="font-medium text-cyan-300 flex items-center justify-between mb-2">
              <span className="flex items-center">
                <Zap className="w-4 h-4 mr-2" />
                System Status
              </span>
              <span className={`flex items-center gap-1 text-[10px] font-normal ${live ? 'text-green-400' : 'text-red-400'}`}>
                <span className={`w-1.5 h-1.5 rounded-full ${live ? 'bg-green-400 animate-pulse' : 'bg-red-400'}`} />
                {live ? 'LIVE' : 'OFFLINE'}
              </span>
            </h3>
            {metrics ? (
              <div className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-gray-400">CPU{sysMeta?.cores ? ` · ${sysMeta.cores}c` : ''}</span>
                  <span className={loadColor(metrics.cpu)}>{metrics.cpu}%</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-400">Memory{sysMeta?.memTotalGB ? ` · ${sysMeta.memTotalGB}GB` : ''}</span>
                  <span className={loadColor(metrics.memory)}>{metrics.memory}%</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-400">Storage{sysMeta?.diskTotalGB ? ` · ${sysMeta.diskTotalGB}GB` : ''}</span>
                  <span className={loadColor(metrics.storage)}>{metrics.storage}%</span>
                </div>
                {sysMeta?.platform && (
                  <p className="pt-1 text-[10px] text-gray-500 truncate" title={sysMeta.platform}>
                    {sysMeta.platform}
                  </p>
                )}
              </div>
            ) : (
              <div className="text-sm text-gray-400">
                {live
                  ? 'Awaiting first telemetry sample…'
                  : 'Telemetry offline — start gpu-monitor (node gpu-monitor/server.mjs)'}
              </div>
            )}
            {gpu && gpuLive && (
              <div className="pt-3 mt-3 border-t border-gray-700/60">
                <div className="flex items-center gap-1 text-[10px] tracking-widest text-green-400/80 uppercase mb-2">
                  <Cpu className="w-3 h-3" />
                  {gpu.name || 'GPU'}
                </div>
                <div className="space-y-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-gray-400">GPU Util</span>
                    <span className={loadColor(gpu.utilization)}>{gpu.utilization}%</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-400">VRAM</span>
                    <span
                      className={loadColor(
                        gpu.vramTotal > 0 ? Math.round((gpu.vramUsed / gpu.vramTotal) * 100) : 0
                      )}
                    >
                      {(gpu.vramUsed / 1024).toFixed(1)} / {(gpu.vramTotal / 1024).toFixed(0)} GB
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-400">GPU Temp</span>
                    <span className={loadColor(gpu.temperature)}>{Math.round(gpu.temperature)}°C</span>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="bg-gray-800/50 border border-purple-500/20 rounded-lg p-3">
            <h3 className="font-medium text-purple-300 flex items-center mb-2">
              <Database className="w-4 h-4 mr-2" />
              Resources
            </h3>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-400">Active Agents</span>
                <span className="text-cyan-400">3/5</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Connections</span>
                <span className="text-green-400">8/10</span>
              </div>
            </div>
          </div>

          {/* Service Health Section */}
          <div className="bg-gray-800/50 border border-green-500/20 rounded-lg p-3">
            <h3 className="font-medium text-green-300 flex items-center mb-2">
              <Zap className="w-4 h-4 mr-2" />
              Service Health
            </h3>
            {loading ? (
              <div className="text-sm text-gray-400">Loading services...</div>
            ) : error ? (
              <div className="text-sm text-red-400">{error}</div>
            ) : Array.isArray(services) && services.length > 0 ? (
              <div className="space-y-2">
                {services.map((service) => (
                  <div key={service.id} className="flex justify-between items-center text-sm">
                    <span className="text-gray-300">{service.name}</span>
                    <div className="flex items-center">
                      {service.status === 'online' ? (
                        <CircleCheckIcon className="w-4 h-4 text-green-400 mr-1" />
                      ) : (
                        <CircleXIcon className="w-4 h-4 text-red-400 mr-1" />
                      )}
                      <span className={service.status === 'online' ? 'text-green-400' : 'text-red-400'}>
                        {service.responseTime}ms
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-sm text-gray-400">No services found</div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="bg-gray-800/50 border border-cyan-500/20 rounded-lg p-3">
            <h3 className="font-medium text-cyan-300 mb-2">NEXUS</h3>
            <p className="text-xs text-gray-400">Core Intelligence Agent</p>
          </div>
          
          <div className="bg-gray-800/50 border border-purple-500/20 rounded-lg p-3">
            <h3 className="font-medium text-purple-300 mb-2">ARCHITECT</h3>
            <p className="text-xs text-gray-400">System Design Agent</p>
          </div>
          
          <div className="bg-gray-800/50 border border-green-500/20 rounded-lg p-3">
            <h3 className="font-medium text-green-300 mb-2">FORGE</h3>
            <p className="text-xs text-gray-400">Data Processing Agent</p>
          </div>
        </div>
      )}

      {/* Footer */}
      <div className="mt-auto pt-4 border-t border-gray-700/50">
        <div className="flex items-center justify-between text-xs text-gray-500">
          <span>Connected</span>
          <span className="px-2 py-1 bg-green-500/20 text-green-400 rounded">Secure</span>
        </div>
        {/* Settings Button */}
        <div className="mt-3 flex justify-center">
          <button 
            onClick={handleSettingsClick}
            className="p-2 rounded-lg hover:bg-gray-800/50 transition-colors text-gray-400 hover:text-cyan-300"
            title="Settings"
          >
            <SettingsIcon className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Settings modal */}
      {isSettingsOpen && (
        <div className="fixed inset-0 z-[10000] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Settings">
          <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={() => setIsSettingsOpen(false)} />
          <div className="relative w-full max-w-md rounded-xl border border-cyan-500/40 bg-gray-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-gray-800 px-5 py-4">
              <h3 className="flex items-center gap-2 text-lg font-semibold text-cyan-300">
                <SettingsIcon className="h-5 w-5" />
                Settings
              </h3>
              <button
                type="button"
                onClick={() => setIsSettingsOpen(false)}
                className="rounded-lg p-2 text-gray-400 transition-colors hover:bg-gray-800/50 hover:text-cyan-300"
                aria-label="Close settings"
              >
                <XIcon className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-6 p-5">
              <section>
                <h4 className="mb-3 text-sm font-semibold text-gray-300">Chat</h4>
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-gray-200">Auto-scroll to latest message</p>
                    <p className="text-xs text-gray-500">Follow new messages automatically in the command centre</p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoScroll}
                    onClick={() => onAutoScrollChange(!autoScroll)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${autoScroll ? 'bg-cyan-500' : 'bg-gray-600'}`}
                  >
                    <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${autoScroll ? 'translate-x-6' : 'translate-x-1'}`} />
                  </button>
                </div>
              </section>

              <section>
                <h4 className="mb-3 text-sm font-semibold text-gray-300">Voice</h4>
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-gray-200">Speak replies</p>
                    <p className="text-xs text-gray-500">Read agent replies aloud automatically</p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={speakReplies}
                    onClick={() => onSpeakRepliesChange(!speakReplies)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${speakReplies ? 'bg-cyan-500' : 'bg-gray-600'}`}
                  >
                    <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${speakReplies ? 'translate-x-6' : 'translate-x-1'}`} />
                  </button>
                </div>
              </section>

              <section>
                <h4 className="mb-3 text-sm font-semibold text-gray-300">Display</h4>
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-gray-200">CRT / scanlines</p>
                    <p className="text-xs text-gray-500">Phosphor scanline overlay and screen animations (off = reduced motion)</p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={crtEnabled}
                    onClick={() => onCrtChange(!crtEnabled)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${crtEnabled ? 'bg-cyan-500' : 'bg-gray-600'}`}
                  >
                    <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${crtEnabled ? 'translate-x-6' : 'translate-x-1'}`} />
                  </button>
                </div>
              </section>

              <section>
                <h4 className="mb-3 text-sm font-semibold text-gray-300">Data</h4>
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm text-gray-200">Clear conversations</p>
                    <p className="text-xs text-gray-500">Remove all saved chat histories for every agent</p>
                  </div>
                  <button
                    type="button"
                    onClick={handleClearConversations}
                    className="flex items-center gap-2 rounded-lg border border-red-500/40 bg-red-900/40 px-3 py-2 text-sm text-red-200 transition-colors hover:bg-red-900/60"
                  >
                    <Trash2Icon className="h-4 w-4" />
                    Clear
                  </button>
                </div>
              </section>

              <section>
                <h4 className="mb-3 text-sm font-semibold text-gray-300">About</h4>
                <div className="flex items-start gap-3">
                  <InfoIcon className="mt-0.5 h-5 w-5 text-cyan-400" />
                  <div>
                    <p className="text-sm text-gray-200">NEXUS Command Centre</p>
                    <p className="text-xs text-gray-500">Terminal multi-agent dashboard for NEXUS, ARCHITECT, FORGE, SENTINEL &amp; PIXEL</p>
                  </div>
                </div>
              </section>
            </div>

            <div className="flex justify-end border-t border-gray-800 px-5 py-4">
              <button
                type="button"
                onClick={() => setIsSettingsOpen(false)}
                className="rounded-lg border border-cyan-500/30 bg-cyan-500/20 px-4 py-2 text-sm font-medium text-cyan-300 transition-colors hover:bg-cyan-500/30"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default RightSidebar;

