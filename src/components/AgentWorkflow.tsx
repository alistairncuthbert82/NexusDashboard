import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  CircleDashed,
  Cog,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  Square,
  XCircle,
} from 'lucide-react';
import {
  approveDesign,
  cancelWorkflow,
  createWorkflow,
  finalApprove,
  getWorkflow,
  getWorkflowArtifacts,
  getWorkflowEvents,
  listWorkflows,
  rejectWorkflow,
  runForge,
  runSentinel,
  WorkflowApiError,
} from './workflowApi';
import type {
  ForgeResult,
  SentinelResult,
  WorkflowArtifactRow,
  WorkflowEventRow,
  WorkflowRow,
  WorkflowStatus,
} from './workflowApi';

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
    accent: '#00ff41',
  },
  {
    id: 'forge',
    agent: 'FORGE',
    title: 'Build',
    role: 'FORGE',
    model: 'forge',
    icon: <ArrowRight className="w-4 h-4" />,
    accent: '#00ffa3',
  },
  {
    id: 'sentinel',
    agent: 'SENTINEL',
    title: 'Audit',
    role: 'SENTINEL',
    model: 'sentinel',
    icon: <ShieldCheck className="w-4 h-4" />,
    accent: '#00cc33',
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
      <span className="flex items-center gap-1.5 text-[10px] tracking-widest text-[#00ff41]">
        <span className="stage-spinner" />
        RUNNING
      </span>
    );
  }
  if (status === 'done') {
    return (
      <span className="flex items-center gap-1 text-[10px] tracking-widest text-[#00cc33]">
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

/* ─────────────────────────────────────────────────────────────────────────────
 * REGISTRY (server /api/workflows) helpers — pure, no DOM access.
 * Event `details` shapes (server/workflows/orchestrator.mjs):
 *   DESIGN_PROPOSED   → JSON { design, artifact_id? }  (inline text, possibly
 *                      truncated; full text lives in workflow_artifacts)
 *   FORGE_OUTPUT      → raw text (≤ cap) OR JSON { artifact_id, preview } envelope
 *   SENTINEL_REVIEWED → raw text (≤ cap) OR JSON { artifact_id, preview } envelope
 * Events are stored oldest-first (created_at ASC, id ASC).
 * ───────────────────────────────────────────────────────────────────────────── */

type RegistryAccess = 'checking' | 'online' | 'locked-401' | 'locked-403' | 'offline';

type StageKind = 'design' | 'implementation' | 'review';

interface StageKindMeta {
  label: string;
  desc: string;
  event: string;
  artifactType: string;
}

const STAGE_KINDS: Record<StageKind, StageKindMeta> = {
  design: { label: 'ARCHITECT', desc: 'Design', event: 'DESIGN_PROPOSED', artifactType: 'DESIGN' },
  implementation: { label: 'FORGE', desc: 'Implementation', event: 'FORGE_OUTPUT', artifactType: 'IMPLEMENTATION' },
  review: { label: 'SENTINEL', desc: 'Review', event: 'SENTINEL_REVIEWED', artifactType: 'REVIEW' },
};

const STAGE_KIND_ORDER: StageKind[] = ['design', 'implementation', 'review'];

type StageState = 'pending' | 'active' | 'complete';

/** Derive the three stage states from the workflow status + audit trail. */
function stageStatesFor(status: WorkflowStatus, events: WorkflowEventRow[]): Record<StageKind, StageState> {
  const has = (event: string): boolean => events.some((e) => e.event_type === event);
  const design: StageState = has('DESIGN_PROPOSED')
    ? 'complete'
    : status === 'CREATED' || status === 'DESIGNING'
      ? 'active'
      : 'pending';
  const implementation: StageState = has('FORGE_OUTPUT')
    ? 'complete'
    : status === 'IMPLEMENTING'
      ? 'active'
      : 'pending';
  const review: StageState = has('SENTINEL_REVIEWED') ? 'complete' : 'pending';
  return { design, implementation, review };
}

/**
 * Resolve the full stage text from the audit trail. Prefers the full-text
 * artifact (when the event references one), falls back to the inline event
 * payload, then to the newest artifact of that type.
 */
function resolveStageText(
  kind: StageKind,
  events: WorkflowEventRow[],
  artifacts: WorkflowArtifactRow[],
): string {
  const meta = STAGE_KINDS[kind];
  // Events are oldest-first, so walk backwards for the most recent one.
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const evt = events[i];
    if (evt.event_type !== meta.event || evt.details === null) continue;
    const d = evt.details;
    try {
      const parsed = JSON.parse(d) as {
        design?: unknown;
        artifact_id?: unknown;
        preview?: unknown;
      };
      const artifactText =
        typeof parsed.artifact_id === 'number'
          ? artifacts.find((a) => a.id === parsed.artifact_id)?.content
          : undefined;
      if (artifactText) return artifactText;
      if (typeof parsed.design === 'string') return parsed.design;
      if (typeof parsed.preview === 'string') return parsed.preview;
    } catch {
      return d; // raw text (legacy shape)
    }
    // JSON envelope referencing an artifact we don't have — try the table below.
  }
  for (let i = artifacts.length - 1; i >= 0; i -= 1) {
    if (artifacts[i].artifact_type === meta.artifactType) return artifacts[i].content;
  }
  return '';
}

/** One-line snippet of an event's `details` for the audit log. */
function eventSnippet(event: WorkflowEventRow): string {
  if (event.details === null) return '';
  const d = event.details;
  if (event.event_type === 'DESIGN_PROPOSED') {
    try {
      const parsed = JSON.parse(d) as { design?: unknown };
      if (typeof parsed.design === 'string') return parsed.design;
    } catch { /* not JSON — use raw */ }
  }
  if (event.event_type === 'FORGE_OUTPUT' || event.event_type === 'SENTINEL_REVIEWED') {
    try {
      const parsed = JSON.parse(d) as { preview?: unknown };
      if (typeof parsed.preview === 'string') return `${parsed.preview}… (full text in artifact)`;
    } catch { /* raw text */ }
  }
  return d;
}

function shortId(id: string): string {
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function statusTone(status: WorkflowStatus): string {
  switch (status) {
    case 'DESIGNING':
    case 'IMPLEMENTING':
      return 'text-[#00ff41] border-[#00ff41]/40 bg-[#00ff41]/10';
    case 'AWAITING_DESIGN_APPROVAL':
    case 'AWAITING_FINAL_APPROVAL':
    case 'REVIEWING':
      return 'text-amber-300 border-amber-500/40 bg-amber-500/10';
    case 'DESIGN_APPROVED':
    case 'COMPLETED':
      return 'text-[#00cc33] border-[#00cc33]/40 bg-[#00cc33]/10';
    case 'REJECTED':
    case 'FAILED':
    case 'CANCELLED':
      return 'text-[#ff2a5a] border-[#ff2a5a]/40 bg-[#ff2a5a]/10';
    default:
      return 'text-slate-500 border-[#1c3a24] bg-[#1c3a24]/20';
  }
}

type WorkflowAction = 'approve' | 'forge' | 'sentinel' | 'complete' | 'reject' | 'cancel';

interface ActionDef {
  key: WorkflowAction;
  label: string;
  requires: WorkflowStatus[];
  danger?: boolean;
  confirm?: string;
}

/** Action availability mirrors server/workflows/machine.mjs assertTransition. */
const WORKFLOW_ACTIONS: ActionDef[] = [
  {
    key: 'approve',
    label: 'Approve Design',
    requires: ['AWAITING_DESIGN_APPROVAL'],
    confirm: 'Approve the ARCHITECT design and unlock FORGE?',
  },
  { key: 'forge', label: 'Run FORGE', requires: ['DESIGN_APPROVED'] },
  { key: 'sentinel', label: 'Run SENTINEL', requires: ['REVIEWING'] },
  {
    key: 'complete',
    label: 'Final Approve',
    requires: ['AWAITING_FINAL_APPROVAL'],
    confirm: 'Approve the SENTINEL review and mark this workflow COMPLETED?',
  },
  {
    key: 'reject',
    label: 'Reject',
    danger: true,
    requires: ['AWAITING_DESIGN_APPROVAL', 'DESIGN_APPROVED', 'REVIEWING', 'AWAITING_FINAL_APPROVAL'],
  },
  {
    key: 'cancel',
    label: 'Cancel',
    danger: true,
    confirm: 'Cancel this workflow? This cannot be undone.',
    requires: [
      'CREATED', 'DESIGNING', 'AWAITING_DESIGN_APPROVAL', 'DESIGN_APPROVED',
      'IMPLEMENTING', 'REVIEWING', 'AWAITING_FINAL_APPROVAL',
    ],
  },
];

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

  /* ── REGISTRY (server /api/workflows) state ─────────────────────────────── */
  const [tab, setTab] = useState<'pipeline' | 'registry'>('pipeline');
  const [access, setAccess] = useState<RegistryAccess>('checking');
  const [lockMessage, setLockMessage] = useState<string | null>(null);
  const [workflows, setWorkflows] = useState<WorkflowRow[]>([]);
  const [selected, setSelected] = useState<WorkflowRow | null>(null);
  const [events, setEvents] = useState<WorkflowEventRow[]>([]);
  const [artifacts, setArtifacts] = useState<WorkflowArtifactRow[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<WorkflowAction | 'create' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [newTask, setNewTask] = useState('');
  const [refreshing, setRefreshing] = useState(false);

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

  // ── REGISTRY handlers ───────────────────────────────────────────────────────

  function applyAccessError(err: unknown): void {
    if (err instanceof WorkflowApiError) {
      if (err.status === 401) {
        setAccess('locked-401');
        setLockMessage(err.message);
        return;
      }
      if (err.status === 403) {
        setAccess('locked-403');
        setLockMessage(err.message);
        return;
      }
    }
    setAccess('offline');
    setLockMessage(
      err instanceof Error && err.message ? err.message : 'Cannot reach the NEXUS workflow backend.',
    );
  }

  async function loadDetail(id: string, signal?: AbortSignal): Promise<void> {
    setDetailLoading(true);
    try {
      const [wf, evs, arts] = await Promise.all([
        getWorkflow(id, signal),
        getWorkflowEvents(id, signal),
        getWorkflowArtifacts(id, signal),
      ]);
      setSelected(wf);
      setEvents(evs);
      setArtifacts(arts);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setActionError(err instanceof WorkflowApiError ? err.message : 'Failed to load workflow details.');
      }
    } finally {
      setDetailLoading(false);
    }
  }

  async function refreshRegistry(): Promise<void> {
    setRefreshing(true);
    setActionError(null);
    try {
      const rows = await listWorkflows();
      setWorkflows(rows);
      setAccess('online');
      setLockMessage(null);
      // Keep the current selection fresh (status may have advanced server-side).
      setSelected((cur) => {
        const fresh = rows.find((r) => r.id === cur?.id);
        return fresh ?? cur;
      });
    } catch (err) {
      if (err instanceof WorkflowApiError && (err.status === 401 || err.status === 403)) {
        applyAccessError(err);
        setSelected(null);
        setEvents([]);
        setArtifacts([]);
      } else {
        setActionError(
          err instanceof WorkflowApiError ? err.message : 'Cannot reach the NEXUS workflow backend.',
        );
      }
    } finally {
      setRefreshing(false);
    }
  }

  // Initial probe on mount (independent of the active tab).
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const rows = await listWorkflows(controller.signal);
        setWorkflows(rows);
        setAccess('online');
        if (rows.length > 0) {
          setSelected(rows[0]);
          await loadDetail(rows[0].id, controller.signal);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        applyAccessError(err);
      }
    })();
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function selectWorkflow(id: string): void {
    const row = workflows.find((w) => w.id === id);
    if (!row) return;
    setSelected(row);
    setActionError(null);
    setNotice(null);
    void loadDetail(id);
  }

  function dispatchAction(
    action: WorkflowAction,
    id: string
  ): Promise<WorkflowRow | ForgeResult | SentinelResult> {
    switch (action) {
      case 'approve':
        return approveDesign(id);
      case 'forge':
        return runForge(id);
      case 'sentinel':
        return runSentinel(id);
      case 'complete':
        return finalApprove(id);
      case 'cancel':
        return cancelWorkflow(id);
      default:
        return rejectWorkflow(id, 'Rejected by operator');
    }
  }

  /** Refresh list + selection + detail after a successful action. */
  async function applyActionResult(
    id: string,
    status: WorkflowStatus | undefined
  ): Promise<void> {
    const suffix = status ? ` is now ${status.replace(/_/g, ' ')}.` : '.';
    setNotice(`Workflow ${shortId(id)}${suffix}`);
    const rows = await listWorkflows().catch(() => null);
    if (rows) setWorkflows(rows);
    const row = rows?.find((w) => w.id === id);
    if (row) setSelected(row);
    await loadDetail(id);
  }

  async function runAction(action: WorkflowAction): Promise<void> {
    const wf = selected;
    if (!wf || busyAction !== null || access !== 'online') return;
    const meta = WORKFLOW_ACTIONS.find((a) => a.key === action);
    if (!meta || !meta.requires.includes(wf.status)) return;

    let rejectReason: string | null = null;
    if (action === 'reject') {
      const raw = window.prompt('Reason for rejection (recorded in the audit log):', 'Rejected by operator');
      if (raw === null) return;
      const trimmed = raw.trim();
      if (!trimmed) {
        setActionError('A rejection reason is required.');
        return;
      }
      rejectReason = trimmed;
    } else if (meta.confirm && !window.confirm(meta.confirm)) {
      return;
    }

    setBusyAction(action);
    setActionError(null);
    setNotice(null);
    try {
      const updated =
        action === 'reject' && rejectReason
          ? await rejectWorkflow(wf.id, rejectReason)
          : await dispatchAction(action, wf.id);
      const nextStatus =
        (updated as WorkflowRow).status ?? (updated as ForgeResult).state;
      await applyActionResult(wf.id, nextStatus);
    } catch (err) {
      setActionError(err instanceof WorkflowApiError ? err.message : 'Action failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function createTask(): Promise<void> {
    const request = newTask.trim();
    if (!request || busyAction !== null) return;
    setBusyAction('create');
    setActionError(null);
    setNotice(null);
    try {
      const wf = await createWorkflow(request);
      setNewTask('');
      const rows = await listWorkflows().catch(() => null);
      if (rows) setWorkflows(rows);
      setSelected(wf);
      await loadDetail(wf.id);
      setNotice(`Workflow ${shortId(wf.id)} created — ARCHITECT is designing.`);
    } catch (err) {
      setActionError(err instanceof WorkflowApiError ? err.message : 'Failed to create the workflow.');
    } finally {
      setBusyAction(null);
    }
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
      <div className="flex items-center justify-between px-6 py-4 border-b border-[#1c3a24]">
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
              <span className="text-[#00cc33] flex items-center gap-1">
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

      {/* Tabs */}
      <div className="flex items-center gap-2 px-6 py-3 border-b border-[#1c3a24]">
        <button
          onClick={() => setTab('pipeline')}
          className={`px-4 py-1.5 rounded-lg text-[11px] font-bold tracking-widest transition-all ${
            tab === 'pipeline'
              ? 'bg-[#00ff41] text-[#030a05] shadow-[0_0_16px_rgba(0,255,65,0.35)]'
              : 'border border-[#1c3a24] text-slate-400 hover:text-slate-200 hover:border-[#00ff41]/40'
          }`}
        >
          PIPELINE
        </button>
        <button
          onClick={() => setTab('registry')}
          className={`px-4 py-1.5 rounded-lg text-[11px] font-bold tracking-widest transition-all ${
            tab === 'registry'
              ? 'bg-[#00ff41] text-[#030a05] shadow-[0_0_16px_rgba(0,255,65,0.35)]'
              : 'border border-[#1c3a24] text-slate-400 hover:text-slate-200 hover:border-[#00ff41]/40'
          }`}
        >
          REGISTRY
        </button>
        {tab === 'registry' && (
          <div className="ml-auto flex items-center gap-3">
            {access === 'checking' && (
              <span className="flex items-center gap-1.5 text-[10px] tracking-widest text-slate-500">
                <span className="stage-spinner" /> CONNECTING
              </span>
            )}
            {access === 'online' && (
              <span className="flex items-center gap-1 text-[10px] tracking-widest text-[#00cc33]">
                <CheckCircle2 className="w-3.5 h-3.5" /> ONLINE
              </span>
            )}
            {(access === 'locked-401' || access === 'locked-403') && (
              <span className="flex items-center gap-1 text-[10px] tracking-widest text-[#ff2a5a]">
                <Lock className="w-3.5 h-3.5" /> LOCKED · {access === 'locked-401' ? '401' : '403'}
              </span>
            )}
            {access === 'offline' && (
              <span className="flex items-center gap-1 text-[10px] tracking-widest text-amber-300">
                <XCircle className="w-3.5 h-3.5" /> OFFLINE
              </span>
            )}
            <button
              onClick={() => void refreshRegistry()}
              disabled={refreshing}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[10px] font-bold tracking-widest border border-[#1c3a24] text-slate-300 hover:border-[#00ff41]/40 hover:text-slate-100 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <RefreshCw className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`} />
              REFRESH
            </button>
          </div>
        )}
      </div>

      {tab === 'pipeline' && (
      <>
      {/* Task input */}
      <div className="px-6 py-4 border-b border-[#1c3a24]">
        <label className="text-[10px] tracking-widest text-slate-500 uppercase mb-2 block">Task brief</label>
        <div className="flex gap-3">
          <textarea
            value={task}
            onChange={(e) => setTask(e.target.value)}
            placeholder="Describe the feature, bug or refactor to run through the pipeline…"
            rows={3}
            disabled={running}
            className="flex-1 px-4 py-3 bg-[#030a05] border border-[#1c3a24] rounded-lg text-sm text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-[#00ff41]/50 focus:shadow-[0_0_12px_rgba(0,255,65,0.15)] resize-none transition-all disabled:opacity-50"
          />
          <button
            onClick={() => void runPipeline(task)}
            disabled={running || !task.trim()}
            className="self-end px-6 py-3 rounded-lg text-xs font-bold tracking-widest transition-all disabled:opacity-40 disabled:cursor-not-allowed bg-gradient-to-r from-[#00ff41] to-[#00ffa3] text-[#030a05] hover:shadow-[0_0_20px_rgba(0,255,65,0.4)]"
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
                      <p className="text-xs text-[#00ff41]/70 leading-relaxed animate-pulse">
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
          <div className="mt-6 p-4 rounded-xl border border-[#00cc33]/40 bg-[#00cc33]/5 text-xs leading-relaxed">
            <span className="font-bold tracking-widest text-[#00cc33] mr-2">
              ✓ PIPELINE COMPLETE
            </span>
            <span className="text-slate-400">
              ARCHITECT delivered the design, FORGE implemented it, SENTINEL
              issued the final verdict (see stage output).
            </span>
          </div>
        )}
      </div>
      </>
      )}

      {tab === 'registry' && (
      <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-4">
        {access === 'checking' && (
          <div className="p-4 rounded-xl cyber-card flex items-center gap-2 text-xs tracking-widest text-slate-500">
            <span className="stage-spinner" /> CONNECTING TO NEXUS BACKEND…
          </div>
        )}

        {(access === 'locked-401' || access === 'locked-403' || access === 'offline') && (
          <div className="p-4 rounded-xl border border-[#ff2a5a]/40 bg-[#ff2a5a]/5">
            <div className="flex items-center gap-2 text-xs font-bold tracking-widest text-[#ff2a5a] mb-2">
              <Lock className="w-4 h-4" />
              {access === 'offline' ? 'NEXUS BACKEND OFFLINE' : `LOCKED · HTTP ${access === 'locked-401' ? 401 : 403}`}
            </div>
            <p className="text-xs text-slate-400 leading-relaxed mb-2">{lockMessage}</p>
            <p className="text-xs text-slate-500 leading-relaxed mb-4">
              This dashboard is read-only: the workflow API requires a server-side session
              token that the browser does not hold. All actions stay disabled until an
              authenticated deployment is configured.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                disabled
                title="Locked — server rejected this session"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[10px] font-bold tracking-widest border border-[#1c3a24] text-slate-600 cursor-not-allowed"
              >
                <Lock className="w-3 h-3" /> Create
              </button>
              {WORKFLOW_ACTIONS.map((a) => (
                <button
                  key={a.key}
                  disabled
                  title={`Locked — ${a.label} requires an authenticated session`}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[10px] font-bold tracking-widest border border-[#1c3a24] text-slate-600 cursor-not-allowed"
                >
                  <Lock className="w-3 h-3" /> {a.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {access === 'online' && (
          <div className="flex flex-col gap-4">
            <div className="p-4 rounded-xl cyber-card">
              <label className="block text-[10px] tracking-widest text-slate-500 uppercase mb-2">
                New workflow
              </label>
              <div className="flex gap-3">
                <input
                  value={newTask}
                  onChange={(e) => setNewTask(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void createTask();
                  }}
                  placeholder="Task brief for the ARCHITECT…"
                  disabled={busyAction !== null}
                  className="flex-1 px-4 py-2.5 bg-[#030a05] border border-[#1c3a24] rounded-lg text-sm text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-[#00ff41]/50 focus:shadow-[0_0_12px_rgba(0,255,65,0.15)] transition-all disabled:opacity-50"
                />
                <button
                  onClick={() => void createTask()}
                  disabled={!newTask.trim() || busyAction !== null}
                  className="px-5 py-2.5 rounded-lg text-xs font-bold tracking-widest flex items-center gap-2 transition-all disabled:opacity-40 disabled:cursor-not-allowed bg-gradient-to-r from-[#00ff41] to-[#00ffa3] text-[#030a05] hover:shadow-[0_0_20px_rgba(0,255,65,0.4)]"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {busyAction === 'create' ? 'CREATING…' : 'CREATE'}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-[minmax(280px,360px)_1fr] gap-4 items-start">
              <div className="p-4 rounded-xl cyber-card flex flex-col gap-2 audit-log-scroll max-h-[62vh] overflow-y-auto">
                <div className="text-[10px] tracking-widest text-slate-500 uppercase">
                  Workflows · {workflows.length}
                </div>
                {workflows.length === 0 && (
                  <p className="text-xs text-slate-600 leading-relaxed">
                    No workflows yet — create one above.
                  </p>
                )}
                {workflows.map((wf) => {
                  const isSel = selected?.id === wf.id;
                  return (
                    <button
                      key={wf.id}
                      onClick={() => selectWorkflow(wf.id)}
                      className={`text-left p-3 rounded-lg border transition-all ${
                        isSel
                          ? 'border-[#00ff41]/60 bg-[#00ff41]/5'
                          : 'border-[#1c3a24] hover:border-[#00ff41]/30'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <span className="font-mono text-[10px] text-slate-500">
                          {shortId(wf.id)}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-bold tracking-wider border ${statusTone(wf.status)}`}
                        >
                          {wf.status}
                        </span>
                      </div>
                      <p className="text-xs text-slate-300 leading-relaxed line-clamp-2">
                        {wf.request}
                      </p>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-col gap-4">
                {!selected ? (
                  <div className="p-4 rounded-xl cyber-card text-xs text-slate-600">
                    Select a workflow from the list to inspect its pipeline, audit log and
                    artifacts.
                  </div>
                ) : (
                  <>
                    <div className="p-4 rounded-xl cyber-card">
                      <div className="flex items-start justify-between gap-3 mb-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono text-xs text-slate-300">
                              #{shortId(selected.id)}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-bold tracking-wider border ${statusTone(selected.status)}`}
                            >
                              {selected.status}
                            </span>
                            {detailLoading && (
                              <span className="flex items-center gap-1.5 text-[10px] tracking-widest text-slate-500">
                                <span className="stage-spinner" /> SYNC
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-400 mt-2 leading-relaxed">
                            {selected.request}
                          </p>
                          <p className="text-[10px] text-slate-600 mt-1.5">
                            created {formatTime(selected.created_at)}
                          </p>
                        </div>
                      </div>

                      {notice && (
                        <div className="mb-3 p-3 rounded-lg border border-[#00cc33]/40 bg-[#00cc33]/5 text-xs text-slate-300 leading-relaxed">
                          {notice}
                        </div>
                      )}
                      {actionError && (
                        <div className="mb-3 p-3 rounded-lg border border-[#ff2a5a]/40 bg-[#ff2a5a]/5 text-xs text-[#ff9db4] leading-relaxed whitespace-pre-wrap">
                          {actionError}
                        </div>
                      )}

                      <div className="flex items-center gap-2">
                        {WORKFLOW_ACTIONS.map((a) => {
                          const available = a.requires.includes(selected.status);
                          return (
                            <button
                              key={a.key}
                              onClick={() => void runAction(a.key)}
                              disabled={!available || busyAction !== null}
                              title={available ? a.label : `Only available in: ${a.requires.join(' / ')}`}
                              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[10px] font-bold tracking-widest border transition-all disabled:opacity-30 disabled:cursor-not-allowed ${
                                a.danger
                                  ? 'border-[#ff2a5a]/40 text-[#ff9db4] hover:border-[#ff2a5a] hover:shadow-[0_0_14px_rgba(255,42,90,0.25)]'
                                  : 'border-[#1c3a24] text-slate-300 hover:border-[#00ff41]/50 hover:text-slate-100 hover:shadow-[0_0_14px_rgba(0,255,65,0.15)]'
                              }`}
                            >
                              {busyAction === a.key && <span className="stage-spinner" />}
                              {a.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="p-4 rounded-xl cyber-card">
                      <div className="text-[10px] tracking-widest text-slate-500 uppercase mb-3">
                        Pipeline
                      </div>
                      <div className="flex items-stretch">
                        {STAGE_KIND_ORDER.map((kind, i) => {
                          const meta = STAGE_KINDS[kind];
                          const state = stageStatesFor(selected.status, events)[kind];
                          const text = resolveStageText(kind, events, artifacts);
                          const stageFailed =
                            (selected.status === 'FAILED' || selected.status === 'REJECTED') &&
                            state === 'active';
                          const tone = stageFailed
                            ? 'border-[#ff2a5a]/60 bg-[#ff2a5a]/5 shadow-[0_0_16px_rgba(255,42,90,0.10)]'
                            : state === 'complete'
                              ? 'border-[#00cc33]/60 bg-[#00cc33]/5 shadow-[0_0_16px_rgba(0,204,51,0.08)]'
                              : state === 'active'
                                ? 'border-[#00ff41]/60 bg-[#00ff41]/5 shadow-[0_0_16px_rgba(0,255,65,0.10)]'
                                : 'border-[#1c3a24] bg-[#030a05]/40';
                          const badge = stageFailed
                            ? 'text-[#ff9db4] border-[#ff2a5a]/40 bg-[#ff2a5a]/10'
                            : state === 'complete'
                              ? 'text-[#00cc33] border-[#00cc33]/40 bg-[#00cc33]/10'
                              : state === 'active'
                                ? 'text-[#00ff41] border-[#00ff41]/40 bg-[#00ff41]/10'
                                : 'text-slate-600 border-[#1c3a24] bg-[#1c3a24]/20';
                          const connectorActive =
                            i > 0 &&
                            stageStatesFor(selected.status, events)[STAGE_KIND_ORDER[i - 1]] ===
                              'complete';
                          return (
                            <div key={kind} className="contents">
                              {i > 0 && (
                                <div
                                  className={`pipeline-connector self-center ${
                                    connectorActive ? 'pipeline-connector--active' : ''
                                  }`}
                                  title={`${STAGE_KINDS[STAGE_KIND_ORDER[i - 1]].label} → ${meta.label}`}
                                />
                              )}
                              <div
                                className={`flex-1 min-w-0 rounded-xl p-4 flex flex-col transition-all ${tone}`}
                              >
                                <div className="flex items-center justify-between gap-2 mb-3">
                                  <span className="text-xs font-bold tracking-widest text-slate-300">
                                    {meta.label}
                                  </span>
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[9px] font-bold tracking-wider border ${badge}`}
                                  >
                                    {stageFailed
                                      ? 'FAILED'
                                      : state === 'complete'
                                        ? 'DONE'
                                        : state === 'active'
                                          ? 'ACTIVE'
                                          : 'PENDING'}
                                  </span>
                                </div>
                                <div className="text-[10px] tracking-widest text-slate-500 uppercase mb-2">
                                  {meta.desc}
                                </div>
                                <div className="flex-1 min-h-[110px] max-h-[30vh] overflow-y-auto audit-log-scroll">
                                  {text ? (
                                    <pre className="text-xs text-slate-300 leading-relaxed whitespace-pre-wrap font-mono">
                                      {text}
                                    </pre>
                                  ) : (
                                    <p className="text-xs text-slate-600 leading-relaxed">
                                      {state === 'active'
                                        ? `${meta.label} is working…`
                                        : 'Waiting for upstream stages…'}
                                    </p>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div className="p-4 rounded-xl cyber-card">
                      <div className="text-[10px] tracking-widest text-slate-500 uppercase mb-3">
                        Audit log · {events.length}
                      </div>
                      <div className="audit-log-scroll max-h-[26vh] overflow-y-auto flex flex-col gap-2 pr-2">
                        {events.length === 0 && (
                          <p className="text-xs text-slate-600">No events recorded yet.</p>
                        )}
                        {events.map((evt) => (
                          <div
                            key={evt.id}
                            className="p-2.5 rounded-lg bg-[#030a05] border border-[#1c3a24]/60"
                          >
                            <div className="flex items-center gap-2 mb-1">
                              <span className="font-mono text-[10px] text-slate-400">
                                {formatTime(evt.created_at)}
                              </span>
                              <span className="text-[10px] font-bold tracking-widest text-[#00cc33]">
                                {evt.event_type}
                              </span>
                              <span className="text-[9px] font-bold tracking-widest text-[#00ff41] border border-[#00ff41]/30 rounded px-1 py-0.5">
                                EVENT
                              </span>
                            </div>
                            <p className="text-xs text-slate-300 leading-relaxed whitespace-pre-wrap line-clamp-3">
                              {eventSnippet(evt)}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="p-4 rounded-xl cyber-card">
                      <div className="text-[10px] tracking-widest text-slate-500 uppercase mb-3">
                        Artifacts · {artifacts.length}
                      </div>
                      {artifacts.length === 0 ? (
                        <p className="text-xs text-slate-600">No artifacts produced yet.</p>
                      ) : (
                        <div className="flex flex-col gap-3">
                          {artifacts.map((a) => (
                            <details
                              key={a.id}
                              className="border border-[#1c3a24] rounded-lg bg-[#030a05] open:border-[#00ff41]/30"
                            >
                              <summary className="flex items-center justify-between gap-3 px-3 py-2.5 cursor-pointer select-none list-none">
                                <span className="flex items-center gap-2">
                                  <span className="text-[10px] font-bold tracking-widest text-[#00cc33]">
                                    {a.artifact_type}
                                  </span>
                                  <span className="text-[10px] text-slate-500">#{a.id}</span>
                                </span>
                                <span className="text-[10px] text-slate-500">
                                  {formatTime(a.created_at)}
                                </span>
                              </summary>
                              <pre className="text-xs text-slate-300 leading-relaxed whitespace-pre-wrap font-mono p-3 pt-1 max-h-[30vh] overflow-y-auto audit-log-scroll">
                                {a.content}
                              </pre>
                            </details>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
      )}
    </div>
  );
}