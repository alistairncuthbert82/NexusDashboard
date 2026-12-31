import { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { Search, Bell, User, Menu, X, CheckCheck, LogOut, Settings, MessageCircle, Workflow } from 'lucide-react';
import AICore from './AICore';

type Agent = 'NEXUS' | 'ARCHITECT' | 'FORGE' | 'SENTINEL' | 'PIXEL';
type Panel = 'notifications' | 'profile' | null;

interface TopBarProps {
  currentAgent: Agent;
  onAgentChange: (agentId: string) => void;
  agentHistories: Record<Agent, Message[]>;
  /** True while a chat request is in flight — makes the AI core animate faster. */
  isLoading?: boolean;
  /** Whether the multi-agent pipeline view is currently shown. */
  pipelineMode?: boolean;
  onPipelineToggle?: () => void;
}

interface Message {
  id: string;
  content: string;
  sender: 'user' | 'agent';
  timestamp: Date;
  agent?: Agent;
}

interface Notification {
  id: string;
  title: string;
  message: string;
  time: string;
  read: boolean;
}

const INITIAL_NOTIFICATIONS: Notification[] = [
  { id: 'n1', title: 'FORGE deployment', message: 'forge-pipeline v2.1 is now live', time: '2m ago', read: false },
  { id: 'n2', title: 'SENTINEL alert', message: '3 failed login attempts blocked', time: '14m ago', read: false },
  { id: 'n3', title: 'PIXEL render complete', message: 'hero_v4.png exported at 1024px', time: '1h ago', read: true },
  { id: 'n4', title: 'NEXUS insight', message: 'Weekly activity summary ready', time: '3h ago', read: true },
];

const USER = {
  name: 'Operator 07',
  email: 'op07@nexus.local',
  role: 'Administrator',
};

const AGENT_INFO: Record<Agent, { id: string; description: string }> = {
  NEXUS: { id: 'nexus', description: 'Core Intelligence Agent' },
  ARCHITECT: { id: 'architect', description: 'System Design Agent' },
  FORGE: { id: 'forge', description: 'Data Processing Agent' },
  SENTINEL: { id: 'sentinel', description: 'Security Agent' },
  PIXEL: { id: 'pixel', description: 'Visualization Agent' },
};

const AGENT_ORDER: Agent[] = ['NEXUS', 'ARCHITECT', 'FORGE', 'SENTINEL', 'PIXEL'];

type ButtonRef = { current: HTMLButtonElement | null };

const TopBar = ({ currentAgent, onAgentChange, agentHistories, isLoading = false, pipelineMode = false, onPipelineToggle }: TopBarProps) => {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [openPanel, setOpenPanel] = useState<Panel>(null);
  const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(null);
  const [notifications, setNotifications] = useState<Notification[]>(INITIAL_NOTIFICATIONS);
  const [signOutNotice, setSignOutNotice] = useState<string | null>(null);

  const notiRef = useRef<HTMLButtonElement>(null);
  const profileRef = useRef<HTMLButtonElement>(null);

  const unreadCount = notifications.filter((n) => !n.read).length;

  // Close the open panel (used by Escape, the backdrop, and window resize).
  const closePanel = () => {
    setOpenPanel(null);
    setSignOutNotice(null);
  };

  // Measure the trigger button and open the panel anchored just below it.
  const openPanelFor = (panel: Exclude<Panel, null>, ref: ButtonRef) => {
    if (openPanel === panel) {
      closePanel();
      return;
    }
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setAnchor({
      top: r.bottom + 8,
      right: Math.max(8, window.innerWidth - r.right),
    });
    setSignOutNotice(null);
    setOpenPanel(panel);
  };

  // Close on Escape or window resize so the fixed panel never drifts off the button.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closePanel();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', closePanel);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', closePanel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const markAllRead = () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
  };

  const markRead = (id: string) => {
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
  };

  const handleSignOut = () => {
    setSignOutNotice('Signed out of demo session. (No auth backend in this build.)');
  };

  const agents: { id: string; name: Agent }[] = [
    { id: 'nexus', name: 'NEXUS' },
    { id: 'architect', name: 'ARCHITECT' },
    { id: 'forge', name: 'FORGE' },
    { id: 'sentinel', name: 'SENTINEL' },
    { id: 'pixel', name: 'PIXEL' },
  ];

  // ── Search (command palette) ─────────────────────────────────────────────
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (searchOpen && searchInputRef.current) searchInputRef.current.focus();
  }, [searchOpen]);

  // Global Ctrl+K / Cmd+K shortcut toggles the palette.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => {
          if (prev) return false; // closing
          setOpenPanel(null); // also close anchored dropdowns
          return true;
        });
        setSearchQuery('');
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const closeSearch = () => {
    setSearchOpen(false);
    setSearchQuery('');
  };

  type SearchResult =
    | { kind: 'agent'; key: string; name: Agent; description: string; agentId: string }
    | { kind: 'message'; key: string; agent: Agent; content: string; timestamp: Date };

  const searchResults: SearchResult[] = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    const agentResults: SearchResult[] = AGENT_ORDER
      .filter(
        (name) =>
          !q ||
          name.toLowerCase().includes(q) ||
          AGENT_INFO[name].description.toLowerCase().includes(q)
      )
      .map((name) => ({
        kind: 'agent' as const,
        key: `agent-${name}`,
        name,
        description: AGENT_INFO[name].description,
        agentId: AGENT_INFO[name].id,
      }));

    const messageResults: SearchResult[] = [];
    if (q) {
      for (const agent of AGENT_ORDER) {
        for (const m of agentHistories[agent] ?? []) {
          if (m.content.toLowerCase().includes(q)) {
            messageResults.push({
              kind: 'message',
              key: `msg-${agent}-${m.id}`,
              agent,
              content: m.content,
              timestamp: m.timestamp,
            });
          }
        }
      }
      messageResults.sort((a, b) => {
        if (a.kind !== 'message' || b.kind !== 'message') return 0;
        return b.timestamp.getTime() - a.timestamp.getTime();
      });
    }
    return [...agentResults, ...messageResults.slice(0, 10)];
  }, [searchQuery, agentHistories]);

  const selectResult = (result: SearchResult) => {
    if (result.kind === 'agent') {
      onAgentChange(result.agentId);
    } else {
      onAgentChange(AGENT_INFO[result.agent].id);
    }
    closeSearch();
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => Math.min(prev + 1, searchResults.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => Math.max(prev - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const result = searchResults[activeIndex];
      if (result) selectResult(result);
    } else if (e.key === 'Escape') {
      closeSearch();
    }
  };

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
          <AICore size={36} thinking={isLoading} />
          <h1 className="text-xl font-bold text-cyan-300">NEXUS</h1>
        </div>
      </div>

      {/* Center - Agent Selector */}
      <div className="hidden md:flex items-center space-x-2">
        {agents.map((agent) => (
          <button
            key={agent.id}
            onClick={() => onAgentChange(agent.id)}
            aria-current={currentAgent === agent.name ? 'true' : undefined}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200 ${
              currentAgent === agent.name
                ? 'bg-gradient-to-r from-cyan-500/20 to-purple-500/20 border border-cyan-500/30 text-cyan-300'
                : 'hover:bg-gray-800/50 text-gray-300'
            }`}
          >
            {agent.name}
          </button>
        ))}
        {onPipelineToggle && (
          <button
            onClick={onPipelineToggle}
            className={`ml-2 px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200 flex items-center gap-2 ${
              pipelineMode
                ? 'bg-gradient-to-r from-cyan-500/20 to-purple-500/20 border border-purple-500/50 text-purple-300 shadow-[0_0_12px_rgba(168,85,247,0.25)]'
                : 'hover:bg-gray-800/50 text-gray-300 border border-transparent'
            }`}
            title="Toggle the ARCHITECT → FORGE → SENTINEL pipeline"
          >
            <Workflow className="w-4 h-4" />
            PIPELINE
          </button>
        )}
      </div>

      {/* Right side - Search, Notifications, User */}
      <div className="flex items-center space-x-3">
        <button
          onClick={() => setSearchOpen(true)}
          className="p-2 rounded-lg hover:bg-gray-800/50 transition-colors"
          title="Search (Ctrl+K)"
          aria-label="Search"
        >
          <Search className="w-5 h-5" />
        </button>

        {/* Notifications */}
        <div className="relative">
          <button
            ref={notiRef}
            onClick={() => openPanelFor('notifications', notiRef)}
            className="p-2 rounded-lg hover:bg-gray-800/50 transition-colors relative"
            aria-haspopup="menu"
            aria-expanded={openPanel === 'notifications'}
            aria-label="Notifications"
          >
            <Bell className="w-5 h-5" />
            {unreadCount > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 flex items-center justify-center text-[10px] font-bold bg-red-500 text-white rounded-full">
                {unreadCount}
              </span>
            )}
          </button>
        </div>

        {/* Profile */}
        <div className="relative">
          <button
            ref={profileRef}
            onClick={() => openPanelFor('profile', profileRef)}
            className="w-8 h-8 bg-gradient-to-r from-cyan-500 to-purple-500 rounded-full flex items-center justify-center hover:opacity-90 transition-opacity"
            aria-haspopup="menu"
            aria-expanded={openPanel === 'profile'}
            aria-label="Profile"
          >
            <User className="w-4 h-4 text-white" />
          </button>
        </div>
      </div>
      {/*
        Both panels are portaled to <body> and positioned with `position: fixed`.
        They previously lived inside the TopBar's `backdrop-blur-sm` container
        (a `backdrop-filter` element), which made them render as a blurred/
        translucent ghost; they also lost the z-stack race to the z-9999
        scanline overlay. Portaling to <body> escapes that context so they
        render crisp and opaque, above the scanline overlay (z-[10001]) and
        consistent with the Settings modal (z-[10000]).
      */}
      {openPanel && anchor
        ? createPortal(
            <>
              <div
                className="fixed inset-0 z-[10000]"
                onClick={closePanel}
                aria-hidden="true"
              />
              <div
                role="menu"
                className={`fixed z-[10001] rounded-xl border border-cyan-500/30 bg-gray-900 shadow-2xl overflow-hidden ${
                  openPanel === 'notifications' ? 'w-80' : 'w-72'
                }`}
                style={{ top: anchor.top, right: anchor.right }}
              >
                {openPanel === 'notifications' ? (
                  <div>
                    <div className="flex items-center justify-between px-4 py-3 border-b border-gray-800">
                      <span className="text-sm font-semibold text-cyan-300">Notifications</span>
                      <button
                        onClick={markAllRead}
                        className="flex items-center gap-1 text-xs text-gray-400 hover:text-cyan-300 transition-colors"
                      >
                        <CheckCheck className="w-3.5 h-3.5" />
                        Mark all read
                      </button>
                    </div>
                    <div className="max-h-80 overflow-y-auto">
                      {notifications.map((n) => (
                        <button
                          key={n.id}
                          onClick={() => markRead(n.id)}
                          className={`w-full text-left px-4 py-3 border-b border-gray-800/60 last:border-b-0 transition-colors hover:bg-gray-800/40 ${
                            n.read ? 'opacity-60' : ''
                          }`}
                        >
                          <div className="flex items-start gap-2">
                            {!n.read && <span className="mt-1.5 w-2 h-2 shrink-0 bg-cyan-400 rounded-full" />}
                            <div className="min-w-0">
                              <p className="text-sm text-gray-100">{n.title}</p>
                              <p className="text-xs text-gray-400">{n.message}</p>
                              <p className="text-[10px] text-gray-500 mt-0.5">{n.time}</p>
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div>
                    <div className="flex items-center gap-3 px-4 py-4 border-b border-gray-800">
                      <div className="w-10 h-10 bg-gradient-to-r from-cyan-500 to-purple-500 rounded-full flex items-center justify-center shrink-0">
                        <User className="w-5 h-5 text-white" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-gray-100">{USER.name}</p>
                        <p className="text-xs text-gray-400 truncate">{USER.email}</p>
                        <span className="inline-block mt-1 text-[10px] font-medium px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-300">
                          {USER.role}
                        </span>
                      </div>
                    </div>
                    <div className="py-1">
                      <button
                        onClick={closePanel}
                        className="w-full flex items-center gap-2 px-4 py-2 text-sm text-gray-300 hover:bg-gray-800/40 transition-colors"
                      >
                        <Settings className="w-4 h-4" />
                        Account settings
                      </button>
                      <button
                        onClick={() => {
                          const el = notiRef.current;
                          if (el) {
                            const r = el.getBoundingClientRect();
                            setAnchor({ top: r.bottom + 8, right: Math.max(8, window.innerWidth - r.right) });
                          }
                          setSignOutNotice(null);
                          setOpenPanel('notifications');
                        }}
                        className="w-full flex items-center gap-2 px-4 py-2 text-sm text-gray-300 hover:bg-gray-800/40 transition-colors"
                      >
                        <Bell className="w-4 h-4" />
                        Notifications
                        {unreadCount > 0 && (
                          <span className="ml-1 text-xs bg-cyan-500/20 text-cyan-300 px-1.5 rounded-full">
                            {unreadCount}
                          </span>
                        )}
                      </button>
                      <button
                        onClick={handleSignOut}
                        className="w-full flex items-center gap-2 px-4 py-2 text-sm text-red-300 hover:bg-red-900/30 transition-colors"
                      >
                        <LogOut className="w-4 h-4" />
                        Sign out
                      </button>
                    </div>
                    {signOutNotice && (
                      <div className="px-4 py-2 text-xs text-gray-400 border-t border-gray-800">{signOutNotice}</div>
                    )}
                  </div>
                )}
              </div>
            </>,
            document.body
          )
        : null}

      {/* Search (command palette) — portaled to <body>, centered, above the scanline overlay */}
      {searchOpen &&
        createPortal(
          <>
            <div
              className="fixed inset-0 z-[10000] bg-black/70 backdrop-blur-sm"
              onClick={closeSearch}
              aria-hidden="true"
            />
            <div
              className="fixed z-[10001] left-1/2 top-24 -translate-x-1/2 w-full max-w-lg mx-4 rounded-xl border border-cyan-500/40 bg-gray-900 shadow-2xl overflow-hidden"
              role="dialog"
              aria-modal="true"
              aria-label="Search"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-2 border-b border-gray-800 px-4 py-3">
                <Search className="w-5 h-5 text-cyan-400 shrink-0" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setActiveIndex(0);
                  }}
                  onKeyDown={handleSearchKeyDown}
                  placeholder="Search agents, messages…"
                  className="flex-1 bg-transparent text-sm text-gray-100 placeholder-gray-500 outline-none"
                />
                <kbd className="text-[10px] text-gray-500 border border-gray-700 rounded px-1.5 py-0.5">
                  Esc
                </kbd>
              </div>
              <div className="max-h-96 overflow-y-auto py-1">
                {searchResults.length === 0 ? (
                  <div className="px-4 py-8 text-center text-sm text-gray-500">
                    No results for "{searchQuery}"
                  </div>
                ) : (
                  searchResults.map((result, i) => (
                    <button
                      key={result.key}
                      onClick={() => selectResult(result)}
                      className={`w-full text-left px-4 py-2.5 flex items-start gap-3 transition-colors ${
                        i === activeIndex ? 'bg-cyan-500/10' : 'hover:bg-gray-800/40'
                      }`}
                    >
                      {result.kind === 'agent' ? (
                        <>
                          <div className="w-8 h-8 rounded-lg bg-gradient-to-r from-cyan-500/20 to-purple-500/20 border border-cyan-500/30 flex items-center justify-center shrink-0">
                            <span className="text-xs font-bold text-cyan-300">{result.name[0]}</span>
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm text-gray-100">{result.name}</p>
                            <p className="text-xs text-gray-400">{result.description}</p>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="w-8 h-8 rounded-lg bg-gray-800 flex items-center justify-center shrink-0">
                            <MessageCircle className="w-4 h-4 text-gray-400" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-sm text-gray-200 truncate">{result.content}</p>
                            <p className="text-xs text-gray-500 mt-0.5">
                              {result.agent} · {new Date(result.timestamp).toLocaleString()}
                            </p>
                          </div>
                        </>
                      )}
                    </button>
                  ))
                )}
              </div>
              <div className="border-t border-gray-800 px-4 py-2 flex items-center justify-between text-[11px] text-gray-500">
                <span>↑↓ Navigate · Enter Select · Esc Close</span>
                <span>Ctrl+K</span>
              </div>
            </div>
          </>,
          document.body
        )}
    </div>
  );
};

export default TopBar;
