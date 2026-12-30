import './App.css';
import './styles/cyberpunk.css';
import TopBar from './components/TopBar';
import LeftSidebar from './components/LeftSidebar';
import CentralWorkspace from './components/CentralWorkspace';
import RightSidebar from './components/RightSidebar';
import ForgeSidebar from './components/ForgeSidebar';
import ForgeFileViewer from './components/ForgeFileViewer';
import PixelImageStudioSimple from './components/PixelImageStudioSimple';
import { useState } from 'react';

type Agent = 'NEXUS' | 'ARCHITECT' | 'FORGE' | 'SENTINEL' | 'PIXEL';
type Message = {
  id: string;
  content: string;
  sender: 'user' | 'agent';
  timestamp: Date;
  agent?: Agent;
};

function App() {
  const [currentAgent, setCurrentAgent] = useState<string>('nexus'); // Changed to use string ID
  const [messages, setMessages] = useState<Message[]>([
    {
      id: '1',
      content: 'Welcome to NEXUS Command Centre. How can I assist you today?',
      sender: 'agent',
      timestamp: new Date(),
      agent: 'NEXUS'
    }
  ]);
  const [inputValue, setInputValue] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [agentHistories, setAgentHistories] = useState<Record<Agent, Message[]>>({
    NEXUS: [
      {
        id: '1',
        content: 'Welcome to NEXUS Command Centre. How can I assist you today?',
        sender: 'agent',
        timestamp: new Date(),
        agent: 'NEXUS'
      }
    ],
    ARCHITECT: [],
    FORGE: [],
    SENTINEL: [],
    PIXEL: []
  });

  const handleAgentChange = (agentId: string) => {
    // Convert agent ID back to proper Agent type for history lookup
    const agentMap: Record<string, Agent> = {
      'nexus': 'NEXUS',
      'architect': 'ARCHITECT', 
      'forge': 'FORGE',
      'sentinel': 'SENTINEL',
      'pixel': 'PIXEL'
    };
    
    const agent = agentMap[agentId];
    if (agent) {
      setCurrentAgent(agentId);
      // Switch to the selected agent's conversation history
      setMessages(agentHistories[agent]);
    }
  };

  const handleSendMessage = async () => {
    if (!inputValue.trim() || isLoading) return;

    const newMessage: Message = {
      id: Date.now().toString(),
      content: inputValue,
      sender: 'user',
      timestamp: new Date()
    };

    // Add user message to current conversation
    const updatedMessages = [...messages, newMessage];
    setMessages(updatedMessages);

    // Update the agent history
    const updatedHistories = {
      ...agentHistories,
      [currentAgent]: updatedMessages
    };
    setAgentHistories(updatedHistories);

    setInputValue('');
    setIsLoading(true);

    try {
      // Extract the last user message for the chat endpoint
      const lastUserMessage = updatedMessages
        .filter(msg => msg.sender === 'user')
        .pop()?.content || '';

      // Send request to proxy endpoint with correct format expected by backend
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: lastUserMessage,
          model: currentAgent.toLowerCase(),
          temperature: 0.7
        })
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();

      // Add AI response to conversation
      const agentResponse: Message = {
        id: (Date.now() + 1).toString(),
        content: data.message || 'No response returned.',
        sender: 'agent',
        timestamp: new Date(),
        agent: currentAgent as Agent
      };

      const finalMessages = [...updatedMessages, agentResponse];
      setMessages(finalMessages);

      // Update the agent history with the new conversation
      const finalHistories = {
        ...updatedHistories,
        [currentAgent]: finalMessages
      };
      setAgentHistories(finalHistories);
    } catch (error) {
      console.error('Error sending message:', error);

      // Add error message to conversation
      const errorMessage: Message = {
        id: (Date.now() + 1).toString(),
        content: 'Sorry, I encountered an error processing your request. Please try again.',
        sender: 'agent',
        timestamp: new Date(),
        agent: currentAgent as Agent
      };

      const finalMessages = [...updatedMessages, errorMessage];
      setMessages(finalMessages);

      // Update the agent history with the error message
      const finalHistories = {
        ...updatedHistories,
        [currentAgent]: finalMessages
      };
      setAgentHistories(finalHistories);
    } finally {
      setIsLoading(false);
    }
  };

  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-950 to-black text-white particle-bg">
      {/* Scanline overlay for cyberpunk effect */}  
      <div className="scanline-overlay"></div>
      
      <TopBar currentAgent={currentAgent as Agent} onAgentChange={handleAgentChange} />
      
      <div className="flex">
        {currentAgent === 'FORGE' ? (
          <>
            <ForgeSidebar />
            <ForgeFileViewer />
          </>
        ) : currentAgent === 'PIXEL' ? (
          <PixelImageStudioSimple />
        ) : (
          <>
            <LeftSidebar currentAgent={currentAgent} onAgentChange={handleAgentChange} />
            <CentralWorkspace
              messages={messages}
              inputValue={inputValue}
              setInputValue={setInputValue}
              onSendMessage={handleSendMessage}
              onKeyPress={handleKeyPress}
              isLoading={isLoading}
            />
            <RightSidebar />
          </>
        )}
      </div>
    </div>
  );
}

export default App;
