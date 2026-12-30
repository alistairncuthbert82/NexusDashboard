import { useState } from 'react';
import { 
   
  Database, 
  Zap,
} from 'lucide-react';

const RightSidebar = () => {
  const [activeTab, setActiveTab] = useState('system');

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
      </div>

      {/* Content based on active tab */}
      {activeTab === 'system' ? (
        <div className="space-y-4">
          <div className="bg-gray-800/50 border border-cyan-500/20 rounded-lg p-3">
            <h3 className="font-medium text-cyan-300 flex items-center mb-2">
              <Zap className="w-4 h-4 mr-2" />
              System Status
            </h3>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-400">CPU</span>
                <span className="text-green-400">85%</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Memory</span>
                <span className="text-yellow-400">62%</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Storage</span>
                <span className="text-blue-400">45%</span>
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
      </div>
    </div>
  );
};

export default RightSidebar;
