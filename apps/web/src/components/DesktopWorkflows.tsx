import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CheckCheck, Play, RefreshCw, ShieldCheck, Square } from 'lucide-react';
import type { Task, Worker } from '@amp/office-contracts';
import { api, json } from '../api';
import { Badge, Field, Spinner } from './ui';

export type DesktopWorkflowStatus = 'idle' | 'running' | 'waiting_approval' | 'blocked' | 'interrupted' | 'ready_for_review' | 'failed' | 'cancelled';
export interface DesktopWorkflowCheck {
  passed: boolean;
  scope: string;
  detail: string;
  sourceHash?: string;
  artifact?: string;
  runId: string;
  attempt: number;
  checkedAt: string;
}
export interface DesktopWorkflow {
  id: string;
  projectId: string;
  workerId: string;
  taskId: string;
  goal: string;
  status: DesktopWorkflowStatus;
  phase: 'idle' | 'dispatching' | 'generating' | 'verifying' | 'stopped';
  attempt: number;
  maxAttempts: number;
  maxDurationMinutes: number;
  runId: string | null;
  approvalId: string | null;
  detail: string;
  checks: DesktopWorkflowCheck[];
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  deadlineAt: string | null;
  stopPending: boolean;
  revision: number;
}
interface DesktopWorkflowsProps { projectId: string; workers: Worker[]; tasks: Task[]; onChange?: () => void; }
interface WorkflowDraft { taskId: string; maxAttempts: number; maxDurationMinutes: number; }
type WorkflowAction = 'continue' | 'cancel';
const labels: Record<DesktopWorkflowStatus, string> = { idle: 'Ready to start', running: 'Working', waiting_approval: 'Waiting for your approval', blocked: 'Blocked', interrupted: 'Interrupted', ready_for_review: 'Checks passed — review required', failed: 'Needs attention', cancelled: 'Cancelled' };
const terminal = new Set<DesktopWorkflowStatus>(['ready_for_review', 'failed', 'cancelled']);
const resumable = new Set<DesktopWorkflowStatus>(['idle', 'waiting_approval', 'blocked', 'interrupted']);

export function workflowUrl(projectId: string, workflowId?: string, action?: WorkflowAction) {
  return `/api/desktop/projects/${encodeURIComponent(projectId)}/workflows${workflowId ? `/${encodeURIComponent(workflowId)}${action ? `/${action}` : ''}` : ''}`;
}

export function availableWorkflowTasks(projectId: string, tasks: Task[], workers: Worker[], workflows: DesktopWorkflow[]) {
  const assigned = new Set(workers.filter(worker => worker.projectId === projectId && worker.runtime === 'ollama' && worker.connectionId && worker.status !== 'paused').map(worker => worker.id));
  const occupied = new Set(workflows.filter(workflow => workflow.projectId === projectId && (workflow.stopPending || !terminal.has(workflow.status))).map(workflow => workflow.taskId));
  return tasks.filter(task => task.projectId === projectId && task.workerId && assigned.has(task.workerId) && task.status !== 'running' && !occupied.has(task.id));
}

export interface DesktopWorkflowsViewProps extends Omit<DesktopWorkflowsProps, 'onChange'> {
  workflows: DesktopWorkflow[];
  draft: WorkflowDraft;
  loading: boolean;
  busy: boolean;
  error?: string;
  onDraft: (draft: WorkflowDraft) => void;
  onCreate: () => void;
  onAction: (workflow: DesktopWorkflow, action: WorkflowAction) => void;
  onRefresh: () => void;
}

export function DesktopWorkflowsView({ projectId, workers, tasks, workflows, draft, loading, busy, error = '', onDraft, onCreate, onAction, onRefresh }: DesktopWorkflowsViewProps) {
  const scoped = workflows.filter(workflow => workflow.projectId === projectId);
  const choices = availableWorkflowTasks(projectId, tasks, workers, scoped);
  const selected = choices.some(task => task.id === draft.taskId);
  const disabled = busy || loading || !!error;
  function submit(event: FormEvent) { event.preventDefault(); if (!disabled && selected) onCreate(); }
  return <section className="desktop-workflows desktop-engine-card" aria-label="Build and verify workflows">
    <div className="panel-toolbar"><div><h2>Build &amp; verify</h2><p>Local agents build in their own workspace, check the result and repair observed failures within your limits.</p></div><button className="button button-ghost" type="button" disabled={busy || loading} onClick={onRefresh}><RefreshCw size={14} />Refresh workflows</button></div>
    <p className="field-note"><ShieldCheck size={14} /> Task approvals and each tool permission still need your decision. Passing the recorded checks makes a result ready for your review; it does not accept the product for you.</p>
    <p className="field-note">Building and reviewing files can use additional RAM to retain file and test history. Model memory guidance is available in AI Integration.</p>
    {error && <div className="inline-warning" role="alert"><strong>Workflow status needs attention</strong><p>{error}</p><p>Showing the last observed status. Refresh before starting or continuing work.</p></div>}
    {loading && <Spinner label="Loading workflows" />}
    <form onSubmit={submit} aria-label="Start a build and verify workflow">
      <div className="form-grid">
        <Field label="Task" hint="Choose a task assigned to a connected Ollama agent. Tool availability is checked when the run starts."><select aria-label="Workflow task" value={selected ? draft.taskId : ''} disabled={disabled || !choices.length} onChange={event => onDraft({ ...draft, taskId: event.target.value })}><option value="">Select a task</option>{choices.map(task => { const worker = workers.find(candidate => candidate.id === task.workerId && candidate.projectId === projectId); return <option value={task.id} key={task.id}>{task.title} · {worker?.name ?? 'Local agent'}</option>; })}</select></Field>
        <Field label="Attempt limit" hint="Includes the first attempt. Repairs stop at this limit."><input aria-label="Workflow attempt limit" type="number" min={1} max={5} step={1} value={draft.maxAttempts} disabled={disabled} onChange={event => onDraft({ ...draft, maxAttempts: Number(event.target.value) })} required /></Field>
        <Field label="Time limit in minutes" hint="Waiting for permissions counts toward this workflow’s time budget."><input aria-label="Workflow time limit in minutes" type="number" min={1} max={30} step={1} value={draft.maxDurationMinutes} disabled={disabled} onChange={event => onDraft({ ...draft, maxDurationMinutes: Number(event.target.value) })} required /></Field>
      </div>
      {!choices.length && !loading && <p className="field-note">Create a task and assign a connected, active Ollama agent. Tasks already running or linked to an unfinished workflow are unavailable here.</p>}
      <div className="desktop-engine-actions"><button type="submit" className="button button-primary" disabled={disabled || !selected}><Play size={14} />Start build &amp; verify</button></div>
    </form>
    {!scoped.length && !loading && <p className="desktop-maintenance-empty">No build and verify workflows in this office yet.</p>}
    <div className="desktop-model-updates">{scoped.map(workflow => {
      const worker = workers.find(candidate => candidate.projectId === projectId && candidate.id === workflow.workerId);
      const task = tasks.find(candidate => candidate.projectId === projectId && candidate.id === workflow.taskId);
      const checks = workflow.checks.filter(check => check.attempt <= workflow.attempt);
      return <article key={workflow.id} aria-label={`Workflow for ${task?.title ?? workflow.goal}`}>
        <div className="desktop-model-update-heading"><strong dir="auto">{task?.title ?? workflow.goal}</strong><Badge tone={workflow.stopPending ? 'amber' : workflow.status === 'ready_for_review' ? 'green' : ['blocked', 'failed', 'interrupted'].includes(workflow.status) ? 'red' : workflow.status === 'running' ? 'blue' : 'amber'}>{workflow.stopPending ? 'Stopping run — confirmation pending' : labels[workflow.status]}</Badge></div>
        <p>{worker?.name ?? 'Assigned agent'} · Attempt {workflow.attempt} of {workflow.maxAttempts} · {workflow.maxDurationMinutes} minute limit</p>
        <p role="status" dir="auto">{workflow.detail}</p>
        {workflow.status === 'waiting_approval' && <p>Review the pending proposal or tool request. This panel cannot approve it for you. After reviewing, choose Continue to check whether work can proceed.</p>}
        {workflow.status === 'interrupted' && <p>The app stopped during this workflow. Review its saved state before continuing.</p>}
        {workflow.stopPending && <p>The previous run has not been confirmed stopped. New work for this task stays blocked until its exact run is reconciled.</p>}
        {!workflow.stopPending && workflow.status === 'ready_for_review' && <p>Inspect the actual deliverable and its behavior. The checks below cover only their recorded scope.</p>}
        <dl className="approval-context"><div><dt>Phase</dt><dd>{workflow.phase}</dd></div>{workflow.runId && <div><dt>Current run</dt><dd><code>{workflow.runId}</code></dd></div>}<div><dt>Last update</dt><dd><time dateTime={workflow.updatedAt}>{new Date(workflow.updatedAt).toLocaleString()}</time></dd></div></dl>
        {!!checks.length && <details open={workflow.status === 'ready_for_review' || workflow.status === 'failed'}><summary>Recorded checks ({checks.length})</summary>{checks.map((check, index) => <div className="field-note" key={`${check.runId}-${check.checkedAt}-${index}`}><strong>{check.passed ? 'Passed' : 'Failed'} · {check.scope}</strong><p dir="auto">{check.detail}</p><p>Attempt {check.attempt} · Run <code>{check.runId}</code></p>{check.artifact && <p>Artifact: <code>{check.artifact}</code></p>}{check.sourceHash && <p>Checked source: <code>{check.sourceHash}</code></p>}<time dateTime={check.checkedAt}>{new Date(check.checkedAt).toLocaleString()}</time></div>)}</details>}
        {!checks.length && <p>No verification evidence recorded yet.</p>}
        <div className="desktop-model-update-actions">
          {(workflow.stopPending || resumable.has(workflow.status)) && <button className="button button-primary" type="button" disabled={disabled} onClick={() => onAction(workflow, 'continue')}><Play size={13} />{workflow.stopPending ? 'Check stop status' : workflow.status === 'idle' ? 'Start workflow' : 'Continue'}</button>}
          {!terminal.has(workflow.status) && <button className="button button-ghost" type="button" disabled={disabled} onClick={() => onAction(workflow, 'cancel')}><Square size={13} />Cancel workflow</button>}
          {workflow.status === 'waiting_approval' && <a className="inline-link" href={`#/office/${encodeURIComponent(projectId)}/approvals`}>Review approvals</a>}
          {!workflow.stopPending && workflow.status === 'ready_for_review' && <a className="inline-link" href={`#/office/${encodeURIComponent(projectId)}/results`}><CheckCheck size={13} />Open results</a>}
        </div>
      </article>;
    })}</div>
  </section>;
}

function ProjectWorkflows({ projectId, workers, tasks, onChange }: DesktopWorkflowsProps) {
  const [workflows, setWorkflows] = useState<DesktopWorkflow[]>([]);
  const [draft, setDraft] = useState<WorkflowDraft>({ taskId: '', maxAttempts: 3, maxDurationMinutes: 10 });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const busyRef = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController(); lifetime.current = controller;
    let inFlight = false;
    async function load() {
      if (controller.signal.aborted || inFlight || busyRef.current || document.hidden) return;
      inFlight = true;
      const current = ++generation.current;
      try {
        const result = await api<{ workflows: DesktopWorkflow[] }>(workflowUrl(projectId), { signal: controller.signal });
        if (!controller.signal.aborted && current === generation.current) { setWorkflows(result.workflows.filter(workflow => workflow.projectId === projectId)); setError(''); }
      } catch (cause) { if (!controller.signal.aborted && current === generation.current) setError(cause instanceof Error ? cause.message : 'The workflow status could not be loaded.'); }
      finally { inFlight = false; if (!controller.signal.aborted && current === generation.current) setLoading(false); }
    }
    void load();
    const timer = window.setInterval(() => { void load(); }, 10_000);
    const visible = () => { if (!document.hidden) void load(); };
    document.addEventListener('visibilitychange', visible);
    return () => { controller.abort(); generation.current++; window.clearInterval(timer); document.removeEventListener('visibilitychange', visible); };
  }, [projectId, refresh]);
  async function perform(path: string, body: unknown) {
    if (busyRef.current || lifetime.current?.signal.aborted) return;
    busyRef.current = true; setBusy(true); generation.current++;
    const controller = lifetime.current;
    try {
      await api(path, { ...json('POST', body), ...(controller ? { signal: controller.signal } : {}) });
      if (controller?.signal.aborted) return;
      setError(''); setRefresh(value => value + 1); onChange?.();
    } catch (cause) { if (!controller?.signal.aborted) { setError(cause instanceof Error ? cause.message : 'The workflow action could not be completed. Refresh its status before retrying.'); setRefresh(value => value + 1); } }
    finally { busyRef.current = false; if (!controller?.signal.aborted) { setBusy(false); setLoading(false); } }
  }
  return <DesktopWorkflowsView projectId={projectId} workers={workers} tasks={tasks} workflows={workflows} draft={draft} loading={loading} busy={busy} error={error} onDraft={setDraft} onCreate={() => { void perform(workflowUrl(projectId), draft); }} onAction={(workflow, action) => { void perform(workflowUrl(projectId, workflow.id, action), {}); }} onRefresh={() => { setRefresh(value => value + 1); }} />;
}

/** Keying by office prevents late reads or sends from entering another office's state. */
export function DesktopWorkflows(props: DesktopWorkflowsProps) { return <ProjectWorkflows key={props.projectId} {...props} />; }
