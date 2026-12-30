import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  CircleDashed,
  Cog,
  ShieldCheck,
  Square,
  XCircle,
} from 'lucide-react';

type StageStatus = 'queued' | 'running' | 'done' | 'failed';

interface StageDef {
  id: string;
  agent: string;
  title: string;
  role: string;
  model: string;
  icon: ReactNode;
  accent: string;
}

const STAGES: StageDef[] = [
  {
    id: 'architect',
    agent: 'ARCHITECT',
    title: 'Design',
    role: 'ARCHITECT',
    model: 'architect',
    icon: <Cog className="w-4 h-4" />,
    accent: '#00f2fe',
  },
  {
    id: 'forge',
    agent: 'FORGE',
    title: 'Build',
    role: 'FORGE',
    model: 'forge',
    icon: <ArrowRight className="w-4 h-4" />,
    accent: '#a855f7',
  },
  {
    id: 'sentinel',
    agent: 'SENTINEL',
    title: 'Audit',
    role: 'SENTINEL',
    model: 'sentinel',
    icon: <ShieldCheck className="w-4 h-4" />,
    accent: '#00ffa3',
  },
];

interface StageResult {
  status: StageStatus;
  output: string;
  error?: string;
  startedAt?: number;
  durationMs?: number;
}

interface AgentWorkflowProps {
  /** Optional initial task (e.g. "Run as pipeline" from the chat view). */
  initialTask?: string;
  onTaskConsumed?: () => void;
  /** When true, the final SENTINEL verdict is read aloud on completion. */
  autoSpeak?: boolean;
}

function buildPrompt(role: string, task: string, upstream?: string): string {
  const base = [
    `You are ${role}, one stage of a three-stage NEXUS pipeline (ARCHITECT -> FORGE -> SENTINEL).`,
    `You may ONLY act as ${role}. Stay in character, be concrete, and keep the answer self-contained.`,
  ];
  if (role === 'ARCHITECT') {
    base.push(
      'Produce a design spec for the task: goals, architecture, key data structures, API surface (if any), and edge cases. Plain markdown, no code unless essential.'
    );
  } else if (role === 'FORGE') {
    base.push(
      'Implement the task following the provided design spec. Return working, complete code (no placeholders or TODOs) with a one-paragraph explanation of the key decisions.'
    );
  } else {
    base.push(
      'Audit the provided implementation against the design spec. Check correctness, security, and maintainability. End with a VERDICT: APPROVED / CHANGES REQUESTED and a bullet list of findings.'
    );
  }
  base.push('', '## TASK', task);
  if (upstream) base.push('', '## UPSTREAM OUTPUT', upstream);
  return base.join('\n');
}

function StatusBadge({ status, durationMs }: { status: StageStatus; durationMs?: number }) {
  if (status === 'running') {
    return (
      <span className="flex items-center gap-1.5 text-[10px] tracking-widest text-[#00f2fe]">
        <span className="stage-spinner" />
        RUNNING
      </span>
    );
  }
  if (status === 'done') {
    return (
      <span className="flex items-center gap-1 text-[10px] tracking-widest text-[#00ffa3]">
        <CheckCircle2 className="w-3.5 h-3.5" />
        DONE{durationMs != null ? ` · ${(durationMs / 1000).toFixed(1)}s` : ''}
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="flex items-center gap-1 text-[10px] tracking-widest text-[#ff2a5a]">
        <XCircle className="w-3.5 h-3.5" />
        FAILED
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1.5 text-[10px] tracking-widest text-slate-500">
      <CircleDashed className="w-3.5 h-3.5" />
      QUEUED
    </span>
  );
}

/**
 * AgentWorkflow — the ARCHITECT → FORGE → SENTINEL pipeline.
 * Each stage is a sequential /api/chat call; the output of stage N is fed
 * into stage N+1 as the "upstream output". Fully client-side orchestration
 * with per-stage status, timing and abort.
 */
export default function AgentWorkflow({ initialTask, onTaskConsumed, autoSpeak = false }: AgentWorkflowProps) {
  const [task, setTask] = useState(initialTask ?? '');
  const [results, setResults] = useState<Record<string, StageResult>>({});
  const [running, setRunning] = useState(false);
  const abortRef = useRef(false);

  const allDone = STAGES.every((s) => results[s.id]?.status === 'done');
  const anyFailed = STAGES.some((s) => results[s.id]?.status === 'failed');

  // Read the final SENTINEL verdict aloud when the pipeline finishes cleanly.
  useEffect(() => {
    if (!autoSpeak || !allDone || anyFailed) return;
    const verdict = results['sentinel']?.output;
    if (verdict && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(verdict));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allDone, anyFailed, autoSpeak]);

  async function runPipeline(t: string) {
    if (running || !t.trim()) return;
    setRunning(true);
    abortRef.current = false;
    const init: Record<string, StageResult> = {};
    for (const s of STAGES) init[s.id] = { status: 'queued', output: '' };
    setResults({ ...init });

    let upstream: string | undefined;
    for (const stage of STAGES) {
      if (abortRef.current) break;
      const started = Date.now();
      setResults((r) => ({ ...r, [stage.id]: { status: 'running', output: '' } }));
      try {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: buildPrompt(stage.role, t, upstream),
            model: stage.model,
            temperature: 0.7,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.message ?? data?.error ?? `HTTP ${res.status}`);
        const content: string = data?.message ?? '(no response)';
        upstream = content;
        setResults((r) => ({
          ...r,
          [stage.id]: { status: 'done', output: content, startedAt: started, durationMs: Date.now() - started },
        }));
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unknown error';
        setResults((r) => ({
          ...r,
          [stage.id]: { status: 'failed', output: '', error: message, startedAt: started, durationMs: Date.now() - started },
        }));
        break; // pipeline stops at the first failure
      }
    }
    setRunning(false);
  }

  // Auto-run once when arriving with a prefilled task from the chat view.
  const autoRanRef = useRef(false);
  if (initialTask && !autoRanRef.current) {
    autoRanRef.current = true;
    onTaskConsumed?.();
    window.setTimeout(() => {
      void runPipeline(initialTask);
    }, 0);
  }

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-[#1d1d30]">
        <div>
          <h1 className="text-sm font-bold tracking-[0.3em] text-slate-200">AGENT WORKFLOW</h1>
          <p className="text-[11px] text-slate-500 mt-0.5">
            ARCHITECT <ArrowRight className="inline w-3 h-3" /> FORGE{' '}
            <ArrowRight className="inline w-3 h-3" /> SENTINEL — each stage
            receives the previous stage&rsquo;s output
          </p>
        </div>
        {running ? (
          <button
            onClick={() => {
              abortRef.current = true;
            }}
            className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold tracking-widest border border-[#ff2a5a]/50 text-[#ff2a5a] hover:bg-[#ff2a5a]/10 transition-all"
          >
            <Square className="w-3.5 h-3.5" />
            ABORT
          </button>
        ) : (
          <div className="flex items-center gap-2 text-[11px] tracking-widest">
            {allDone && !anyFailed && (
              <span className="text-[#00ffa3] flex items-center gap-1">
                <CheckCircle2 className="w-4 h-4" /> PIPELINE COMPLETE
              </span>
            )}
            {anyFailed && (
              <span className="text-[#ff2a5a] flex items-center gap-1">
                <XCircle className="w-4 h-4" /> PIPELINE HALTED
              </span>
            )}
          </div>
        )}
      </div>

      {/* Task input */}
      <div className="px-6 py-4 border-b border-[#1d1d30]">
        <label className="text-[10px] tracking-widest text-slate-500 uppercase mb-2 block">Task brief</label>
        <div className="flex gap-3">
          <textarea
            value={task}
            onChange={(e) => setTask(e.target.value)}
            placeholder="Describe the feature, bug or refactor to run through the pipeline…"
            rows={3}
            disabled={running}
            className="flex-1 px-4 py-3 bg-[#0a0a14] border border-[#1d1d30] rounded-lg text-sm text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-[#00f2fe]/50 focus:shadow-[0_0_12px_rgba(0,242,254,0.15)] resize-none transition-all disabled:opacity-50"
          />
          <button
            onClick={() => void runPipeline(task)}
            disabled={running || !task.trim()}
            className="self-end px-6 py-3 rounded-lg text-xs font-bold tracking-widest transition-all disabled:opacity-40 disabled:cursor-not-allowed bg-gradient-to-r from-[#00f2fe] to-[#a855f7] text-[#0a0a14] hover:shadow-[0_0_20px_rgba(0,242,254,0.4)]"
          >
            {running ? 'RUNNING…' : '▶ RUN PIPELINE'}
          </button>
        </div>
      </div>

      {/* Pipeline */}
      <div className="flex-1 overflow-y-auto p-6">
        <div className="flex items-stretch gap-3">
          {STAGES.map((stage, i) => {
            const res = results[stage.id];
            const status: StageStatus = res?.status ?? 'queued';
            const isLast = i === STAGES.length - 1;
            const nextStatus = isLast ? undefined : results[STAGES[i + 1].id]?.status;
            const nextDone = nextStatus === 'done' || nextStatus === 'failed';
            const connectorActive =
              (status === 'done' || status === 'running') && !nextDone;
            return (
              <div key={stage.id} className="contents">
                <div
                  className={`flex-1 min-w-0 rounded-xl cyber-card stage-card p-4 flex flex-col ${
                    status === 'running' ? 'stage-card--running' : ''
                  } ${status === 'done' ? 'stage-card--done' : ''} ${
                    status === 'failed' ? 'stage-card--failed' : ''
                  }`}
                >
                  <div className="flex items-center justify-between mb-3">
                    <span
                      className="flex items-center gap-2 text-xs font-bold tracking-widest"
                      style={{ color: stage.accent }}
                    >
                      {stage.icon}
                      {stage.agent}
                    </span>
                    <StatusBadge status={status} durationMs={res?.durationMs} />
                  </div>

                  <div className="text-[10px] tracking-widest text-slate-500 uppercase mb-2">
                    {stage.title}
                  </div>

                  <div className="flex-1 min-h-[120px] max-h-[38vh] overflow-y-auto">
                    {status === 'queued' && (
                      <p className="text-xs text-slate-600 leading-relaxed">
                        Waiting for upstream stages…
                      </p>
                    )}
                    {status === 'running' && (
                      <p className="text-xs text-[#00f2fe]/70 leading-relaxed animate-pulse">
                        {stage.agent} is working…
                      </p>
                    )}
                    {res?.error && (
                      <p className="text-xs text-[#ff2a5a] leading-relaxed whitespace-pre-wrap">
                        {res.error}
                      </p>
                    )}
                    {res?.output && (
                      <pre className="text-xs text-slate-300 leading-relaxed whitespace-pre-wrap font-mono">
                        {res.output}
                      </pre>
                    )}
                  </div>
                </div>

                {!isLast && (
                  <div
                    className={`pipeline-connector self-center ${
                      nextDone ? 'pipeline-connector--done' : ''
                    } ${connectorActive ? 'pipeline-connector--active' : ''}`}
                    title={`${stage.agent} → ${STAGES[i + 1].agent}`}
                  />
                )}
              </div>
            );
          })}
        </div>

        {/* Verdict strip */}
        {allDone && !anyFailed && (
          <div className="mt-6 p-4 rounded-xl border border-[#00ffa3]/40 bg-[#00ffa3]/5 text-xs leading-relaxed">
            <span className="font-bold tracking-widest text-[#00ffa3] mr-2">
              ✓ PIPELINE COMPLETE
            </span>
            <span className="text-slate-400">
              ARCHITECT delivered the design, FORGE implemented it, SENTINEL
              issued the final verdict (see stage output).
            </span>
          </div>
        )}
      </div>
    </div>
  );
}