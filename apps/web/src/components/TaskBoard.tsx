import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, CheckCheck, ChevronRight, Circle, Clock3, FileCheck2, ListTodo, MoreHorizontal, Play, Plus, Search, ShieldCheck, X } from 'lucide-react';
import type { Approval, Run, Task, TaskPatchRequest, TaskStatus, Worker } from '@amp/office-contracts';
import { api, json, providerLabels, relativeTime, RequestError, runtimeLabels, type Mutate } from '../api';
import { Badge, Empty, Field, Modal } from './ui';
import { AgentAvatar } from './AgentAvatar';
import { assistedTestNotice } from '../external-test';

const taskLabels: Record<TaskStatus, string> = { queued: 'Queued', running: 'In progress', needs_approval: 'Needs approval', done: 'Done', failed: 'Needs attention' };
const taskTones: Record<TaskStatus, string> = { queued: 'neutral', running: 'blue', needs_approval: 'amber', done: 'green', failed: 'red' };
type TaskColumn = 'queued' | 'running' | 'review' | 'done';
export interface TaskPresentation { columnKey: TaskColumn; label: string; tone: string; }
/** Build outcomes and owner acceptance remain separate from response completion. */
export function taskPresentation(task: Task): TaskPresentation {
  const build = task.buildWorkflow;
  if (!build) return { columnKey: task.status === 'needs_approval' || task.status === 'failed' ? 'review' : task.status === 'done' ? 'done' : task.status, label: taskLabels[task.status], tone: taskTones[task.status] };
  if (build.stopPending) return { columnKey: 'review', label: 'Stop not confirmed', tone: 'amber' };
  if (build.definitionChanged) return { columnKey: 'review', label: 'Task changed · rebuild needed', tone: 'amber' };
  if (build.status === 'running') return { columnKey: 'running', label: 'Build in progress', tone: 'blue' };
  if (build.status === 'idle') return { columnKey: 'queued', label: 'Build ready to start', tone: 'neutral' };
  if (build.status === 'waiting_approval') return { columnKey: 'review', label: 'Build needs approval', tone: 'amber' };
  if (build.status === 'blocked') return { columnKey: 'review', label: 'Build blocked', tone: 'red' };
  if (build.status === 'failed') return { columnKey: 'review', label: 'Build failed', tone: 'red' };
  if (build.status === 'interrupted') return { columnKey: 'review', label: 'Build interrupted', tone: 'amber' };
  if (build.status === 'cancelled') return { columnKey: 'review', label: 'Build cancelled', tone: 'neutral' };
  if (build.status === 'ready_for_review' && build.resultStatus === 'accepted') return { columnKey: 'done', label: 'Accepted', tone: 'green' };
  if (build.resultStatus === 'changes_requested') return { columnKey: 'review', label: 'Changes requested', tone: 'amber' };
  if (build.status === 'ready_for_review') return { columnKey: 'review', label: build.resultStatus === null ? 'Checks passed · result missing' : build.resultStatus === 'draft' ? 'Draft result · review needed' : 'Checks passed · review result', tone: 'amber' };
  return { columnKey: 'review', label: 'Build status unavailable', tone: 'amber' };
}
const columns: { key: TaskColumn; title: string; icon: typeof Circle }[] = [
  { key: 'queued', title: 'To do', icon: Circle },
  { key: 'running', title: 'In progress', icon: Clock3 },
  { key: 'review', title: 'Review', icon: ShieldCheck },
  { key: 'done', title: 'Done', icon: CheckCheck },
];
export function TaskDialog({ projectId, task, workers, runs = [], initialWorkerId = '', externalTestMode = false, mutate, busy, onClose, onApprovals, stale, onReload }: { projectId: string; task?: Task; workers: Worker[]; runs?: Run[]; initialWorkerId?: string; externalTestMode?: boolean; mutate: Mutate; busy: boolean; onClose: () => void; onApprovals: () => void; stale: boolean; onReload: () => void }) {
  const availableWorkers = workers.filter(worker => worker.projectId === projectId);
  const [title, setTitle] = useState(task?.title ?? '');
  const [description, setDescription] = useState(task?.description ?? '');
  const [workerId, setWorkerId] = useState(task ? task.workerId ?? '' : availableWorkers.some(worker => worker.id === initialWorkerId) ? initialWorkerId : '');
  const [requiresApproval, setRequiresApproval] = useState(task?.requiresApproval ?? true);
  const [status, setStatus] = useState<TaskStatus>(task?.status ?? 'queued');
  const [saveConflict, setSaveConflict] = useState(false);
  const draftStale = stale || saveConflict;
  const worker = availableWorkers.find(w => w.id === workerId);
  const descriptionTooLarge = new TextEncoder().encode(description).length > 32_000;
  const missingWorker = !!workerId && !worker;
  const running = task?.status === 'running';
  const waitingForApproval = task?.status === 'needs_approval';
  const activeWorkerRun = runs.some(run => run.projectId === projectId && run.workerId === workerId && ['starting', 'running'].includes(run.status));
  const workerUnavailable = worker?.status === 'paused' || worker?.status === 'working' || activeWorkerRun;
  const readyToRun = !!worker?.connectionId && !!worker.model.trim() && !workerUnavailable;
  const pendingRunRequest = useRef<string | null>(null);
  const dirty = !!task && (title !== task.title || description !== task.description || workerId !== (task.workerId ?? '') || requiresApproval !== task.requiresApproval || status !== task.status);
  const close = useCallback(onClose, [onClose]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (draftStale || running || descriptionTooLarge || missingWorker || task && !dirty) return;
    const payload: TaskPatchRequest = { title, description, workerId: workerId || null, requiresApproval, ...(task ? { expectedUpdatedAt: task.updatedAt } : {}), ...(task && status !== task.status && (status === 'queued' || status === 'done' || status === 'failed') ? { status } : {}) };
    await mutate(async () => {
      try { await api(task ? `/api/projects/${projectId}/tasks/${task.id}` : `/api/projects/${projectId}/tasks`, json(task ? 'PATCH' : 'POST', payload)); }
      catch (error) { if (task && error instanceof RequestError && error.status === 409) setSaveConflict(true); throw error; }
      onClose();
    }, task ? 'Task updated' : 'Task added to the office');
  }
  async function run() {
    if (externalTestMode || !task || dirty || draftStale || running || waitingForApproval || !readyToRun) return;
    pendingRunRequest.current ??= crypto.randomUUID();
    const requestId = pendingRunRequest.current;
    await mutate(async () => {
      const result = await api<{ approval?: Approval }>(`/api/projects/${projectId}/tasks/${task.id}/run`, json('POST', { requestId, expectedUpdatedAt: task.updatedAt }));
      pendingRunRequest.current = null;
      onClose();
      if (result.approval) onApprovals();
    });
  }
  return <Modal title={task ? 'Task details' : 'Create a task'} subtitle="Keep work clear, scoped, and assigned to the right teammate." onClose={close}>
    <form className="dialog-form" onSubmit={e => { void submit(e); }}>
      {draftStale && <div className="inline-warning" role="alert">This task changed since you opened it. Your draft is still here and has not been saved. Review the latest version before saving or running. Loading it discards this draft.<button type="button" className="inline-link" onClick={onReload}>Load latest task <ChevronRight size={13} /></button></div>}
      {externalTestMode && <div className="field-note external-test-notice">{assistedTestNotice}</div>}
      {task?.buildWorkflow && <div className="field-note"><strong>Build workflow: {taskPresentation(task).label}.</strong> The response task status below is separate from build checks and result acceptance. Review the build workflow and its saved result before starting another run.</div>}
      {running && <div className="field-note">This task is running. You can review its instructions here; editing is available after the run finishes.</div>}
      <Field label="Task title"><input autoFocus required disabled={running} maxLength={240} value={title} onChange={e => setTitle(e.target.value)} placeholder="What needs to be done?" /></Field>
      <Field label="Instructions"><textarea rows={5} disabled={running} maxLength={32000} value={description} onChange={e => setDescription(e.target.value)} placeholder="Describe the task, relevant context, and the result you expect…" /></Field>
      {descriptionTooLarge && <div className="inline-warning" role="alert">These instructions are too long. Shorten them before saving the task.</div>}{missingWorker && <div className="inline-warning" role="alert">The assigned agent is no longer available in this office. Choose another agent before saving.</div>}
      <div className="form-grid"><Field label="Assigned worker"><select value={workerId} disabled={running} onChange={e => setWorkerId(e.target.value)}><option value="">Unassigned</option>{availableWorkers.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select></Field>{task && <Field label="Task status"><select value={status} disabled={running} onChange={e => setStatus(e.target.value as TaskStatus)}>{!(['queued', 'done', 'failed'] as TaskStatus[]).includes(status) && <option value={status}>{taskLabels[status]} · automatic</option>}{(['queued', 'done', 'failed'] as TaskStatus[]).map(key => <option key={key} value={key}>{taskLabels[key]}</option>)}</select></Field>}</div>
      <label className="checkbox-field"><input type="checkbox" checked={requiresApproval} disabled={running} onChange={e => setRequiresApproval(e.target.checked)} /><span><strong>Request approval before running</strong><small>Review the proposed task before a model starts work.</small></span><ShieldCheck size={19} /></label>
      {task && <div className="task-run-section"><div><Play size={18} /><span><strong>{waitingForApproval ? 'Waiting for your approval' : `Run with ${worker?.name ?? 'an assigned worker'}`}</strong><small>{dirty ? 'Save your changes before running. A changed task needs a new approval.' : externalTestMode && !waitingForApproval ? 'Run this task from the connected ChatGPT conversation. The website does not start a provider run.' : waitingForApproval ? 'Review the recorded proposal. Approval makes the task ready for a separate Run action.' : worker?.status === 'paused' ? 'Resume this worker before starting new work.' : workerUnavailable ? 'This worker already has an active run. Wait for it to finish before starting another task.' : readyToRun ? `Uses ${worker.model}. Provider usage charges may apply.` : 'Choose an available worker with a connected provider and model.'}</small></span></div>{waitingForApproval ? <button type="button" className="button button-soft" disabled={busy || draftStale || dirty} onClick={() => { onClose(); onApprovals(); }}><ShieldCheck size={14} /> Review approval</button> : <button type="button" className={externalTestMode ? 'button button-soft external-test-run-button' : 'button button-soft'} disabled={externalTestMode || busy || draftStale || dirty || !readyToRun || running} onClick={() => { void run(); }}><Play size={14} /> {externalTestMode ? 'Run from connected ChatGPT chat' : 'Run task'}</button>}</div>}
      <div className="modal-actions"><button type="button" className="button button-ghost" onClick={onClose}>Cancel</button><button className="button button-primary" disabled={busy || draftStale || running || descriptionTooLarge || missingWorker || !!task && !dirty || !title.trim()}>{task ? 'Save changes' : 'Create task'}</button></div>
    </form>
  </Modal>;
}
export function TaskBoard({ projectId, tasks, workers, runs = [], mutate, busy, onApprovals, workerFilter: initialFilter, openNewTask = false, onNewTaskHandled, initialTaskId, onInitialTaskHandled, externalTestMode = false }: { projectId: string; tasks: Task[]; workers: Worker[]; runs?: Run[]; mutate: Mutate; busy: boolean; onApprovals: () => void; workerFilter?: string; openNewTask?: boolean; onNewTaskHandled?: () => void; initialTaskId?: string | null; onInitialTaskHandled?: () => void; externalTestMode?: boolean }) {
  const [search, setSearch] = useState('');
  const [workerFilter, setWorkerFilter] = useState(initialFilter ?? '');
  const [dialog, setDialog] = useState<Task | 'new' | null>(null);
  const [dialogRevision, setDialogRevision] = useState(0);
  const dialogRef = useRef(dialog); dialogRef.current = dialog;
  const [externalTask, setExternalTask] = useState<Task | null>(null);
  const [taskLoadError, setTaskLoadError] = useState('');
  const [taskLoading, setTaskLoading] = useState(false);
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const handledTaskRef = useRef(onInitialTaskHandled);
  handledTaskRef.current = onInitialTaskHandled;
  useEffect(() => {
    if (!initialTaskId) return;
    const current = tasksRef.current.find(task => task.id === initialTaskId && task.projectId === projectId);
    if (current) { setDialog(current); setTaskLoadError(''); setTaskLoading(false); handledTaskRef.current?.(); return; }
    const controller = new AbortController();
    setTaskLoading(true); setTaskLoadError('');
    void api<{ task: Task }>(`/api/projects/${projectId}/tasks/${initialTaskId}`, { signal: controller.signal }).then(({ task }) => {
      if (controller.signal.aborted) return;
      if (task.projectId !== projectId) throw new Error('This task does not belong to this office.');
      setExternalTask(task); setDialog(task); setTaskLoading(false); handledTaskRef.current?.();
    }).catch(error => { if (!controller.signal.aborted) { setTaskLoadError(error instanceof Error ? error.message : 'This task could not be opened.'); setTaskLoading(false); handledTaskRef.current?.(); } }).finally(() => { if (!controller.signal.aborted) setTaskLoading(false); });
    return () => controller.abort();
  }, [projectId, initialTaskId]);
  const dialogId = dialog && dialog !== 'new' ? dialog.id : null;
  const taskInList = dialogId ? tasks.some(task => task.id === dialogId) : false;
  useEffect(() => {
    if (!dialogId || taskInList) return;
    const controller = new AbortController();
    let inFlight = false;
    async function load() {
      if (inFlight || document.hidden) return;
      inFlight = true;
      try {
        const result = await api<{ task: Task }>(`/api/projects/${projectId}/tasks/${dialogId}`, { signal: controller.signal });
        if (!controller.signal.aborted && result.task.projectId === projectId) { setExternalTask(result.task); setTaskLoadError(''); }
      } catch (error) { if (!controller.signal.aborted) setTaskLoadError(error instanceof Error ? error.message : 'The open task could not refresh.'); }
      finally { inFlight = false; }
    }
    void load();
    const timer = window.setInterval(() => { void load(); }, 5_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [projectId, dialogId, taskInList]);
  const listedDialogTask = dialogId ? tasks.find(task => task.id === dialogId) ?? null : null;
  const currentDialogTask = externalTask?.id === dialogId && (!listedDialogTask || Date.parse(externalTask.updatedAt) > Date.parse(listedDialogTask.updatedAt)) ? externalTask : listedDialogTask;
  useEffect(() => { if (openNewTask) { setDialog('new'); onNewTaskHandled?.(); } }, [openNewTask, onNewTaskHandled]);
  const filtered = tasks.filter(t => t.projectId === projectId && (!workerFilter || t.workerId === workerFilter) && `${t.title} ${t.description}`.toLowerCase().includes(search.toLowerCase()));
  const close = useCallback(() => setDialog(null), []);
  async function reloadDialog() {
    if (!dialog || dialog === 'new') return;
    const opened = dialog;
    try {
      const { task } = await api<{ task: Task }>(`/api/projects/${projectId}/tasks/${opened.id}`);
      if (dialogRef.current !== opened) return;
      if (task.projectId !== projectId || task.id !== opened.id) throw new Error('This task does not belong to this office.');
      setExternalTask(task); setDialog(task); setDialogRevision(current => current + 1); setTaskLoadError('');
    } catch (error) { if (dialogRef.current === opened) setTaskLoadError(error instanceof Error ? error.message : 'The latest task could not be loaded. Your draft is still open.'); }
  }
  return <section className="tasks-panel"><div className="panel-toolbar"><div><h2>Task board</h2><p>Assign, follow progress, and review what your team is working on.</p></div><button className="button button-primary" onClick={() => setDialog('new')}><Plus size={16} /> New task</button></div>
    {taskLoading && <div className="field-note" role="status">Opening the requested task…</div>}{taskLoadError && <div className="inline-warning" role="alert">{taskLoadError}</div>}
    <div className="filter-bar"><label className="search-field"><Search size={15} /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search this office's tasks…" aria-label="Search tasks" /></label><select value={workerFilter} onChange={e => setWorkerFilter(e.target.value)} aria-label="Filter tasks by worker"><option value="">All workers</option>{workers.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select><span>{filtered.length} tasks</span></div>
    <p className="page-scope-note">{tasks.some(task => task.projectId === projectId && task.buildWorkflow) ? 'Build tasks stay in Review until their exact result is accepted in Results. Failed builds and unconfirmed stops need attention even when the agent response is complete. Other tasks use response status; Done alone does not verify product functionality.' : 'Done records that the agent delivered a response. Review and accept the actual product in Results; this status alone does not verify its functionality.'}</p>
    {!tasks.length ? <Empty icon={<ListTodo size={28} />} title="No tasks yet" action={<button className="button button-primary" onClick={() => setDialog('new')}><Plus size={15} /> Create the first task</button>}>Turn your project goal into focused tasks and give each one a teammate.</Empty> : <div className="kanban-board">{columns.map(column => {
      const items = filtered.filter(task => taskPresentation(task).columnKey === column.key);
      return <div className={`kanban-column column-${column.key}`} key={column.key}><div className="kanban-heading"><column.icon size={15} /><h3>{column.title}</h3><span>{items.length}</span><button className="icon-button" aria-label={`Add task to ${column.title}`} onClick={() => setDialog('new')}><Plus size={15} /></button></div><div className="kanban-items">{items.map(task => { const worker = workers.find(w => w.projectId === projectId && w.id === task.workerId); const presentation = taskPresentation(task); return <button className="task-card" key={task.id} onClick={() => setDialog(task)}><div className="task-card-top"><Badge tone={presentation.tone}>{presentation.label}</Badge><MoreHorizontal size={16} /></div><h4>{task.title}</h4>{task.description && <p>{task.description}</p>}<div className="task-card-bottom">{worker ? <span><AgentAvatar name={worker.name} color={worker.color} avatar={worker.avatar} size={24} />{worker.name}</span> : <span className="muted">Unassigned</span>}{task.requiresApproval && <ShieldCheck size={14} aria-label={task.buildWorkflow ? 'Task approval policy enabled' : 'Approval required'} />}</div></button>; })}{!items.length && <div className="kanban-empty">No tasks here yet</div>}</div></div>;
    })}</div>}
    {dialog && <TaskDialog key={dialog === 'new' ? 'new-task' : `${dialog.id}-${dialog.updatedAt}-${dialogRevision}`} projectId={projectId} {...(dialog !== 'new' ? { task: dialog } : {})} initialWorkerId={workerFilter} workers={workers} runs={runs} externalTestMode={externalTestMode} mutate={mutate} busy={busy} onClose={close} onApprovals={onApprovals} stale={dialog !== 'new' && (() => { const current = currentDialogTask; return !current || current.updatedAt !== dialog.updatedAt || current.title !== dialog.title || current.description !== dialog.description || current.workerId !== dialog.workerId || current.requiresApproval !== dialog.requiresApproval || current.status !== dialog.status; })()} onReload={() => { void reloadDialog(); }} />}
  </section>;
}
export function approvalProposal(approval: Approval) {
  const snapshot = /\n\nWorker: ([^\n]*)\nProvider: ([^\n]*)\nModel: ([^\n]*)\nRuntime: ([^\n]*)$/.exec(approval.description);
  return { reason: snapshot ? approval.description.slice(0, snapshot.index) : approval.description, worker: snapshot?.[1] ?? '', provider: snapshot?.[2] ?? '', model: snapshot?.[3] ?? '', runtime: snapshot?.[4] ?? '' };
}

export function ApprovalCard({ approval, worker, task, busy, stale, onDecide, onRefresh, onOpenTask }: { approval: Approval; worker: Worker | undefined; task: Task | undefined; busy: boolean; stale: boolean; onDecide: (decision: 'approved' | 'rejected') => void; onRefresh: () => void; onOpenTask: () => void }) {
  const proposal = approvalProposal(approval);
  const provider = providerLabels[proposal.provider as keyof typeof providerLabels] ?? proposal.provider;
  const runtime = runtimeLabels[proposal.runtime as keyof typeof runtimeLabels] ?? proposal.runtime;
  const approvedLabel = task?.status === 'running' ? 'Approved · task running' : task?.status === 'done' ? 'Approved · task done' : task?.status === 'failed' ? 'Approved · task needs attention' : task?.status === 'needs_approval' ? 'Approved · earlier proposal' : task?.status === 'queued' ? 'Approved · ready to run' : 'Approved';
  return <article className="approval-card">
    <div className="approval-card-header"><div className="approval-author">{worker ? <AgentAvatar name={worker.name} color={worker.color} avatar={worker.avatar} size={40} /> : <span className="approval-icon"><ShieldCheck size={20} /></span>}<div><strong>{proposal.worker || worker?.name || 'Office task'}</strong><span title={new Date(approval.createdAt).toLocaleString()}>Requested {relativeTime(approval.createdAt)}</span></div></div><Badge tone={approval.status === 'pending' ? 'amber' : approval.status === 'approved' ? 'green' : 'neutral'}>{approval.status === 'pending' ? 'Needs your approval' : approval.status === 'approved' ? approvedLabel : 'Rejected'}</Badge></div>
    <h3>{approval.title}</h3>
    {approval.status === 'pending' && <div className="approval-waiting"><ShieldCheck size={16} /><div><strong>Waiting for you</strong><p>Approve this task proposal before an agent can start it. No provider run has started for this proposal.</p></div></div>}
    <p className="approval-description" dir="auto">{proposal.reason || 'No additional task instructions were supplied.'}</p>
    <dl className="approval-context"><div><dt>Action</dt><dd>Run the task shown above</dd></div><div><dt>Assigned agent</dt><dd>{proposal.worker || worker?.name || 'Not assigned'}</dd></div>{provider && <div><dt>Provider</dt><dd>{provider}</dd></div>}{proposal.model && <div><dt>Model</dt><dd>{proposal.model}</dd></div>}{runtime && <div><dt>Runtime</dt><dd>{runtime}</dd></div>}<div><dt>Requested</dt><dd>{new Date(approval.createdAt).toLocaleString()}</dd></div></dl>
    <div className="approval-scope"><ShieldCheck size={14} /><p>This run can use this office’s shared memory and files plus this agent’s own conversation. Other agents’ private chats are excluded. Provider permissions remain separate.</p></div>
    {stale && <div className="inline-warning">This proposal changed or was resolved. Update the proposal to review the current task and context before approving.</div>}
    <div className="approval-footer">{approval.status === 'pending' ? <><div className="approval-secondary-actions"><button className="inline-link" disabled={busy} onClick={onOpenTask}>View task <ChevronRight size={13} /></button><button className="text-button" disabled={busy} onClick={onRefresh}>Update proposal</button></div><div><button className="button button-ghost" disabled={busy} onClick={() => onDecide('rejected')}><X size={15} /> Reject</button><button className="button button-primary" disabled={busy || stale} onClick={() => onDecide('approved')}><Check size={15} /> Approve task</button></div></> : <><span>Reviewed {approval.decidedAt ? relativeTime(approval.decidedAt) : ''}</span><button className="inline-link" onClick={onOpenTask}>{approval.status === 'approved' && task?.status === 'queued' ? 'Open task to run' : 'Open task'} <ChevronRight size={14} /></button></>}</div>
  </article>;
}

export function ApprovalsPanel({ projectId, approvals, workers, tasks = [], runs = [], mutate, busy, onTasks, onOpenTask }: { projectId: string; approvals: Approval[]; workers: Worker[]; tasks?: Task[]; runs?: Run[]; mutate: Mutate; busy: boolean; onTasks: () => void; onOpenTask?: (taskId: string) => void }) {
  const [filter, setFilter] = useState<'pending' | 'resolved'>('pending');
  const [staleApprovals, setStaleApprovals] = useState<Set<string>>(new Set());
  const scoped = approvals.filter(approval => approval.projectId === projectId);
  const pending = scoped.filter(approval => approval.status === 'pending');
  const items = scoped.filter(approval => filter === 'pending' ? approval.status === 'pending' : approval.status !== 'pending');
  async function decide(approval: Approval, decision: 'approved' | 'rejected') {
    const succeeded = await mutate(async () => {
      try { await api(`/api/projects/${projectId}/approvals/${approval.id}/decision`, json('POST', { decision })); }
      catch (error) { if (decision === 'approved' && error instanceof RequestError && error.status === 409) setStaleApprovals(current => new Set([...current, approval.id])); throw error; }
    }, decision === 'approved' ? 'Task approved. Open the task and choose Run when ready.' : 'Proposal rejected');
    if (succeeded && decision === 'approved') setFilter('resolved');
  }
  async function refresh(approval: Approval) {
    await mutate(async () => { await api(`/api/projects/${projectId}/approvals/${approval.id}/refresh`, json('POST')); setStaleApprovals(current => { const next = new Set(current); next.delete(approval.id); return next; }); }, 'Current proposal is ready to review. No provider run was started.');
  }
  const activeRuns = runs.filter(run => run.projectId === projectId && ['starting', 'running'].includes(run.status));
  return <section className="approvals-panel"><div className="panel-toolbar"><div><h2>Task approvals</h2><p>Your approval makes a task ready for a separate Run action. It does not start the model.</p></div><Badge tone={pending.length ? 'amber' : 'green'} dot>{pending.length} awaiting you</Badge></div>
    <div className="approval-explanation"><ShieldCheck size={16} /><p>These are office task decisions. {activeRuns.length > 0 ? `${activeRuns.length} provider ${activeRuns.length === 1 ? 'run is' : 'runs are'} active in this office; any provider-native action is shown with its agent.` : 'Provider-native actions, if requested during a run, are shown with that agent.'}</p></div>
    <div className="segmented-tabs"><button className={filter === 'pending' ? 'active' : ''} onClick={() => setFilter('pending')}>Pending <span>{pending.length}</span></button><button className={filter === 'resolved' ? 'active' : ''} onClick={() => setFilter('resolved')}>Reviewed <span>{scoped.length - pending.length}</span></button></div>
    {!items.length ? <Empty icon={<FileCheck2 size={29} />} title={filter === 'pending' ? 'No pending approvals' : 'No reviewed proposals yet'}>{filter === 'pending' ? 'Task proposals waiting for your decision will appear here.' : 'Your approval history stays with this office.'}</Empty> : <div className="approval-list">{items.map(approval => <ApprovalCard key={approval.id} approval={approval} worker={workers.find(worker => worker.projectId === projectId && worker.id === approval.workerId)} task={tasks.find(task => task.projectId === projectId && task.id === approval.taskId)} busy={busy} stale={staleApprovals.has(approval.id)} onDecide={decision => { void decide(approval, decision); }} onRefresh={() => { void refresh(approval); }} onOpenTask={() => onOpenTask ? onOpenTask(approval.taskId) : onTasks()} />)}</div>}
  </section>;
}
