import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, CheckCheck, ChevronRight, Circle, Clock3, FileCheck2, ListTodo, MoreHorizontal, Play, Plus, Search, ShieldCheck, X } from 'lucide-react';
import type { Approval, Task, TaskStatus, Worker } from '@amp/office-contracts';
import { api, json, relativeTime, type Mutate } from '../api';
import { Badge, Empty, Field, Modal } from './ui';
import { AgentAvatar } from './AgentAvatar';

const taskLabels: Record<TaskStatus, string> = { queued: 'Queued', running: 'In progress', needs_approval: 'Needs approval', done: 'Done', failed: 'Needs attention' };
const taskTones: Record<TaskStatus, string> = { queued: 'neutral', running: 'blue', needs_approval: 'amber', done: 'green', failed: 'red' };
const columns: { key: string; title: string; states: TaskStatus[]; icon: typeof Circle }[] = [
  { key: 'queued', title: 'To do', states: ['queued'], icon: Circle },
  { key: 'running', title: 'In progress', states: ['running'], icon: Clock3 },
  { key: 'review', title: 'Review', states: ['needs_approval', 'failed'], icon: ShieldCheck },
  { key: 'done', title: 'Done', states: ['done'], icon: CheckCheck },
];
function TaskDialog({ projectId, task, workers, mutate, busy, onClose, onApprovals, stale, onReload }: { projectId: string; task?: Task; workers: Worker[]; mutate: Mutate; busy: boolean; onClose: () => void; onApprovals: () => void; stale: boolean; onReload: () => void }) {
  const [title, setTitle] = useState(task?.title ?? '');
  const [description, setDescription] = useState(task?.description ?? '');
  const [workerId, setWorkerId] = useState(task?.workerId ?? '');
  const [requiresApproval, setRequiresApproval] = useState(task?.requiresApproval ?? true);
  const [status, setStatus] = useState<TaskStatus>(task?.status ?? 'queued');
  const worker = workers.find(w => w.id === workerId);
  const pendingRunRequest = useRef<string | null>(null);
  const dirty = !!task && (title !== task.title || description !== task.description || workerId !== (task.workerId ?? '') || requiresApproval !== task.requiresApproval || status !== task.status);
  const close = useCallback(onClose, [onClose]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (stale) return;
    await mutate(async () => { await api(task ? `/api/projects/${projectId}/tasks/${task.id}` : `/api/projects/${projectId}/tasks`, json(task ? 'PATCH' : 'POST', { title, description, workerId: workerId || null, requiresApproval, ...(task && status !== task.status ? { status } : {}) })); onClose(); }, task ? 'Task updated' : 'Task added to the office');
  }
  async function run() {
    if (!task || dirty || stale) return;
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
      {stale && <div className="inline-warning">This task changed since you opened it. Review the latest version before saving or running. Loading it discards this draft.<button type="button" className="inline-link" onClick={onReload}>Load latest task <ChevronRight size={13} /></button></div>}
      <Field label="Task title"><input autoFocus required maxLength={200} value={title} onChange={e => setTitle(e.target.value)} placeholder="What needs to be done?" /></Field>
      <Field label="Instructions"><textarea rows={5} maxLength={24000} value={description} onChange={e => setDescription(e.target.value)} placeholder="Describe the task, relevant context, and the result you expect…" /></Field>
      <div className="form-grid"><Field label="Assigned worker"><select value={workerId} onChange={e => setWorkerId(e.target.value)}><option value="">Unassigned</option>{workers.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select></Field>{task && <Field label="Task status"><select value={status} disabled={task.status === 'running'} onChange={e => setStatus(e.target.value as TaskStatus)}>{!(['queued', 'done', 'failed'] as TaskStatus[]).includes(status) && <option value={status}>{taskLabels[status]} · automatic</option>}{(['queued', 'done', 'failed'] as TaskStatus[]).map(key => <option key={key} value={key}>{taskLabels[key]}</option>)}</select></Field>}</div>
      <label className="checkbox-field"><input type="checkbox" checked={requiresApproval} onChange={e => setRequiresApproval(e.target.checked)} /><span><strong>Request approval before running</strong><small>Review the proposed task before a model starts work.</small></span><ShieldCheck size={19} /></label>
      {task && <div className="task-run-section"><div><Play size={18} /><span><strong>Run with {worker?.name ?? 'an assigned worker'}</strong><small>{dirty ? 'Save your changes before running this task.' : worker?.connectionId ? `Uses ${worker.model || 'the worker’s selected model'}. Provider usage charges may apply.` : 'Choose a worker with a connected model to run this task.'}</small></span></div><button type="button" className="button button-soft" disabled={busy || stale || dirty || !worker?.connectionId || task.status === 'running'} onClick={() => { void run(); }}><Play size={14} /> Run task</button></div>}
      <div className="modal-actions"><button type="button" className="button button-ghost" onClick={onClose}>Cancel</button><button className="button button-primary" disabled={busy || stale || !title.trim()}>{task ? 'Save changes' : 'Create task'}</button></div>
    </form>
  </Modal>;
}
export function TaskBoard({ projectId, tasks, workers, mutate, busy, onApprovals, workerFilter: initialFilter, openNewTask = false, onNewTaskHandled }: { projectId: string; tasks: Task[]; workers: Worker[]; mutate: Mutate; busy: boolean; onApprovals: () => void; workerFilter?: string; openNewTask?: boolean; onNewTaskHandled?: () => void }) {
  const [search, setSearch] = useState('');
  const [workerFilter, setWorkerFilter] = useState(initialFilter ?? '');
  const [dialog, setDialog] = useState<Task | 'new' | null>(null);
  useEffect(() => { if (openNewTask) { setDialog('new'); onNewTaskHandled?.(); } }, [openNewTask, onNewTaskHandled]);
  const filtered = tasks.filter(t => (!workerFilter || t.workerId === workerFilter) && `${t.title} ${t.description}`.toLowerCase().includes(search.toLowerCase()));
  const close = useCallback(() => setDialog(null), []);
  return <section className="tasks-panel"><div className="panel-toolbar"><div><h2>Task board</h2><p>Assign, follow progress, and review what your team is working on.</p></div><button className="button button-primary" onClick={() => setDialog('new')}><Plus size={16} /> New task</button></div>
    <div className="filter-bar"><label className="search-field"><Search size={15} /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search this office's tasks…" aria-label="Search tasks" /></label><select value={workerFilter} onChange={e => setWorkerFilter(e.target.value)} aria-label="Filter tasks by worker"><option value="">All workers</option>{workers.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select><span>{filtered.length} tasks</span></div>
    {!tasks.length ? <Empty icon={<ListTodo size={28} />} title="No tasks yet" action={<button className="button button-primary" onClick={() => setDialog('new')}><Plus size={15} /> Create the first task</button>}>Turn your project goal into focused tasks and give each one a teammate.</Empty> : <div className="kanban-board">{columns.map(column => {
      const items = filtered.filter(t => column.states.includes(t.status));
      return <div className={`kanban-column column-${column.key}`} key={column.key}><div className="kanban-heading"><column.icon size={15} /><h3>{column.title}</h3><span>{items.length}</span><button className="icon-button" aria-label={`Add task to ${column.title}`} onClick={() => setDialog('new')}><Plus size={15} /></button></div><div className="kanban-items">{items.map(task => { const worker = workers.find(w => w.id === task.workerId); return <button className="task-card" key={task.id} onClick={() => setDialog(task)}><div className="task-card-top"><Badge tone={taskTones[task.status]}>{taskLabels[task.status]}</Badge><MoreHorizontal size={16} /></div><h4>{task.title}</h4>{task.description && <p>{task.description}</p>}<div className="task-card-bottom">{worker ? <span><AgentAvatar name={worker.name} color={worker.color} avatar={worker.avatar} size={24} />{worker.name}</span> : <span className="muted">Unassigned</span>}{task.requiresApproval && <ShieldCheck size={14} aria-label="Approval required" />}</div></button>; })}{!items.length && <div className="kanban-empty">No tasks here yet</div>}</div></div>;
    })}</div>}
    {dialog && <TaskDialog key={dialog === 'new' ? 'new-task' : `${dialog.id}-${dialog.updatedAt}`} projectId={projectId} {...(dialog !== 'new' ? { task: dialog } : {})} workers={workers} mutate={mutate} busy={busy} onClose={close} onApprovals={onApprovals} stale={dialog !== 'new' && (() => { const current = tasks.find(t => t.id === dialog.id); return !current || current.updatedAt !== dialog.updatedAt || current.title !== dialog.title || current.description !== dialog.description || current.workerId !== dialog.workerId || current.requiresApproval !== dialog.requiresApproval || current.status !== dialog.status; })()} onReload={() => { if (dialog !== 'new') setDialog(tasks.find(t => t.id === dialog.id) ?? null); }} />}
  </section>;
}
export function ApprovalsPanel({ projectId, approvals, workers, mutate, busy, onTasks }: { projectId: string; approvals: Approval[]; workers: Worker[]; mutate: Mutate; busy: boolean; onTasks: () => void }) {
  const [filter, setFilter] = useState<'pending' | 'resolved'>('pending');
  const pending = approvals.filter(a => a.status === 'pending');
  const items = approvals.filter(a => filter === 'pending' ? a.status === 'pending' : a.status !== 'pending');
  function decide(approval: Approval, decision: 'approved' | 'rejected') { void mutate(async () => { await api(`/api/projects/${projectId}/approvals/${approval.id}/decision`, json('POST', { decision })); }, decision === 'approved' ? 'Task approved. It is ready to run from Tasks.' : 'Proposal rejected'); }
  return <section className="approvals-panel"><div className="panel-toolbar"><div><h2>Approvals</h2><p>Review a proposal before your team moves forward.</p></div><Badge tone={pending.length ? 'amber' : 'green'} dot>{pending.length} awaiting review</Badge></div>
    <div className="segmented-tabs"><button className={filter === 'pending' ? 'active' : ''} onClick={() => setFilter('pending')}>Pending <span>{pending.length}</span></button><button className={filter === 'resolved' ? 'active' : ''} onClick={() => setFilter('resolved')}>Reviewed <span>{approvals.length - pending.length}</span></button></div>
    {!items.length ? <Empty icon={<FileCheck2 size={29} />} title={filter === 'pending' ? "No pending approvals" : 'No reviewed proposals yet.'}>{filter === 'pending' ? 'New task proposals that need your approval will appear here.' : 'Your approval history stays with this office.'}</Empty> : <div className="approval-list">{items.map(approval => { const worker = workers.find(w => w.id === approval.workerId); return <article className="approval-card" key={approval.id}><div className="approval-card-header"><div className="approval-author">{worker ? <AgentAvatar name={worker.name} color={worker.color} avatar={worker.avatar} size={40} /> : <span className="approval-icon"><ShieldCheck size={20} /></span>}<div><strong>{worker?.name ?? 'Office task'}</strong><span>{relativeTime(approval.createdAt)}</span></div></div><Badge tone={approval.status === 'pending' ? 'amber' : approval.status === 'approved' ? 'green' : 'neutral'}>{approval.status === 'pending' ? 'Needs your approval' : approval.status === 'approved' ? 'Approved' : 'Rejected'}</Badge></div><h3>{approval.title}</h3><p className="approval-description" dir="auto">{approval.description}</p><div className="approval-footer">{approval.status === 'pending' ? <><span><ShieldCheck size={14} /> Review this exact task before allowing it to run.</span><div><button className="button button-ghost" disabled={busy} onClick={() => decide(approval, 'rejected')}><X size={15} /> Reject</button><button className="button button-primary" disabled={busy} onClick={() => decide(approval, 'approved')}><Check size={15} /> Approve task</button></div></> : <><span>Reviewed {approval.decidedAt ? relativeTime(approval.decidedAt) : ''}</span>{approval.status === 'approved' && <button className="inline-link" onClick={onTasks}>Go to task board <ChevronRight size={14} /></button>}</>}</div></article>; })}</div>}
  </section>;
}
