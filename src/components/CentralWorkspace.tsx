import { useRef, useEffect } from 'react';
import { Send, Plus, Trash2, Copy, Download, Upload } from 'lucide-react';

interface Message {
  id: string;
  content: string;
  sender: 'user' | 'agent';
  timestamp: Date;
  agent?: string;
}

interface CentralWorkspaceProps {
  messages: Message[];
  inputValue: string;
  setInputValue: (value: string) => void;
  onSendMessage: () => void;
  onKeyPress: (e: React.KeyboardEvent) => void;
  isLoading: boolean;
}

const CentralWorkspace = ({ 
  messages, 
  inputValue, 
  setInputValue, 
  onSendMessage, 
  onKeyPress,
  isLoading
}: CentralWorkspaceProps) => {
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Scroll to bottom when new messages arrive
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  return (
    <div className="flex-1 flex flex-col bg-gray-900/30 backdrop-blur-sm border-l border-r border-cyan-500/30">
      {/* Chat Header */}
      <div className="p-4 border-b border-gray-800/50">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-cyan-300">NEXUS Command Centre</h2>
          <div className="flex space-x-2">
            <button className="p-2 rounded-lg hover:bg-gray-800/50 transition-colors">
              <Plus className="w-4 h-4" />
            </button>
            <button className="p-2 rounded-lg hover:bg-gray-800/50 transition-colors">
              <Download className="w-4 h-4" />
            </button>
            <button className="p-2 rounded-lg hover:bg-gray-800/50 transition-colors">
              <Upload className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Messages Container */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.map((message) => (
          <div 
            key={message.id} 
            className={`flex ${message.sender === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            <div 
              className={`max-w-3xl px-4 py-3 rounded-lg ${
                message.sender === 'user'
                  ? 'bg-cyan-500/20 border border-cyan-500/30 text-cyan-100'
                  : 'bg-gray-800/50 border border-gray-700/50 text-gray-100'
              }`}
            >
              {message.sender === 'agent' && message.agent && (
                <div className="text-xs font-medium text-cyan-400 mb-1">
                  {message.agent} - {message.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </div>
              )}
              <div className="whitespace-pre-wrap">{message.content}</div>
            </div>
          </div>
        ))}
        {isLoading && (
          <div className="flex justify-start">
            <div className="max-w-3xl px-4 py-3 rounded-lg bg-gray-800/50 border border-gray-700/50 text-gray-100">
              <div className="flex space-x-2">
                <div className="w-2 h-2 bg-cyan-400 rounded-full animate-bounce"></div>
                <div className="w-2 h-2 bg-cyan-400 rounded-full animate-bounce" style={{ animationDelay: '0.2s' }}></div>
                <div className="w-2 h-2 bg-cyan-400 rounded-full animate-bounce" style={{ animationDelay: '0.4s' }}></div>
              </div>
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Input Area */}
      <div className="p-4 border-t border-gray-800/50">
        <div className="flex items-end space-x-2">
          <div className="flex-1 relative">
            <textarea
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={onKeyPress}
              placeholder="Enter your command..."
              className="w-full bg-gray-800/50 border border-gray-700/50 rounded-lg px-4 py-3 text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-cyan-500/50 focus:border-transparent resize-none"
              rows={2}
            />
            <div className="absolute right-3 bottom-3 flex space-x-1">
              <button className="p-1 rounded hover:bg-gray-700/50 transition-colors">
                <Copy className="w-4 h-4" />
              </button>
              <button className="p-1 rounded hover:bg-gray-700/50 transition-colors">
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </div>
          <button
            onClick={onSendMessage}
            disabled={isLoading || !inputValue.trim()}
            className="p-3 bg-gradient-to-r from-cyan-500 to-purple-500 rounded-lg hover:from-cyan-600 hover:to-purple-600 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center"
          >
            <Send className="w-5 h-5" />
          </button>
        </div>
      </div>
    </div>
  );
};

export default CentralWorkspace;
