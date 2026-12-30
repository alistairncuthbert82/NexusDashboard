import { useRef, useEffect, useState } from 'react';
import { Send, Plus, Trash2, Copy, Check, Download, Mic, MicOff, Volume2, VolumeX, Square } from 'lucide-react';
import { useVoice } from '../hooks/useVoice';
import MarkdownText from './MarkdownText';

interface Attachment {
  name: string;
  dataUrl: string;
  mimeType: string;
  content?: string;
}

interface Message {
  id: string;
  content: string;
  sender: 'user' | 'agent';
  timestamp: Date;
  agent?: string;
  attachments?: Attachment[];
}

interface CentralWorkspaceProps {
  messages: Message[];
  inputValue: string;
  setInputValue: (value: string) => void;
  onSendMessage: () => void;
  onKeyPress: (e: React.KeyboardEvent) => void;
  isLoading: boolean;
  /** Aborts the in-flight generation (Stop button). */
  onStopGeneration?: () => void;
  autoScroll?: boolean;
  /** When true, new agent replies are read aloud automatically. */
  autoSpeak?: boolean;
  /** File selected in the workspace but not yet sent. */
  attachment?: Attachment | null;
  onAttachmentSelect?: (att: Attachment) => void;
  onAttachmentClear?: () => void;
}

const CentralWorkspace = ({ 
  messages, 
  inputValue, 
  setInputValue, 
  onSendMessage, 
  onKeyPress,
  isLoading,
  onStopGeneration,
  autoScroll = true,
  autoSpeak = false,
  attachment = null,
  onAttachmentSelect,
  onAttachmentClear
}: CentralWorkspaceProps) => {
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputValueRef = useRef(inputValue);
  inputValueRef.current = inputValue;
  const [interim, setInterim] = useState('');
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const lastSpokenRef = useRef<string | null>(null);

  const voice = useVoice({
    onFinalTranscript: (text) => {
      if (!text) return;
      const cur = inputValueRef.current;
      setInputValue(cur ? `${cur} ${text}` : text);
    },
    onInterimTranscript: setInterim,
  });

  const speakText = (id: string, text: string) => {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.onend = () => setSpeakingId(null);
    u.onerror = () => setSpeakingId(null);
    setSpeakingId(id);
    window.speechSynthesis.speak(u);
  };

  const stopSpeaking = () => {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    setSpeakingId(null);
  };

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [draftCopied, setDraftCopied] = useState(false);

  // While a reply is streaming, the newest agent message receives tokens live.
  const lastMessage = messages.length > 0 ? messages[messages.length - 1] : null;
  const streamingId =
    isLoading && lastMessage && lastMessage.sender === 'agent' ? lastMessage.id : null;
  const showTypingDots =
    isLoading && !(lastMessage && lastMessage.sender === 'agent' && lastMessage.content);

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError(null);

    const MAX_INLINE = 256 * 1024; // 256 KB
    if (file.size > MAX_INLINE) {
      setUploadError(`"${file.name}" is larger than 256 KB — only smaller text files can be attached to a message.`);
      e.target.value = '';
      return;
    }

    try {
      const text = await file.text();
      const isTextLike =
        !file.type ||
        file.type.startsWith('text/') ||
        /json|javascript|xml|yaml|markdown|csv/.test(file.type);
      const dataUrl = URL.createObjectURL(file);
      onAttachmentSelect?.({
        name: file.name,
        dataUrl,
        mimeType: file.type || 'application/octet-stream',
        content: isTextLike ? text : undefined
      });
    } catch (err) {
      setUploadError('Could not read that file: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      e.target.value = '';
    }
  };

  const handleDownloadLatest = () => {
    const latestAgent = [...messages].reverse().find((m) => m.sender === 'agent');
    const targetAttachment = latestAgent?.attachments?.find((a) => a.dataUrl);

    if (targetAttachment) {
      const a = document.createElement('a');
      a.href = targetAttachment.dataUrl;
      a.download = targetAttachment.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }

    const text = latestAgent?.content;
    if (!text) {
      setUploadError('There is no agent reply to download yet.');
      return;
    }
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nexus-reply-${Date.now()}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleCopyDraft = async () => {
    const text = inputValue;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setDraftCopied(true);
      window.setTimeout(() => setDraftCopied(false), 1500);
    } catch {
      setUploadError('Unable to copy the message draft to the clipboard.');
    }
  };

  const handleClearDraft = () => {
    setInputValue('');
    onAttachmentClear?.();
    setUploadError(null);
    setDraftCopied(false);
  };

  // Auto-speak the newest agent reply when enabled.
  useEffect(() => {
    if (!autoSpeak) return;
    const last = [...messages].reverse().find((m) => m.sender === 'agent');
    if (last && last.id !== lastSpokenRef.current) {
      lastSpokenRef.current = last.id;
      speakText(last.id, last.content);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, autoSpeak]);

  useEffect(() => {
    // Follow the newest message when auto-scroll is enabled
    if (autoScroll) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, autoScroll]);

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-gray-900/30 backdrop-blur-sm border-l border-r border-cyan-500/30">
      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        onChange={handleFileSelect}
      />
      {/* Chat Header */}
      <div className="p-4 border-b border-gray-800/50">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-cyan-300">NEXUS Command Centre</h2>
          <div className="flex space-x-2">
            <button
              onClick={() => fileInputRef.current?.click()}
              title="Attach a file to your next message"
              className="p-2 rounded-lg hover:bg-gray-800/50 transition-colors"
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              onClick={handleDownloadLatest}
              title="Download the latest agent reply"
              className="p-2 rounded-lg hover:bg-gray-800/50 transition-colors"
            >
              <Download className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Messages Container */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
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
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-medium text-cyan-400">
                    {message.agent} - {message.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                  <button
                    onClick={() =>
                      speakingId === message.id
                        ? stopSpeaking()
                        : speakText(message.id, message.content)
                    }
                    className="p-1 rounded hover:bg-gray-700/50 transition-colors"
                    title={speakingId === message.id ? 'Stop speaking' : 'Speak reply'}
                  >
                    {speakingId === message.id ? (
                      <VolumeX className="w-3.5 h-3.5 text-red-400" />
                    ) : (
                      <Volume2 className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              )}
              {message.sender === 'user' ? (
                <div className="whitespace-pre-wrap">{message.content}</div>
              ) : (
                <>
                  <MarkdownText text={message.content} />
                  {message.id === streamingId && (
                    <span
                      className="inline-block w-2 h-4 ml-1 align-middle bg-cyan-400 animate-pulse"
                      aria-label="streaming"
                    />
                  )}
                </>
              )}
              {message.attachments && message.attachments.length > 0 && (
                <div className="mt-2 flex flex-col gap-1">
                  {message.attachments.map((att, i) => (
                    <a
                      key={i}
                      href={att.dataUrl || undefined}
                      download={att.name}
                      onClick={(e) => { if (!att.dataUrl) e.preventDefault(); }}
                      className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-md border text-xs ${
                        att.dataUrl
                          ? 'bg-cyan-500/10 border-cyan-500/40 text-cyan-200 hover:bg-cyan-500/20 cursor-pointer'
                          : 'bg-gray-800/40 border-gray-600/40 text-gray-400 cursor-not-allowed'
                      }`}
                      title={att.dataUrl ? `Download ${att.name}` : 'File no longer available in this browser session'}
                    >
                      <Download className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{att.name}</span>
                    </a>
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}
        {showTypingDots && (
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
        {uploadError && (
          <div className="mb-2 px-3 py-2 rounded-lg border border-amber-500/40 bg-amber-500/10 text-xs text-amber-300">
            {uploadError}
          </div>
        )}
        {attachment && (
          <div className="mb-2 flex items-center gap-2 px-3 py-2 rounded-lg border border-cyan-500/40 bg-cyan-500/10 text-xs text-cyan-200">
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate flex-1">{attachment.name} (will attach to your next message)</span>
            <button
              onClick={() => onAttachmentClear?.()}
              className="shrink-0 px-2 py-0.5 rounded hover:bg-cyan-500/20 text-cyan-300"
              title="Remove attachment"
            >
              Remove
            </button>
          </div>
        )}
        {voice.listening && (
          <div className="mb-2 px-3 py-2 rounded-lg border border-red-500/40 bg-red-500/10 text-xs text-red-300">
            <span className="mr-2 inline-block w-2 h-2 rounded-full bg-red-500 animate-pulse" />
            Listening… {interim ? `“${interim}”` : 'speaking now'}
          </div>
        )}
        {!voice.supported && (
          <div className="mb-2 px-3 py-2 rounded-lg border border-gray-700/50 bg-gray-800/40 text-xs text-gray-500">
            Speech recognition is not available in this browser — typing works as usual.
          </div>
        )}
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
              <button
                className="p-1 rounded hover:bg-gray-700/50 transition-colors"
                onClick={handleCopyDraft}
                title="Copy the message draft"
                aria-label="Copy the message draft"
              >
                {draftCopied ? <Check className="w-4 h-4 text-green-400" /> : <Copy className="w-4 h-4" />}
              </button>
              <button
                className="p-1 rounded hover:bg-gray-700/50 transition-colors"
                onClick={handleClearDraft}
                title="Clear the message draft"
                aria-label="Clear the message draft"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </div>
          <button
            onClick={() => (voice.listening ? voice.stop() : voice.start())}
            title={voice.listening ? 'Stop dictation' : 'Dictate (click, then speak)'}
            className={`p-3 rounded-lg transition-all duration-200 ${
              voice.listening
                ? 'bg-red-500/30 border border-red-500/60 text-red-300 mic-btn--listening'
                : 'bg-gray-800/50 border border-gray-700/50 text-gray-300 hover:bg-gray-700/50'
            }`}
          >
            {voice.listening ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
          </button>
          {isLoading ? (
            <button
              onClick={onStopGeneration}
              title="Stop generating"
              aria-label="Stop generating"
              className="p-3 bg-red-500/20 border border-red-500/60 rounded-lg text-red-300 hover:bg-red-500/30 transition-all duration-200 flex items-center justify-center"
            >
              <Square className="w-4 h-4 fill-current" />
            </button>
          ) : (
            <button
              onClick={onSendMessage}
              disabled={!inputValue.trim() && !attachment}
              className="p-3 bg-gradient-to-r from-cyan-500 to-purple-500 rounded-lg hover:from-cyan-600 hover:to-purple-600 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center"
            >
              <Send className="w-5 h-5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default CentralWorkspace;
