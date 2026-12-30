import { useCallback, useEffect, useRef, useState } from 'react';

// Minimal Web Speech API typings (not in the default TS lib)
interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionResultListLike {
  readonly length: number;
  [index: number]: SpeechRecognitionResultLike;
}

interface SpeechRecognitionEventLike extends Event {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: Event & { error?: string }) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function getRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

interface UseVoiceOptions {
  /** Called with the finalized transcript chunk as it is produced. */
  onFinalTranscript?: (text: string) => void;
  /** Called with the live interim (partial) transcript; empty string clears it. */
  onInterimTranscript?: (text: string) => void;
}

export interface UseVoice {
  supported: boolean;
  listening: boolean;
  error: string | null;
  start: () => void;
  stop: () => void;
}

/**
 * useVoice — wraps the browser Web Speech API for push-to-talk voice input.
 * Final results are surfaced via onFinalTranscript, live partials via
 * onInterimTranscript. Unsupported browsers get `supported === false` and
 * start/stop are safe no-ops.
 */
export function useVoice({ onFinalTranscript, onInterimTranscript }: UseVoiceOptions = {}): UseVoice {
  const supported = getRecognitionCtor() !== null;
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  // Keep callbacks fresh without re-creating the recognition instance.
  const finalRef = useRef(onFinalTranscript);
  const interimRef = useRef(onInterimTranscript);
  finalRef.current = onFinalTranscript;
  interimRef.current = onInterimTranscript;

  useEffect(() => {
    if (!supported) return;
    const Ctor = getRecognitionCtor();
    if (!Ctor) return;

    const rec = new Ctor();
    rec.lang = 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (event: SpeechRecognitionEventLike) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const text = result[0].transcript;
        if (result.isFinal) {
          finalRef.current?.(text.trim());
        } else {
          interim += text;
        }
      }
      interimRef.current?.(interim);
    };

    rec.onerror = (event) => {
      const code = (event as { error?: string }).error ?? 'unknown';
      if (code === 'no-speech' || code === 'aborted') {
        // benign — just reset
        setListening(false);
        interimRef.current?.('');
        return;
      }
      setError(`Speech error: ${code}`);
      setListening(false);
    };

    rec.onend = () => {
      // Continuous mode can end on silence or quota; only clear state if we
      // didn't deliberately stop.
      setListening((was) => {
        if (was) {
          // We were listening but the engine ended (e.g. auto-stop after a
          // final result). Leave the flag cleared; the UI stays usable.
          interimRef.current?.('');
        }
        return false;
      });
    };

    recognitionRef.current = rec;
    return () => {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      rec.abort();
      recognitionRef.current = null;
    };
  }, [supported]);

  const start = useCallback(() => {
    const rec = recognitionRef.current;
    if (!rec) return;
    setError(null);
    try {
      rec.start();
      setListening(true);
    } catch {
      // Already started — treat as a no-op.
      setListening(true);
    }
  }, []);

  const stop = useCallback(() => {
    recognitionRef.current?.stop();
    setListening(false);
    interimRef.current?.('');
  }, []);

  return { supported, listening, error, start, stop };
}
