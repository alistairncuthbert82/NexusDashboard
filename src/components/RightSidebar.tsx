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
} from 'lucide-react';
import GpuMonitor from './GpuMonitor';

interface Service {
  id: string;
  name: string;
  status: 'online' | 'offline';
  responseTime: number;
}

interface RightSidebarProps {
  autoScroll: boolean;
  onAutoScrollChange: (value: boolean) => void;
  onClearConversations: () => void;
  speakReplies: boolean;
  onSpeakRepliesChange: (value: boolean) => void;
}

const RightSidebar = ({ autoScroll, onAutoScrollChange, onClearConversations, speakReplies, onSpeakRepliesChange }: RightSidebarProps) => {
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('system');
  const [services, setServices] = useState<Service[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [metrics, setMetrics] = useState(() => ({
    cpu: 45 + Math.round(Math.random() * 30),
    memory: 50 + Math.round(Math.random() * 25),
    storage: 40 + Math.round(Math.random() * 20),
  }));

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

  // Simulate live system telemetry (no backend telemetry endpoint is available).
  useEffect(() => {
    const drift = (current: number, baseline: number, spread: number) => {
      const raw = current + (Math.random() - 0.5) * spread;
      const clamped = Math.max(6, Math.min(98, raw));
      return Math.round(clamped + (baseline - clamped) * 0.2);
    };
    const interval = setInterval(() => {
      setMetrics((prev) => ({
        cpu: drift(prev.cpu, 62, 26),
        memory: drift(prev.memory, 68, 12),
        storage: drift(prev.storage, 48, 5),
      }));
    }, 2500);
    return () => clearInterval(interval);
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

  return (
    <div className="w-64 bg-gray-900/50 backdrop-blur-sm border-l border-cyan-500/30 p-4 flex flex-col">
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
        <button
          onClick={() => setActiveTab('gpu')}
          className={`flex-1 py-2 px-3 rounded-lg text-sm font-medium transition-all duration-200 flex items-center justify-center gap-1.5 ${
            activeTab === 'gpu'
              ? 'bg-green-500/20 text-green-300 border border-green-500/30'
              : 'bg-gray-800/50 text-gray-400 hover:bg-gray-700/50'
          }`}
        >
          <Cpu className="w-4 h-4" />
          GPU
        </button>
      </div>

      {/* Content based on active tab */}
      {activeTab === 'gpu' ? (
        <div className="space-y-4">
          <GpuMonitor />
        </div>
      ) : activeTab === 'system' ? (
        <div className="space-y-4">
          <div className="bg-gray-800/50 border border-cyan-500/20 rounded-lg p-3">
            <h3 className="font-medium text-cyan-300 flex items-center justify-between mb-2">
              <span className="flex items-center">
                <Zap className="w-4 h-4 mr-2" />
                System Status
              </span>
              <span className="flex items-center gap-1 text-[10px] font-normal text-green-400">
                <span className="w-1.5 h-1.5 rounded-full bg-green-400 animate-pulse" />
                LIVE
              </span>
            </h3>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-400">CPU</span>
                <span className={loadColor(metrics.cpu)}>{metrics.cpu}%</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Memory</span>
                <span className={loadColor(metrics.memory)}>{metrics.memory}%</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Storage</span>
                <span className={loadColor(metrics.storage)}>{metrics.storage}%</span>
              </div>
            </div>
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
                    <p className="text-xs text-gray-500">Cyberpunk multi-agent dashboard for NEXUS, ARCHITECT, FORGE, SENTINEL &amp; PIXEL</p>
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

