import { useState } from 'react';
import { Search, Bell, User, Menu, X } from 'lucide-react';

type Agent = 'NEXUS' | 'ARCHITECT' | 'FORGE' | 'SENTINEL' | 'PIXEL';

interface TopBarProps {
  currentAgent: Agent;
  onAgentChange: (agentId: string) => void;
}

const TopBar = ({ currentAgent, onAgentChange }: TopBarProps) => {
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  const agents: { id: string; name: Agent }[] = [
    { id: 'nexus', name: 'NEXUS' },
    { id: 'architect', name: 'ARCHITECT' },
    { id: 'forge', name: 'FORGE' },
    { id: 'sentinel', name: 'SENTINEL' },
    { id: 'pixel', name: 'PIXEL' },
  ];

  return (
    <div className="h-16 bg-gray-900/50 backdrop-blur-sm border-b border-cyan-500/30 flex items-center justify-between px-4">
      {/* Left side - Menu and Logo */}
      <div className="flex items-center space-x-4">
        <button 
          onClick={() => setIsMenuOpen(!isMenuOpen)}
          className="p-2 rounded-lg hover:bg-gray-800/50 transition-colors lg:hidden"
        >
          {isMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
        </button>
        
        <div className="flex items-center space-x-2">
          <div className="w-8 h-8 bg-gradient-to-r from-cyan-500 to-purple-500 rounded-lg flex items-center justify-center">
            <span className="text-white font-bold text-sm">N</span>
          </div>
          <h1 className="text-xl font-bold text-cyan-300">NEXUS</h1>
        </div>
      </div>

      {/* Center - Agent Selector */}
      <div className="hidden md:flex items-center space-x-2">
        {agents.map((agent) => (
          <button
            key={agent.id}
            onClick={() => onAgentChange(agent.id)}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200 ${
              currentAgent === agent.name
                ? 'bg-gradient-to-r from-cyan-500/20 to-purple-500/20 border border-cyan-500/30 text-cyan-300'
                : 'hover:bg-gray-800/50 text-gray-300'
            }`}
          >
            {agent.name}
          </button>
        ))}
      </div>

      {/* Right side - Search, Notifications, User */}
      <div className="flex items-center space-x-3">
        <button className="p-2 rounded-lg hover:bg-gray-800/50 transition-colors">
          <Search className="w-5 h-5" />
        </button>
        
        <button className="p-2 rounded-lg hover:bg-gray-800/50 transition-colors relative">
          <Bell className="w-5 h-5" />
          <span className="absolute top-0 right-0 w-2 h-2 bg-red-500 rounded-full"></span>
        </button>
        
        <div className="w-8 h-8 bg-gradient-to-r from-cyan-500 to-purple-500 rounded-full flex items-center justify-center">
          <User className="w-4 h-4 text-white" />
        </div>
      </div>
    </div>
  );
};

export default TopBar;
