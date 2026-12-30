import { useState } from 'react';
import { 
  Bot, 
  Settings, 
  Database, 
  Zap,
  Globe,
  Shield,
} from 'lucide-react';

type Agent = {
  id: string;
  name: string;
  status: 'online' | 'offline' | 'busy';
  icon: React.ReactNode;
  description: string;
};

interface LeftSidebarProps {
  currentAgent: string;
  onAgentChange: (agentId: string) => void;
  /** Run the given task brief through the 3-agent pipeline. */
  onRunPipeline?: (task: string) => void;
}

const LeftSidebar = ({ currentAgent, onAgentChange, onRunPipeline }: LeftSidebarProps) => {
  const [pipelineTask, setPipelineTask] = useState('');
  const [agents] = useState<Agent[]>([
    {
      id: 'nexus',
      name: 'NEXUS',
      status: 'online',
      icon: <Bot className="w-5 h-5" />,
      description: 'Core Intelligence Agent'
    },
    {
      id: 'architect',
      name: 'ARCHITECT',
      status: 'online',
      icon: <Settings className="w-5 h-5" />,
      description: 'System Design Agent'
    },
    {
      id: 'forge',
      name: 'FORGE',
      status: 'online',
      icon: <Database className="w-5 h-5" />,
      description: 'Data Processing Agent'
    },
    {
      id: 'sentinel',
      name: 'SENTINEL',
      status: 'online',
      icon: <Shield className="w-5 h-5" />,
      description: 'Security Agent'
    },
    {
      id: 'pixel',
      name: 'PIXEL',
      status: 'online',
      icon: <Globe className="w-5 h-5" />,
      description: 'Visualization Agent'
    }
  ]);

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'online': return 'bg-green-500';
      case 'busy': return 'bg-yellow-500';
      case 'offline': return 'bg-gray-500';
      default: return 'bg-gray-500';
    }
  };

  const handleAgentClick = (agentId: string) => {
    onAgentChange(agentId);
  };

  return (
    <div className="w-64 bg-gray-900/50 backdrop-blur-sm border-r border-cyan-500/30 p-4 flex flex-col cyber-card alien-element">
      {/* Header */}
      <div className="mb-6">
        <h2 className="text-xl font-bold text-cyan-300 flex items-center">
          <Zap className="w-6 h-6 mr-2" />
          Agents
        </h2>
        <p className="text-xs text-gray-500 mt-1">System Intelligence Network</p>
      </div>

      {/* Agent List */}
      <div className="flex-1 space-y-3">
        {agents.map((agent) => (
          <div 
            key={agent.id}
            onClick={() => handleAgentClick(agent.id)}
            className={`bg-gray-800/50 border border-cyan-500/20 hover:border-cyan-500/50 transition-all duration-200 rounded-lg p-3 cursor-pointer cyber-card glow-border-hover ${
              currentAgent.toLowerCase() === agent.id ? 'ring-2 ring-cyan-500/50' : ''
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-3">
                <div className="p-2 bg-gray-700 rounded-lg">
                  {agent.icon}
                </div>
                <div>
                  <h3 className="font-medium text-white">{agent.name}</h3>
                  <p className="text-xs text-gray-400">{agent.description}</p>
                </div>
              </div>
              <div className={`relative w-3 h-3 rounded-full ${getStatusColor(agent.status)}`}>
                {agent.status === 'online' && (
                  <div className="absolute inset-0 bg-green-500 rounded-full animate-ping"></div>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Pipeline Launcher */}
      {onRunPipeline && (
        <div className="mt-4 pt-3 border-t border-gray-700">
          <label className="block text-xs font-medium text-purple-300 mb-1.5" htmlFor="pipeline-task">
            Run as pipeline
          </label>
          <textarea
            id="pipeline-task"
            value={pipelineTask}
            onChange={(e) => setPipelineTask(e.target.value)}
            placeholder="Describe the task for ARCHITECT → FORGE → SENTINEL…"
            rows={2}
            className="w-full bg-gray-800/50 border border-gray-700/50 rounded-lg px-3 py-2 text-xs text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-purple-500/50 focus:border-transparent resize-none"
          />
          <button
            onClick={() => {
              const task = pipelineTask.trim();
              if (!task) return;
              onRunPipeline(task);
              setPipelineTask('');
            }}
            disabled={!pipelineTask.trim()}
            className="mt-2 w-full py-2 rounded-lg text-xs font-semibold bg-gradient-to-r from-purple-500/30 to-cyan-500/30 border border-purple-500/40 text-purple-200 hover:from-purple-500/50 hover:to-cyan-500/50 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Launch pipeline
          </button>
        </div>
      )}

      {/* Status Bar */}
      <div className="mt-4 pt-3 border-t border-gray-700">
        <div className="flex items-center justify-between text-xs text-gray-400">
          <span>System Status</span>
          <span className="px-2 py-1 bg-green-500/20 text-green-400 rounded">Active</span>
        </div>
      </div>
    </div>
  );
};

export default LeftSidebar;
