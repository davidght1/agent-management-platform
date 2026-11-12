import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Activity, ArrowUpRight, BarChart3, CalendarDays, CheckCheck, ChevronRight, Clock3, FileText, Play, Plus, Search, ShieldCheck, Users } from 'lucide-react';
import type { Approval, ProjectDetail, Run, Task, TaskStatus, Worker } from '@amp/office-contracts';
import { officeAlerts } from '../attention';
import { api, json, relativeTime, workerStatusLabels, type Mutate } from '../api';
import { AgentAvatar } from './AgentAvatar';
import { Badge, Empty, Field, Modal } from './ui';

export interface OfficeActivityProps {
  detail: ProjectDetail;
  onOpenWorker: (workerId: string) => void;
  onApprovals: () => void;
}
export interface OfficeReportsProps {
  detail: ProjectDetail;
  onOpenResult: (workerId: string) => void;
  onBriefing: () => void;
  onOpenWorker: (workerId: string) => void;
  busy: boolean;
}
export interface OfficeMeetingsProps {
  detail: ProjectDetail;
  mutate: Mutate;
  busy: boolean;
  onOpenTask: (taskId: string) => void;
  onApprovals: () => void;
}

function scope(detail: ProjectDetail) {
  const projectId = detail.project.id;
  const workers = detail.workers.filter(worker => worker.projectId === projectId);
  const byWorker = new Map(workers.map(worker => [worker.id, worker]));
  return {
    workers,
    byWorker,
    tasks: detail.tasks.filter(task => task.projectId === projectId),
    runs: detail.runs.filter(run => run.projectId === projectId && byWorker.has(run.workerId)),
    events: detail.activity.filter(event => event.projectId === projectId),
  };
}

function dateText(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Date unavailable';
}
const runLabels: Record<Run['status'], string> = { starting: 'Starting', running: 'Running', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled' };
const taskLabels: Record<TaskStatus, string> = { queued: 'Queued', running: 'In progress', needs_approval: 'Needs approval', done: 'Done', failed: 'Needs attention' };
const meetingLabels: Record<TaskStatus, string> = { queued: 'Planned', running: 'Preparing brief', needs_approval: 'Awaiting approval', done: 'Briefing ready', failed: 'Needs attention' };
function stateTone(status: string): string {
  return ['done', 'completed'].includes(status) ? 'green' : status === 'failed' ? 'red' : status === 'needs_approval' ? 'amber' : ['running', 'starting'].includes(status) ? 'blue' : 'neutral';
}
function family(kind: string): string {
  if (kind.startsWith('worker.')) return 'agent';
  if (kind.startsWith('file.') || kind.startsWith('memory.')) return 'knowledge';
  return kind.split('.')[0] ?? 'office';
}

export function OfficeActivity({ detail, onOpenWorker, onApprovals }: OfficeActivityProps) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('all');
  const [agent, setAgent] = useState('all');
  const [period, setPeriod] = useState('all');
  const { workers, byWorker, events } = scope(detail);
  const alerts = officeAlerts(detail);
  const normalized = query.trim().toLocaleLowerCase();
  const since = period === 'day' ? Date.now() - 86_400_000 : period === 'week' ? Date.now() - 7 * 86_400_000 : -Infinity;
  const filtered = events.filter(event =>
    (kind === 'all' || family(event.kind) === kind) &&
    (agent === 'all' || (agent === 'office' ? event.workerId === null : event.workerId === agent)) &&
    (period === 'all' || Date.parse(event.createdAt) >= since) &&
    (!normalized || `${event.title} ${event.detail} ${event.kind} ${byWorker.get(event.workerId ?? '')?.name ?? 'Office'}`.toLocaleLowerCase().includes(normalized)),
  );
  return <section className="work-page activity-page">
    <div className="page-heading"><div><h2>Activity</h2><p>Recorded work, updates, and decisions in {detail.project.name}.</p></div><Badge>{events.length} recent events</Badge></div>
    {alerts.length > 0 && <section className="activity-notices" aria-label="Office notices"><div className="report-section-heading"><h3>Needs attention</h3><span>{alerts.length}</span></div>{alerts.map(alert => <article className={`activity-notice is-${alert.kind.replace('_', '-')}`} key={alert.key}>
      <span className="activity-notice-icon">{alert.kind === 'approval' ? <ShieldCheck size={17} /> : <Activity size={17} />}</span><div><strong>{alert.title}</strong><span>{alert.workerName}</span><p dir="auto">{alert.detail}</p></div>
      <button className="button button-small button-ghost" onClick={() => { if (alert.kind === 'approval') onApprovals(); else if (alert.workerId) onOpenWorker(alert.workerId); }}>{alert.kind === 'approval' ? 'Review approvals' : 'Open agent'}<ChevronRight size={14} /></button>
    </article>)}</section>}
    <div className="page-filter-bar"><label className="search-field"><Search size={15} /><input aria-label="Search office activity" placeholder="Search activity…" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <select aria-label="Filter activity by event type" value={kind} onChange={event => setKind(event.target.value)}><option value="all">All events</option><option value="run">Runs</option><option value="task">Tasks</option><option value="approval">Approvals</option><option value="agent">Agents</option><option value="knowledge">Memory & files</option><option value="office">Office</option></select>
      <select aria-label="Filter activity by agent" value={agent} onChange={event => setAgent(event.target.value)}><option value="all">All agents</option><option value="office">Office updates</option>{workers.map(worker => <option key={worker.id} value={worker.id}>{worker.name}</option>)}</select>
      <select aria-label="Filter activity by time" value={period} onChange={event => setPeriod(event.target.value)}><option value="all">Any time</option><option value="day">Last 24 hours</option><option value="week">Last 7 days</option></select>
    </div>
    {filtered.length ? <div className="work-table-wrap"><table className="work-table activity-table"><caption className="sr-only">Recorded activity in {detail.project.name}</caption><thead><tr><th scope="col">Event</th><th scope="col">Agent</th><th scope="col">Type</th><th scope="col">Recorded</th></tr></thead><tbody>{filtered.map(event => {
      const worker = byWorker.get(event.workerId ?? '');
      return <tr key={event.id}><td><strong dir="auto">{event.title}</strong>{event.detail && <p className="activity-detail" dir="auto">{event.detail}</p>}</td><td>{worker ? <button className="table-agent" onClick={() => onOpenWorker(worker.id)}><AgentAvatar name={worker.name} color={worker.color} avatar={worker.avatar} size={28} /><span>{worker.name}</span></button> : <span className="muted">Office</span>}</td><td><span className="activity-kind">{event.kind.replaceAll('.', ' / ')}</span></td><td><time dateTime={event.createdAt} title={dateText(event.createdAt)}>{relativeTime(event.createdAt)}</time></td></tr>;
    })}</tbody></table></div> : <Empty icon={<Activity size={25} />} title={events.length ? 'No matching events' : 'No activity yet'}>{events.length ? 'Change the filters to find another recorded event.' : 'New tasks, agent requests, and office updates will appear here.'}</Empty>}
    <p className="page-scope-note">Showing {filtered.length} of {events.length} recent events. This view includes up to 80 recorded events from this office.</p>
  </section>;
}

export function OfficeReports({ detail, onBriefing, onOpenWorker, onOpenResult, busy }: OfficeReportsProps) {
  const { workers, byWorker, tasks, runs } = scope(detail);
  const manager = workers.find(worker => worker.isManager);
  const managerActive = !!manager && (manager.status === 'working' || runs.some(run => run.workerId === manager.id && ['starting', 'running'].includes(run.status)));
  const externalTestMode = detail.project.isTestOffice === true;
  const canBrief = !externalTestMode && !!manager?.connectionId && !!manager.model.trim() && manager.status !== 'paused' && !managerActive && !detail.project.archived;
  const departments = new Map<string, number>();
  for (const worker of workers) {
    const department = worker.department?.trim() || 'Unassigned';
    departments.set(department, (departments.get(department) ?? 0) + 1);
  }
  const done = tasks.filter(task => task.status === 'done').length;
  const completed = runs.filter(run => run.status === 'completed').length;
  const latestRuns = [...runs].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return <section className="work-page report-page">
    <div className="page-heading"><div><h2>Reports</h2><p>A current view of your team and its recorded outcomes.</p></div><button className="button button-primary" disabled={busy || !canBrief} onClick={onBriefing}><FileText size={15} /> Request manager briefing</button></div>
    {!canBrief && <p className="page-scope-note">{externalTestMode ? 'This test manager responds through the connected ChatGPT conversation while it is active.' : detail.project.archived ? 'Restore this office to request a new briefing.' : managerActive ? 'Your manager already has an active run.' : 'Connect a model to an available office manager to request a written briefing.'}{manager && <button className="inline-link" onClick={() => onOpenWorker(manager.id)}>Open manager <ArrowUpRight size={13} /></button>}</p>}
    {externalTestMode && <p className="page-scope-note">Assisted-test replies are recorded in each agent profile and Results. The provider-run history below remains separate.</p>}
    <div className="report-metrics"><div className="report-metric"><Users size={18} /><strong>{workers.length}</strong><span>Agents in this office</span></div><div className="report-metric"><Clock3 size={18} /><strong>{detail.project.runningCount}</strong><span>Current active runs</span></div><div className="report-metric"><CheckCheck size={18} /><strong>{done}<small> / {tasks.length}</small></strong><span>Recent tasks marked done</span></div><div className="report-metric"><BarChart3 size={18} /><strong>{completed}<small> / {runs.length}</small></strong><span>Recent runs completed</span></div><div className="report-metric"><ShieldCheck size={18} /><strong>{detail.project.pendingApprovalCount}</strong><span>Pending office approvals</span></div></div>
    <p className="page-scope-note">This view includes all actionable tasks and active runs, plus up to 200 recent completed tasks and 80 terminal runs. Completion metrics describe this returned history, not all-time totals. Agent and pending-approval counts describe the current office.</p>
    <div className="report-summaries"><section className="report-section"><div className="report-section-heading"><h3>Task status</h3><span>{tasks.length} recent tasks</span></div><dl className="report-status-list">{(Object.keys(taskLabels) as TaskStatus[]).map(status => <div key={status}><dt><Badge tone={stateTone(status)} dot>{taskLabels[status]}</Badge></dt><dd>{tasks.filter(task => task.status === status).length}</dd></div>)}</dl></section>
      <section className="report-section"><div className="report-section-heading"><h3>Run outcomes</h3><span>{runs.length} recent runs</span></div><dl className="report-status-list">{(Object.keys(runLabels) as Run['status'][]).map(status => <div key={status}><dt><Badge tone={stateTone(status)} dot>{runLabels[status]}</Badge></dt><dd>{runs.filter(run => run.status === status).length}</dd></div>)}</dl></section>
      <section className="report-section"><div className="report-section-heading"><h3>Departments</h3><span>{departments.size} groups</span></div><div className="report-departments">{[...departments].sort(([a], [b]) => a.localeCompare(b)).map(([department, count]) => <div className="report-department" key={department}><div><span>{department}</span><strong>{count}</strong></div><meter value={count} min={0} max={Math.max(workers.length, 1)} aria-label={`${department}: ${count} agents`} /></div>)}{!workers.length && <p className="muted">No agents assigned.</p>}</div></section></div>
    <section className="report-section"><div className="report-section-heading"><h3>Agent results & reporting lines</h3><span>Results within recent history</span></div>{workers.length ? <div className="work-table-wrap"><table className="work-table report-agent-table"><caption className="sr-only">Agent results and reporting lines</caption><thead><tr><th scope="col">Agent</th><th scope="col">Department</th><th scope="col">Reports to</th><th scope="col">Tasks done</th><th scope="col">Runs completed</th><th scope="col">Failed runs</th><th scope="col">Status</th></tr></thead><tbody>{workers.map(worker => {
      const reportingManager = byWorker.get(worker.reportingManagerId ?? '');
      const ownRuns = runs.filter(run => run.workerId === worker.id);
      return <tr key={worker.id}><td><button className="table-agent" onClick={() => onOpenWorker(worker.id)}><AgentAvatar name={worker.name} color={worker.color} avatar={worker.avatar} size={30} /><span><strong>{worker.name}</strong><small>{worker.jobTitle || worker.role}</small></span></button></td><td>{worker.department?.trim() || 'Unassigned'}</td><td>{reportingManager ? <button className="inline-link" onClick={() => onOpenWorker(reportingManager.id)}>{reportingManager.name}</button> : <span className="muted">{worker.isManager ? 'Office manager' : 'Not assigned'}</span>}</td><td>{tasks.filter(task => task.workerId === worker.id && task.status === 'done').length}</td><td>{ownRuns.filter(run => run.status === 'completed').length}</td><td>{ownRuns.filter(run => run.status === 'failed').length}</td><td><Badge tone={worker.status === 'error' ? 'red' : worker.status === 'waiting_approval' ? 'amber' : worker.status === 'working' ? 'blue' : 'neutral'} dot>{workerStatusLabels[worker.status]}</Badge></td></tr>;
    })}</tbody></table></div> : <Empty icon={<Users size={25} />} title="No agent results yet">Add agents to start building an office team.</Empty>}</section>
    <section className="report-section"><div className="report-section-heading"><h3>Recent run results</h3><span>Latest 10 runs in this view</span></div>{latestRuns.length ? <div className="work-table-wrap"><table className="work-table report-runs-table"><caption className="sr-only">Recent run outcomes</caption><thead><tr><th scope="col">Agent</th><th scope="col">Work</th><th scope="col">Outcome</th><th scope="col">Created</th><th scope="col"><span className="sr-only">Open agent chat</span></th></tr></thead><tbody>{latestRuns.slice(0, 10).map(run => {
      const worker = byWorker.get(run.workerId)!;
      const task = tasks.find(item => item.id === run.taskId);
      return <tr key={run.id}><td>{worker.name}</td><td>{run.taskId ? task?.title ?? 'Task outside this recent history' : 'Agent conversation'}{run.error && <p className="activity-detail" dir="auto">{run.error}</p>}</td><td><Badge tone={stateTone(run.status)}>{runLabels[run.status]}</Badge></td><td><time dateTime={run.createdAt}>{dateText(run.createdAt)}</time></td><td><button className="inline-link" onClick={() => onOpenResult(worker.id)}>Open agent chat <ArrowUpRight size={13} /></button></td></tr>;
    })}</tbody></table></div> : <Empty icon={<BarChart3 size={25} />} title="No recorded runs yet">Run a task or start an agent conversation to record an outcome.</Empty>}<p className="page-scope-note">Conversation output stays in the relevant agent workspace. This report shows recorded status and safe error detail.</p></section>
  </section>;
}

const meetingPrefix = 'Meeting: ';
const isMeeting = (task: Task) => /^Meeting:\s*/i.test(task.title);
const meetingName = (task: Task) => task.title.replace(/^Meeting:\s*/i, '') || task.title;

function MeetingAgendaDialog({ projectId, manager, workers, mutate, busy, onClose }: { projectId: string; manager: Worker; workers: Worker[]; mutate: Mutate; busy: boolean; onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [agenda, setAgenda] = useState('');
  const [outcome, setOutcome] = useState('');
  const [participants, setParticipants] = useState<string[]>([manager.id]);
  const [error, setError] = useState('');
  async function save(event: FormEvent) {
    event.preventDefault();
    const names = workers.filter(worker => participants.includes(worker.id)).map(worker => worker.name);
    if (!names.length) { setError('Select at least one participant for the agenda.'); return; }
    const description = `Meeting agenda\n\nParticipants:\n${names.map(name => `- ${name}`).join('\n')}\n\nAgenda:\n${agenda.trim()}\n\nDesired outcome:\n${outcome.trim()}\n\nPreparation instructions:\nPrepare a written meeting brief for the office owner from this agenda and this office's shared context. Identify decisions, open questions, and proposed follow-up tasks. Participants name who the agenda is for; do not access their private conversations. Do not claim a meeting happened, participants spoke, or anyone approved an action.`;
    if (new TextEncoder().encode(description).length > 32_000) { setError('This agenda is too long. Shorten the agenda, desired outcome, or participant list before saving.'); return; }
    setError('');
    await mutate(async () => { await api(`/api/projects/${projectId}/tasks`, json('POST', { title: `${meetingPrefix}${title.trim()}`, description, workerId: manager.id, requiresApproval: true })); onClose(); }, 'Meeting agenda saved');
  }
  return <Modal title="New meeting agenda" subtitle="Plan the discussion and ask your manager to prepare a written brief." onClose={onClose} wide><form className="dialog-form" onSubmit={event => { void save(event); }}>
    {error && <p className="inline-warning" role="alert">{error}</p>}
    <Field label="Meeting title"><input required autoFocus maxLength={180} value={title} onChange={event => setTitle(event.target.value)} placeholder="e.g. Weekly delivery review" /></Field>
    <Field label="Agenda"><textarea required rows={5} maxLength={10_000} value={agenda} onChange={event => setAgenda(event.target.value)} placeholder="What should be reviewed or decided?" /></Field>
    <Field label="Desired outcome"><textarea required rows={3} maxLength={3_000} value={outcome} onChange={event => setOutcome(event.target.value)} placeholder="The decisions, summary, or follow-up plan you want." /></Field>
    <fieldset className="meeting-participants"><legend>Participants <span>{participants.length} selected</span></legend><p>Participants are included in the agenda. Their private conversations are not shared.</p>{workers.map(worker => <label className="meeting-participant" key={worker.id}><input type="checkbox" checked={participants.includes(worker.id)} onChange={event => setParticipants(previous => event.target.checked ? [...previous, worker.id] : previous.filter(id => id !== worker.id))} /><AgentAvatar name={worker.name} color={worker.color} avatar={worker.avatar} size={28} /><span><strong>{worker.name}</strong><small>{worker.jobTitle || worker.role}</small></span>{worker.isManager && <Badge>Manager</Badge>}</label>)}</fieldset>
    <div className="meeting-note"><ShieldCheck size={16} /><p>{manager.name} will be assigned the preparation task. Approval is required before a model starts preparing the brief.</p></div>
    <div className="modal-actions"><button type="button" className="button button-ghost" onClick={onClose}>Cancel</button><button className="button button-primary" disabled={busy || !title.trim() || !agenda.trim() || !outcome.trim() || !participants.length}><Plus size={15} /> Save agenda</button></div>
  </form></Modal>;
}

export function OfficeMeetings({ detail, mutate, busy, onOpenTask, onApprovals }: OfficeMeetingsProps) {
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const pendingRequests = useRef(new Map<string, { updatedAt: string; requestId: string }>());
  const activeProject = useRef<string | null>(detail.project.id);
  activeProject.current = detail.project.id;
  const { workers, byWorker, tasks, runs } = scope(detail);
  const manager = workers.find(worker => worker.isManager);
  const meetings = tasks.filter(isMeeting);
  const filtered = meetings.filter(task => (status === 'all' || task.status === status) && `${task.title} ${task.description}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  useEffect(() => { activeProject.current = detail.project.id; setCreating(false); setQuery(''); setStatus('all'); pendingRequests.current.clear(); return () => { activeProject.current = null; }; }, [detail.project.id]);
  async function prepare(task: Task) {
    if (busy || detail.project.isTestOffice) return;
    const previous = pendingRequests.current.get(task.id);
    const requestId = previous?.updatedAt === task.updatedAt ? previous.requestId : crypto.randomUUID();
    pendingRequests.current.set(task.id, { updatedAt: task.updatedAt, requestId });
    const projectId = detail.project.id;
    const succeeded = await mutate(async () => {
      const result = await api<{ approval?: Approval; run?: Run }>(`/api/projects/${detail.project.id}/tasks/${task.id}/run`, json('POST', { requestId, expectedUpdatedAt: task.updatedAt }));
      if (result.approval && activeProject.current === projectId) onApprovals();
    });
    if (succeeded) pendingRequests.current.delete(task.id);
  }
  return <section className="work-page meetings-page"><div className="page-heading"><div><h2>Meetings</h2><p>Meeting agendas and manager briefings.</p></div><button className="button button-primary" disabled={busy || !manager || detail.project.archived} onClick={() => setCreating(true)}><Plus size={15} /> New meeting</button></div>
    <div className="meeting-note"><CalendarDays size={18} /><p>Plan an agenda, review approval, and prepare a written brief. This workflow does not start a live meeting or make agents converse. Saved agendas also appear in Tasks.</p></div>
    {!manager && <p className="inline-warning">Add an office manager in Agents before creating a meeting agenda.</p>}
    <div className="page-filter-bar"><label className="search-field"><Search size={15} /><input aria-label="Search meeting agendas" placeholder="Search meetings…" value={query} onChange={event => setQuery(event.target.value)} /></label><select aria-label="Filter meeting agendas by status" value={status} onChange={event => setStatus(event.target.value)}><option value="all">All statuses</option>{(Object.keys(meetingLabels) as TaskStatus[]).map(key => <option key={key} value={key}>{meetingLabels[key]}</option>)}</select><span>{filtered.length} agendas</span></div>
    {filtered.length ? <div className="meeting-list">{filtered.map(task => {
      const assigned = byWorker.get(task.workerId ?? '');
      const latest = [...runs].filter(run => run.taskId === task.id).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
      const active = task.status === 'running' || !!assigned && (assigned.status === 'working' || runs.some(run => run.workerId === assigned.id && ['starting', 'running'].includes(run.status)));
      const canPrepare = !detail.project.isTestOffice && !busy && !detail.project.archived && !!assigned?.connectionId && !!assigned.model.trim() && assigned.status !== 'paused' && !active;
      return <article className="meeting-row" key={task.id}><div className="meeting-row-heading"><div><span className="meeting-title-icon"><CalendarDays size={18} /></span><div><h3 dir="auto">{meetingName(task)}</h3><p>Created <time dateTime={task.createdAt}>{dateText(task.createdAt)}</time>{assigned ? ` · Preparation assigned to ${assigned.name}` : ' · No agent assigned'}</p></div></div><Badge tone={stateTone(task.status)} dot>{meetingLabels[task.status]}</Badge></div>
        <details className="meeting-description"><summary>View agenda</summary><pre dir="auto">{task.description || 'No agenda detail has been added.'}</pre></details>
        {latest?.error && <p className="inline-warning" dir="auto">{latest.error}</p>}
        {task.status === 'done' && latest?.status !== 'completed' && <p className="page-scope-note">This task is marked done. No completed preparation run is included in this recent history.</p>}
        <div className="meeting-row-actions"><span>{task.requiresApproval ? <><ShieldCheck size={13} /> Approval required before preparation</> : 'Uses the approval setting saved on this task'}</span><div><button className="button button-small button-ghost" onClick={() => onOpenTask(task.id)}><FileText size={14} /> View task</button>{task.status === 'needs_approval' ? <button className="button button-small button-soft" disabled={busy} onClick={onApprovals}><ShieldCheck size={14} /> Review approvals</button> : task.status !== 'done' && <button className="button button-small button-soft" disabled={!canPrepare} onClick={() => { void prepare(task); }}><Play size={13} /> {task.status === 'running' ? 'Preparing brief' : task.status === 'failed' ? 'Retry preparation' : 'Prepare brief'}</button>}</div></div>
        {!canPrepare && !['done', 'needs_approval', 'running'].includes(task.status) && <p className="page-scope-note">{detail.project.isTestOffice ? 'Prepare this test agenda through the connected ChatGPT conversation.' : detail.project.archived ? 'Restore this office before preparing a brief.' : active ? 'The assigned agent already has active work.' : 'The assigned agent needs a connected model and must be resumed before preparing a brief.'}</p>}
      </article>;
    })}</div> : <Empty icon={<CalendarDays size={26} />} title={meetings.length ? 'No matching meeting agendas' : 'No meeting agendas yet'} action={!meetings.length && manager ? <button className="button button-soft" disabled={busy || detail.project.archived} onClick={() => setCreating(true)}><Plus size={15} /> Plan a meeting</button> : undefined}>{meetings.length ? 'Change the search or status filter to find an agenda.' : 'Save an agenda for your manager to prepare when you are ready.'}</Empty>}
    <p className="page-scope-note">This view includes meeting agendas from the office's latest 200 tasks. Briefing status follows the saved preparation task; open the assigned agent to inspect its actual output.</p>
    {creating && manager && <MeetingAgendaDialog key={detail.project.id} projectId={detail.project.id} manager={manager} workers={workers} mutate={mutate} busy={busy} onClose={() => setCreating(false)} />}
  </section>;
}
