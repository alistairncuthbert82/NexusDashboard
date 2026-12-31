import './App.css';
import './styles/cyberpunk.css';
import TopBar from './components/TopBar';
import LeftSidebar from './components/LeftSidebar';
import CentralWorkspace from './components/CentralWorkspace';
import RightSidebar from './components/RightSidebar';
import ForgeSidebar, { type ForgeFile } from './components/ForgeSidebar';
import ForgeFileViewer from './components/ForgeFileViewer';
import PixelImageStudioSimple from './components/PixelImageStudioSimple';
import AgentWorkflow from './components/AgentWorkflow';
import { useState, useEffect, useRef } from 'react';

type Agent = 'NEXUS' | 'ARCHITECT' | 'FORGE' | 'SENTINEL' | 'PIXEL';
interface Attachment {
  name: string;
  dataUrl: string;
  mimeType: string;
  /** Plain-text content extracted for the AI (text-ish files only). */
  content?: string;
}

type Message = {
  id: string;
  content: string;
  sender: 'user' | 'agent';
  timestamp: Date;
  agent?: Agent;
  attachments?: Attachment[];
};

const STORAGE_KEY = 'nexus-chat-histories-v1';
const AUTO_SCROLL_KEY = 'nexus-auto-scroll-v1';
const SPEAK_REPLIES_KEY = 'nexus-speak-replies-v1';
const CRT_KEY = 'nexus-crt-v1';

const AGENT_KEYS: Agent[] = ['NEXUS', 'ARCHITECT', 'FORGE', 'SENTINEL', 'PIXEL'];

/** Per-agent accent colors — applied as `--agent-accent` on the app root. */
const AGENT_ACCENTS: Record<Agent, string> = {
  NEXUS: '#00ff41',
  ARCHITECT: '#00e5ff',
  FORGE: '#ffb300',
  SENTINEL: '#ff2a5a',
  PIXEL: '#c084fc'
};

const createDefaultHistories = (): Record<Agent, Message[]> => ({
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

const toMessageDate = (value: unknown): Date => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  const date = new Date(value as any);
  return Number.isNaN(date.getTime()) ? new Date() : date;
};

const normalizeMessage = (raw: any): Message => {
  let attachments: Attachment[] | undefined;
  if (Array.isArray(raw?.attachments)) {
    const cleaned = raw.attachments
      .filter((a: any) => a && typeof a === 'object' && typeof a.name === 'string')
      .map((a: any) => ({
        name: a.name,
        mimeType: typeof a.mimeType === 'string' ? a.mimeType : 'application/octet-stream',
        // Keep only lightweight metadata on reload — the blob/dataUrl and any
        // large text content are intentionally dropped to protect localStorage.
        dataUrl: '',
        content: undefined
      }));
    if (cleaned.length > 0) attachments = cleaned;
  }
  return {
    id: String(raw?.id ?? Math.random().toString(36).slice(2)),
    content: String(raw?.content ?? ''),
    sender: raw?.sender === 'user' ? 'user' : 'agent',
    timestamp: toMessageDate(raw?.timestamp),
    agent: AGENT_KEYS.includes(raw?.agent) ? raw.agent : undefined,
    attachments
  };
};

const loadHistories = (): Record<Agent, Message[]> => {
  const defaults = createDefaultHistories();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaults;
    const result: Record<Agent, Message[]> = { ...defaults };
    for (const key of AGENT_KEYS) {
      const arr = parsed[key];
      if (Array.isArray(arr)) {
        result[key] = arr
          .filter((m) => m && typeof m === 'object')
          .map(normalizeMessage);
      }
    }
    return result;
  } catch (error) {
    console.error('Failed to load chat histories:', error);
    return defaults;
  }
};

function App() {
  const [currentAgent, setCurrentAgent] = useState<Agent>('NEXUS'); // Changed to use string ID
  const [agentHistories, setAgentHistories] = useState<Record<Agent, Message[]>>(loadHistories);
  const [messages, setMessages] = useState<Message[]>(agentHistories['NEXUS']);
  const [inputValue, setInputValue] = useState('');
  const [pendingAttachment, setPendingAttachment] = useState<Attachment | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [forgeFile, setForgeFile] = useState<ForgeFile | null>(null);
  /** Live AbortController for the in-flight chat request (Stop button). */
  const abortControllerRef = useRef<AbortController | null>(null);
  const [autoScroll, setAutoScroll] = useState<boolean>(() => {
    try {
      const stored = localStorage.getItem(AUTO_SCROLL_KEY);
      return stored !== null ? stored === 'true' : true;
    } catch {
      return true;
    }
  });

  // Persist conversation histories to localStorage whenever they change.
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(agentHistories));
    } catch (error) {
      console.error('Failed to save chat histories:', error);
    }
  }, [agentHistories]);

  // Persist the auto-scroll preference.
  useEffect(() => {
    try {
      localStorage.setItem(AUTO_SCROLL_KEY, String(autoScroll));
    } catch (error) {
      console.error('Failed to save auto-scroll preference:', error);
    }
  }, [autoScroll]);

  const [pipelineMode, setPipelineMode] = useState(false);
  const [pipelineTask, setPipelineTask] = useState('');
  const [crtEnabled, setCrtEnabled] = useState<boolean>(() => {
    try {
      const stored = localStorage.getItem(CRT_KEY);
      return stored !== null ? stored === 'true' : true;
    } catch {
      return true;
    }
  });

  // CRT / reduced-motion preference: toggles the .reduced-motion class on <html>
  // (kills scanlines, grid animation and all transitions — see App.css).
  useEffect(() => {
    try {
      localStorage.setItem(CRT_KEY, String(crtEnabled));
    } catch (error) {
      console.error('Failed to save CRT preference:', error);
    }
    const root = document.documentElement;
    if (crtEnabled) root.classList.remove('reduced-motion');
    else root.classList.add('reduced-motion');
    return () => root.classList.remove('reduced-motion');
  }, [crtEnabled]);

  const [speakReplies, setSpeakReplies] = useState<boolean>(() => {
    try {
      const stored = localStorage.getItem(SPEAK_REPLIES_KEY);
      return stored !== null ? stored === 'true' : false;
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(SPEAK_REPLIES_KEY, String(speakReplies));
    } catch (error) {
      console.error('Failed to save speak-replies preference:', error);
    }
  }, [speakReplies]);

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
      setCurrentAgent(agent);
      // Switch to the selected agent's conversation history
      setMessages(agentHistories[agent]);
    }
  };

  // Keep a ref to the latest agent-switch handler so the global keydown
  // listener (registered once) never sees a stale closure over histories.
  const handleAgentChangeRef = useRef(handleAgentChange);
  useEffect(() => {
    handleAgentChangeRef.current = handleAgentChange;
  });

  // Global keyboard shortcuts:
  //   1-5  switch agent · /  focus chat input · Esc  abort generation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        !!target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if (isTyping) {
        // Only allow Esc (abort) while typing; don't hijack digits or "/".
        if (e.key === 'Escape') abortControllerRef.current?.abort();
        return;
      }

      if (e.key >= '1' && e.key <= '5') {
        e.preventDefault();
        const agent = AGENT_KEYS[Number(e.key) - 1];
        if (agent) handleAgentChangeRef.current(agent.toLowerCase());
      } else if (e.key === '/') {
        e.preventDefault();
        const input = document.querySelector<HTMLElement>('[data-chat-input]');
        if (input) {
          input.focus();
          (input as HTMLTextAreaElement).select?.();
        }
      } else if (e.key === 'Escape') {
        abortControllerRef.current?.abort();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleSendMessage = async () => {
    if ((!inputValue.trim() && !pendingAttachment) || isLoading) return;

    // Capture the pending attachment (if any) for this outgoing message.
    const outgoingAttachment: Attachment | undefined = pendingAttachment
      ? {
          name: pendingAttachment.name,
          dataUrl: pendingAttachment.dataUrl,
          mimeType: pendingAttachment.mimeType,
          content: pendingAttachment.content
        }
      : undefined;

    const newMessage: Message = {
      id: Date.now().toString(),
      content: inputValue,
      sender: 'user',
      timestamp: new Date(),
      attachments: outgoingAttachment ? [outgoingAttachment] : undefined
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
    setPendingAttachment(null);
    setIsLoading(true);

    // Placeholder agent reply — its content fills in token-by-token while
    // streaming (or all at once if the server falls back to JSON).
    const agentResponse: Message = {
      id: (Date.now() + 1).toString(),
      content: '',
      sender: 'agent',
      timestamp: new Date(),
      agent: currentAgent as Agent
    };
    let streamedContent = '';

    const pushConversation = (content: string) => {
      const next = [...updatedMessages, { ...agentResponse, content }];
      setMessages(next);
      setAgentHistories((prev) => ({ ...prev, [currentAgent]: next }));
    };

    try {
      // Recent turns as context for the model (server appends the current message).
      const historyPayload = messages
        .filter((m) => m.content.trim().length > 0)
        .slice(-20)
        .map((m) => ({
          role: m.sender === 'user' ? 'user' : 'assistant',
          content: m.content
        }));

      // Extract the last user message for the chat endpoint
      const lastUserMessage = updatedMessages
        .filter(msg => msg.sender === 'user')
        .pop()?.content || '';

      const controller = new AbortController();
      abortControllerRef.current = controller;

      // Send request to proxy endpoint with correct format expected by backend
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: lastUserMessage,
          model: currentAgent.toLowerCase(),
          temperature: 0.7,
          history: historyPayload,
          stream: true,
          attachment: outgoingAttachment
            ? {
                name: outgoingAttachment.name,
                content: outgoingAttachment.content || '',
                mimeType: outgoingAttachment.mimeType
              }
            : undefined
        }),
        signal: controller.signal
      });

      if (!response.ok) {
        const errBody = await response.json().catch(() => null);
        throw new Error(errBody?.message || `HTTP error! status: ${response.status}`);
      }

      const contentType = response.headers.get('content-type') || '';

      if (contentType.includes('application/json')) {
        // Server fell back to a single JSON response (legacy mode).
        if (!response.body) throw new Error('Empty response from server');
        const data = await response.json();
        streamedContent = data.message || 'No response returned.';
        pushConversation(streamedContent);
        return;
      }

      if (!response.body) {
        throw new Error('This browser does not support streaming responses.');
      }

      // ── Stream the reply: parse SSE `data:` lines, render tokens live ──
      pushConversation('');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let streamError = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          let parsed: unknown;
          try {
            parsed = JSON.parse(payload);
          } catch {
            continue; // ignore malformed frames
          }
          const record = parsed as { content?: string; error?: string };
          if (typeof record.error === 'string') {
            streamError = record.error;
            continue;
          }
          if (typeof record.content === 'string') {
            streamedContent += record.content;
            pushConversation(streamedContent);
          }
        }
      }

      if (streamError) {
        pushConversation(streamedContent ? `${streamedContent}\n\n⚠ ${streamError}` : streamError);
      } else if (!streamedContent) {
        pushConversation('No response returned.');
      }
    } catch (error) {
      const isAbort = error instanceof Error && error.name === 'AbortError';
      if (isAbort) {
        // User pressed Stop: keep the partial reply if any tokens arrived.
        if (streamedContent.length > 0) {
          pushConversation(streamedContent);
        } else {
          pushConversation('Generation stopped.');
        }
      } else {
        console.error('Error sending message:', error);
        pushConversation('Sorry, I encountered an error processing your request. Please try again.');
      }
    } finally {
      abortControllerRef.current = null;
      setIsLoading(false);
    }
  };

  const stopGeneration = () => {
    abortControllerRef.current?.abort();
  };

  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  const handleClearConversations = () => {
    const defaults = createDefaultHistories();
    setAgentHistories(defaults);
    setMessages(defaults[currentAgent]);
  };

  return (
    <div
      className="h-screen flex flex-col overflow-hidden bg-gradient-to-br from-gray-950 to-black text-white particle-bg"
      style={
        {
          '--agent-accent': AGENT_ACCENTS[currentAgent],
          '--agent-accent-glow': `color-mix(in srgb, ${AGENT_ACCENTS[currentAgent]} 20%, transparent)`,
          '--agent-accent-border': `color-mix(in srgb, ${AGENT_ACCENTS[currentAgent]} 30%, transparent)`
        } as React.CSSProperties
      }
    >
      {/* Scanline overlay for phosphor scanline effect */}  
      <div className="scanline-overlay"></div>
      
      <TopBar
        currentAgent={currentAgent as Agent}
        onAgentChange={handleAgentChange}
        agentHistories={agentHistories}
        isLoading={isLoading}
        pipelineMode={pipelineMode}
        onPipelineToggle={() => setPipelineMode((v) => !v)}
      />
      
      <div className="flex-1 min-h-0 flex">
        {pipelineMode ? (
          <div className="flex-1 min-w-0 flex flex-col p-6 overflow-hidden">
            <AgentWorkflow
              initialTask={pipelineTask}
              onTaskConsumed={() => setPipelineTask('')}
              autoSpeak={speakReplies}
            />
          </div>
        ) : currentAgent === 'FORGE' ? (
          <>
            <ForgeSidebar selectedFile={forgeFile} onSelectFile={setForgeFile} />
            <ForgeFileViewer selectedFile={forgeFile} />
          </>
        ) : currentAgent === 'PIXEL' ? (
          <PixelImageStudioSimple />
        ) : (
          <>
            <LeftSidebar
              currentAgent={currentAgent}
              onAgentChange={handleAgentChange}
              onRunPipeline={(task) => {
                setPipelineTask(task);
                setPipelineMode(true);
              }}
            />
            <CentralWorkspace
              messages={messages}
              inputValue={inputValue}
              setInputValue={setInputValue}
              onSendMessage={handleSendMessage}
              onStopGeneration={stopGeneration}
              onKeyPress={handleKeyPress}
              isLoading={isLoading}
              autoScroll={autoScroll}
              autoSpeak={speakReplies}
              attachment={pendingAttachment}
              onAttachmentSelect={(att) => setPendingAttachment(att)}
              onAttachmentClear={() => setPendingAttachment(null)}
            />
            <RightSidebar
              autoScroll={autoScroll}
              onAutoScrollChange={setAutoScroll}
              onClearConversations={handleClearConversations}
              speakReplies={speakReplies}
              onSpeakRepliesChange={setSpeakReplies}
              crtEnabled={crtEnabled}
              onCrtChange={setCrtEnabled}
            />
          </>
        )}
      </div>
    </div>
  );
}

export default App;