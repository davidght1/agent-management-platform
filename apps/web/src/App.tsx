import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Activity as ActivityIcon, ArrowDownLeft, ArrowLeft, ArrowRight, ArrowUpRight, Bell, Blocks, Building2, Check, CheckCheck, ChevronDown, ChevronRight, CircleDot, Command, FolderOpen, Grid2X2, ListTodo, LockKeyhole, LogOut, Menu, MessageSquare, Plus, Search, Settings2, ShieldCheck, Sparkles, Unplug, Users, X } from 'lucide-react';
import type { ConnectionsResponse, OfficeTemplate, Project, ProjectDetail, Provider, SendResponse, User, Worker } from '@amp/office-contracts';
import { api, json, relativeTime, RequestError, workerStatusLabels, type Mutate } from './api';
import { officeAlerts } from './attention';
import { Avatar, Badge, Empty, Modal, Spinner } from './components/ui';
import { MiniOffice, ProjectDialog, templates } from './components/ProjectDialog';
import { WorkerForm } from './components/WorkerForm';
import { ConnectionDialog, ConnectionsPage } from './components/ConnectionsPage';
import { ApprovalsPanel, TaskBoard } from './components/TaskBoard';
import { KnowledgePanel } from './components/KnowledgePanel';
import { WorkerDrawer } from './components/WorkerDrawer';
const OfficeScene = lazy(async () => ({ default: (await import('./components/OfficeScene')).OfficeScene }));

type MainView = 'offices' | 'office' | 'connections';
type OfficeTab = 'office' | 'team' | 'tasks' | 'knowledge' | 'approvals';
function readRoute(): { view: MainView; projectId: string | null } {
  if (window.location.hash === '#/connections') return { view: 'connections', projectId: null };
  const match = window.location.hash.match(/^#\/office\/([a-zA-Z0-9-]{1,100})$/);
  return match ? { view: 'office', projectId: match[1]! } : { view: 'offices', projectId: null };
}
function workerTone(status: Worker['status']): string { return status === 'working' ? 'blue' : status === 'waiting_approval' ? 'amber' : status === 'error' ? 'red' : status === 'paused' ? 'neutral' : 'green'; }
function ActivityPanel({ detail, onSelectWorker, onBriefing, onReviewApprovals, busy, syncingFailed }: { detail: ProjectDetail; onSelectWorker: (id: string) => void; onBriefing: () => void; onReviewApprovals: () => void; busy: boolean; syncingFailed: boolean }) {
  const manager = detail.workers.find(w => w.isManager);
  const alerts = officeAlerts(detail);
  const [allAlerts, setAllAlerts] = useState(false);
  return <aside className="activity-panel">
    <div className="activity-panel-heading"><h3>Office pulse</h3><span className={`live-label ${syncingFailed ? 'sync-warning' : ''}`}><i /> {syncingFailed ? 'Reconnecting' : 'Live updates'}</span></div>
    {manager && <section className="manager-card"><div className="manager-person"><Avatar name={manager.name} color={manager.color} manager /><div><strong>{manager.name}</strong><span>Office manager</span></div><Badge tone={workerTone(manager.status)} dot>{workerStatusLabels[manager.status]}</Badge></div><p>{manager.model || 'Choose a model to enable AI briefings.'}</p><div className="manager-actions"><button className="button button-soft" onClick={onBriefing} disabled={busy}><Sparkles size={13} /> Get briefing</button><button className="button button-ghost" onClick={() => onSelectWorker(manager.id)}><MessageSquare size={13} /> Chat</button></div></section>}
    <section className={`office-alerts ${alerts.length ? 'has-alerts' : ''}`} aria-label="Office system alerts"><div className="office-alerts-heading"><strong><ShieldCheck size={13} /> Attention</strong><span>System <b>{alerts.length}</b></span></div>{alerts.length ? <div className="office-alert-list">{(allAlerts ? alerts : alerts.slice(0, 4)).map(alert => <article className={`office-alert alert-${alert.kind}`} key={alert.key}><div className="office-alert-top"><span>{alert.kind === 'error' ? <Bell size={13} /> : <ShieldCheck size={13} />}</span><strong>{alert.workerName}</strong></div><h4>{alert.title}</h4><p>{alert.detail}</p><button className="inline-link" onClick={() => alert.kind === 'approval' ? onReviewApprovals() : alert.workerId && onSelectWorker(alert.workerId)}>{alert.kind === 'approval' ? 'Review proposal' : 'Open worker'} <ArrowUpRight size={12} /></button></article>)}{alerts.length > 4 && <button className="office-alert-overflow" aria-expanded={allAlerts} onClick={() => setAllAlerts(!allAlerts)}>{allAlerts ? 'Show fewer alerts' : `Show all ${alerts.length} alerts`} <ChevronDown size={12} /></button>}</div> : <p className="office-alert-clear"><CheckCheck size={13} />{syncingFailed ? 'Last known office status.' : 'Nothing needs your attention.'}</p>}</section>
    <div className="activity-subheading"><h3>Recent activity</h3><span>{detail.activity.length}</span></div>
    <div className="activity-feed">{!detail.activity.length ? <div className="activity-empty"><ActivityIcon size={21} /><p>No activity yet.</p><span>Work and updates appear here as they happen.</span></div> : detail.activity.slice(0, 20).map((item, index) => <article key={item.id} className="activity-event"><div className={`event-point event-${item.kind}`}><span>{item.kind.includes('approval') ? <ShieldCheck size={12} /> : item.kind.includes('completed') || item.kind.includes('done') ? <Check size={12} /> : item.kind.includes('worker') ? <Users size={12} /> : item.kind.includes('message') || item.kind.includes('run') ? <MessageSquare size={12} /> : <Plus size={12} />}</span>{index < Math.min(detail.activity.length, 20) - 1 && <i />}</div><div><strong>{item.title}</strong>{item.detail && <p>{item.detail}</p>}<time>{relativeTime(item.createdAt)}</time></div></article>)}</div>
    <div className="office-privacy"><LockKeyhole size={12} /><span>This project's context stays in this office.</span></div>
  </aside>;
}
function TeamPanel({ workers, onSelectWorker, onNew }: { workers: Worker[]; onSelectWorker: (id: string) => void; onNew: () => void }) {
  return <section className="team-panel"><div className="panel-toolbar"><div><h2>Your team</h2><p>Every worker has a role, a model, and a conversation of its own.</p></div><button className="button button-primary" onClick={onNew}><Plus size={15} /> New worker</button></div>{!workers.length ? <Empty icon={<Users size={27} />} title="Your office is ready for people." action={<button className="button button-primary" onClick={onNew}>Add a worker</button>}>Add teammates with focused roles and the models you want them to use.</Empty> : <div className="team-grid">{workers.map(worker => <button className="team-card" key={worker.id} onClick={() => onSelectWorker(worker.id)}><div className="team-card-top"><Avatar name={worker.name} color={worker.color} size="large" manager={worker.isManager} /><Badge tone={workerTone(worker.status)} dot>{workerStatusLabels[worker.status]}</Badge></div><h3>{worker.name}</h3><span>{worker.role}</span><p>{worker.currentTask || worker.instructions || 'Ready for a focused task and a clear brief.'}</p><div className="team-card-footer"><span><Sparkles size={12} />{worker.model || 'No model selected'}</span><ArrowUpRight size={16} /></div></button>)}<button className="add-team-card" onClick={onNew}><span><Plus size={23} /></span><strong>A new perspective</strong><p>Add a teammate to this office.</p></button></div>}</section>;
}
function OfficeOverview({ projects, onSelect, onCreate, attentionOnly = false, onShowAll, syncingFailed }: { projects: Project[]; onSelect: (id: string) => void; onCreate: (template?: OfficeTemplate) => void; attentionOnly?: boolean; onShowAll: () => void; syncingFailed: boolean }) {
  const [search, setSearch] = useState('');
  const [archived, setArchived] = useState(false);
  useEffect(() => { if (attentionOnly) { setSearch(''); setArchived(false); } }, [attentionOnly]);
  const filtered = projects.filter(p => p.archived === (attentionOnly ? false : archived) && (!attentionOnly || p.pendingApprovalCount > 0) && `${p.name} ${p.description}`.toLowerCase().includes(search.toLowerCase()));
  const active = projects.filter(p => !p.archived);
  return <div className="page-content offices-page"><div className="overview-title"><div><div className="page-eyebrow"><span /> WORKSPACE OVERVIEW</div><h1>Your offices</h1><p>Manage your projects and their dedicated AI teams.</p></div><button className="button button-primary" onClick={() => onCreate()}><Plus size={16} /> New office</button></div>
    {syncingFailed && <div className="inline-warning overview-sync-warning" role="status">Workspace updates are interrupted. Showing the last saved status and retrying automatically.</div>}
    <div className="overview-metrics"><div><span className="metric-symbol"><Building2 size={18} /></span><strong>{active.length}</strong><span>active offices</span></div><div><span className="metric-symbol"><Users size={18} /></span><strong>{active.reduce((n, p) => n + p.workerCount, 0)}</strong><span>AI teammates</span></div><div><span className="metric-symbol running"><CircleDot size={18} /></span><strong>{active.reduce((n, p) => n + p.runningCount, 0)}</strong><span>active runs</span></div><div><span className="metric-symbol pending"><ShieldCheck size={18} /></span><strong>{active.reduce((n, p) => n + p.pendingApprovalCount, 0)}</strong><span>need your review</span></div></div>
    <div className="section-heading overview-section-heading"><div className="office-list-heading"><h2>{attentionOnly ? 'Offices needing review' : archived ? 'Archived offices' : 'Your offices'}</h2><span>{filtered.length}</span></div><div className="overview-tools">{attentionOnly ? <button className="text-button selected" onClick={onShowAll}>Show all offices</button> : <button className={`text-button ${archived ? 'selected' : ''}`} onClick={() => setArchived(!archived)}>{archived ? 'Show active' : 'View archive'}</button>}<label className="search-field"><Search size={15} /><input aria-label="Search offices" placeholder="Find an office…" value={search} onChange={e => setSearch(e.target.value)} /></label></div></div>
    {filtered.length ? <div className="offices-grid">{filtered.map(project => <button key={project.id} className="office-card" onClick={() => onSelect(project.id)}><div className={`office-card-visual theme-${project.theme}`}><MiniOffice color={project.theme} /><div className="office-card-visual-top"><Badge tone={project.archived ? 'neutral' : 'light'} dot>{project.archived ? 'Archived' : project.runningCount ? `${project.runningCount} active` : 'Ready'}</Badge><span><ArrowUpRight size={18} /></span></div></div><div className="office-card-content"><div><h3>{project.name}</h3>{project.pendingApprovalCount > 0 && <Badge tone="amber">{project.pendingApprovalCount} to review</Badge>}</div><p>{project.description || project.goal || 'A dedicated space for this project and its AI team.'}</p><div className="office-card-footer"><span><Users size={14} /> {project.workerCount} workers</span><span>Open office <ArrowRight size={14} /></span></div></div></button>)}<button className="new-office-card" onClick={() => onCreate()}><span><Plus size={26} /></span><h3>Create another office</h3><p>A separate project, team, and context.</p><span className="inline-link">New office <ArrowUpRight size={14} /></span></button></div> : attentionOnly ? <Empty icon={<ShieldCheck size={28} />} title="No offices need review." action={<button className="button button-soft" onClick={onShowAll}>View all offices</button>}>Pending approvals will be counted here when an office needs your decision.</Empty> : archived ? <Empty icon={<FolderOpen size={29} />} title="Nothing in the archive." >Archived offices will be kept here with their conversations and files.</Empty> : search ? <Empty icon={<Search size={27} />} title="No offices found.">Try a different name, or create an office for your next project.</Empty> : <div className="first-office"><div className="first-office-visual"><MiniOffice color="sage" /><span className="floating-note note-one"><span>✦</span> A team of your own</span><span className="floating-note note-two"><LockKeyhole size={13} /> Every project, its own context</span></div><div><span className="small-overline">YOUR FIRST OFFICE</span><h2>Create your first office</h2><p>Choose a starting team, connect your models, and give the project a dedicated workspace.</p><button className="button button-primary" onClick={() => onCreate()}><Plus size={16} /> Create your first office</button><small>Private by default. Built for your way of working.</small></div></div>}
    {!attentionOnly && !archived && !search && <section className="starter-section"><div className="section-heading"><div><h2>Office blueprints</h2><p>Create an office with a team tailored to your project.</p></div><span className="subtle-label">OFFICE BLUEPRINTS</span></div><div className="starter-grid">{templates.slice(0, 3).map(template => <button className={`starter-card starter-${template.color}`} key={template.key} onClick={() => onCreate(template.key)}><span className="starter-icon"><template.icon size={20} /></span><div><h3>{template.title}</h3><p>{template.description}</p><span>{template.roles.length} starting workers <ChevronRight size={13} /></span></div><ArrowUpRight size={17} /></button>)}</div></section>}
  </div>;
}
export default function App() {
  const initial = readRoute();
  const [user, setUser] = useState<User | null>(null);
  const [auth, setAuth] = useState<'loading' | 'signed-in' | 'signed-out' | 'error'>('loading');
  const [bootError, setBootError] = useState('');
  const [view, setView] = useState<MainView>(initial.view);
  const [selectedId, setSelectedId] = useState<string | null>(initial.projectId);
  const [projects, setProjects] = useState<Project[]>([]);
  const [connections, setConnections] = useState<ConnectionsResponse>({ connections: [], secretStorageReady: false });
  const [officeData, setDetail] = useState<ProjectDetail | null>(null);
  const [officeLoading, setOfficeLoading] = useState(false);
  const [officeError, setOfficeError] = useState('');
  const [syncError, setSyncError] = useState(false);
  const [listSyncError, setListSyncError] = useState(false);
  const [tab, setTab] = useState<OfficeTab>('office');
  const [selectedWorkerId, setSelectedWorkerId] = useState<string | null>(null);
  const [taskFilter, setTaskFilter] = useState('');
  const [projectDialog, setProjectDialog] = useState<OfficeTemplate | 'edit' | null>(null);
  const [workerDialog, setWorkerDialog] = useState(false);
  const [connectionDialog, setConnectionDialog] = useState<Provider | 'default' | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ text: string; error: boolean } | null>(null);
  const [mobileNav, setMobileNav] = useState(false);
  const [reviewOnly, setReviewOnly] = useState(false);
  const [commandSearch, setCommandSearch] = useState('');
  const [newTaskRequest, setNewTaskRequest] = useState(false);
  const busyRef = useRef(false);
  const briefingRequest = useRef<{ projectId: string; workerId: string; requestId: string } | null>(null);
  const authRef = useRef(auth);
  const userIdRef = useRef(user?.id ?? null);
  const sessionEpoch = useRef(0);
  const projectListRequest = useRef<Promise<void> | null>(null);
  const projectListAbort = useRef<AbortController | null>(null);
  const attention = useRef<{ projectId: string | null; initialized: boolean; seen: Set<string> }>({ projectId: null, initialized: false, seen: new Set() });
  const attentionVersion = useRef(0);
  authRef.current = auth;
  userIdRef.current = user?.id ?? null;
  const projectRef = useRef(selectedId);
  projectRef.current = selectedId;
  const detail = officeData?.project.id === selectedId ? officeData : null;
  const closeProject = useCallback(() => setProjectDialog(null), []);
  const closeWorkerDialog = useCallback(() => setWorkerDialog(false), []);
  const closeConnection = useCallback(() => setConnectionDialog(null), []);
  const closeDrawer = useCallback(() => setSelectedWorkerId(null), []);
  const consumeTaskRequest = useCallback(() => setNewTaskRequest(false), []);
  function navigate(next: MainView, id: string | null = null) {
    const hash = next === 'office' && id ? `#/office/${id}` : `#/${next}`;
    setView(next); setSelectedId(next === 'office' ? id : null); setMobileNav(false); setSelectedWorkerId(null); setReviewOnly(false); setCommandSearch(''); setNewTaskRequest(false);
    if (window.location.hash !== hash) window.location.hash = hash;
  }
  useEffect(() => { setProjectDialog(null); setWorkerDialog(false); setConnectionDialog(null); }, [selectedId, view]);
  useEffect(() => { const handle = () => { const route = readRoute(); setView(route.view); setSelectedId(route.projectId); setMobileNav(false); setCommandSearch(''); setNewTaskRequest(false); }; window.addEventListener('hashchange', handle); return () => window.removeEventListener('hashchange', handle); }, []);
  const expireSession = useCallback(() => {
    sessionEpoch.current += 1;
    authRef.current = 'signed-out';
    userIdRef.current = null;
    projectListAbort.current?.abort();
    setAuth('signed-out'); setUser(null); setProjects([]); setDetail(null); setListSyncError(false);
    setConnections({ connections: [], secretStorageReady: false });
  }, []);
  const applyOffice = useCallback((next: ProjectDetail) => {
    if (authRef.current !== 'signed-in' || projectRef.current !== next.project.id) return;
    setDetail(next);
    setProjects(current => current.map(project => project.id === next.project.id ? next.project : project));
    const alerts = officeAlerts(next);
    if (attention.current.projectId !== next.project.id || !attention.current.initialized) {
      attention.current = { projectId: next.project.id, initialized: true, seen: new Set(alerts.map(alert => alert.key)) };
      return;
    }
    const fresh = alerts.filter(alert => !attention.current.seen.has(alert.key));
    for (const alert of alerts) attention.current.seen.add(alert.key);
    if (!fresh.length) return;
    attentionVersion.current += 1;
    const first = fresh[0]!;
    const text = fresh.length > 1
      ? `${next.project.name} has ${fresh.length} new items needing your attention.`
      : first.kind === 'provider_action'
        ? `${first.workerName} is waiting for an action at the model provider.`
        : first.kind === 'approval'
        ? `${first.workerName} needs your approval: ${first.title.slice(0, 120)}`
        : `${first.workerName} needs attention: ${first.detail.slice(0, 150)}`;
    setToast({ text, error: fresh.some(alert => alert.kind === 'error') });
  }, []);
  const refreshProjects = useCallback(async (fresh = false) => {
    const epoch = sessionEpoch.current;
    const owner = userIdRef.current;
    if (authRef.current !== 'signed-in' || !owner) return;
    // A manual post-mutation refresh waits for a poll and then reads a fresh snapshot.
    while (projectListRequest.current) {
      if (!fresh) return projectListRequest.current;
      await projectListRequest.current.catch(() => {});
      if (epoch !== sessionEpoch.current || authRef.current !== 'signed-in' || owner !== userIdRef.current) return;
    }
    const controller = new AbortController();
    projectListAbort.current = controller;
    const request = (async () => {
      try {
        const list = await api<{ projects: Project[] }>('/api/projects', { signal: controller.signal });
        if (epoch === sessionEpoch.current && authRef.current === 'signed-in' && owner === userIdRef.current) { setProjects(list.projects); setListSyncError(false); }
      } catch (error) {
        if (epoch === sessionEpoch.current && error instanceof RequestError && error.status === 401) expireSession();
        else if (epoch === sessionEpoch.current && owner === userIdRef.current && authRef.current === 'signed-in' && !(error instanceof Error && error.name === 'AbortError')) setListSyncError(true);
        throw error;
      }
    })();
    projectListRequest.current = request;
    try { await request; }
    finally {
      if (projectListRequest.current === request) projectListRequest.current = null;
      if (projectListAbort.current === controller) projectListAbort.current = null;
    }
  }, [expireSession]);
  const refreshLists = useCallback(async () => {
    const epoch = sessionEpoch.current, owner = userIdRef.current;
    if (authRef.current !== 'signed-in' || !owner) return;
    try {
      const [, providerData] = await Promise.all([refreshProjects(true), api<ConnectionsResponse>('/api/connections')]);
      if (epoch === sessionEpoch.current && authRef.current === 'signed-in' && owner === userIdRef.current) setConnections(providerData);
    } catch (error) { if (epoch === sessionEpoch.current && error instanceof RequestError && error.status === 401) expireSession(); throw error; }
  }, [expireSession, refreshProjects]);
  const refreshOffice = useCallback(async () => {
    const id = projectRef.current, epoch = sessionEpoch.current, owner = userIdRef.current;
    if (!id || authRef.current !== 'signed-in' || !owner) return;
    try {
      const next = await api<ProjectDetail>(`/api/projects/${id}`);
      if (epoch === sessionEpoch.current && owner === userIdRef.current && projectRef.current === id) applyOffice(next);
    } catch (error) { if (epoch === sessionEpoch.current && error instanceof RequestError && error.status === 401) expireSession(); throw error; }
  }, [applyOffice, expireSession]);
  useEffect(() => {
    if (auth !== 'signed-in') return;
    let stopped = false, running = false;
    let timer: number | undefined;
    async function poll() {
      if (stopped || running) return;
      if (timer !== undefined) window.clearTimeout(timer);
      running = true;
      try { if (!document.hidden) await refreshProjects(); }
      catch { /* A later visible poll retries; authorization failures expire the session. */ }
      finally { running = false; if (!stopped) timer = window.setTimeout(() => { void poll(); }, 10_000); }
    }
    function visibility() { if (!document.hidden) { if (timer !== undefined) window.clearTimeout(timer); void poll(); } }
    timer = window.setTimeout(() => { void poll(); }, 10_000);
    document.addEventListener('visibilitychange', visibility);
    return () => { stopped = true; if (timer !== undefined) window.clearTimeout(timer); document.removeEventListener('visibilitychange', visibility); projectListAbort.current?.abort(); };
  }, [auth, user?.id, refreshProjects]);
  useEffect(() => {
    let cancelled = false;
    async function boot() {
      try {
        const session = await api<{ user: User }>('/api/session');
        if (cancelled) return;
        setUser(session.user);
        const [list, providerData] = await Promise.all([api<{ projects: Project[] }>('/api/projects'), api<ConnectionsResponse>('/api/connections')]);
        if (!cancelled) { setProjects(list.projects); setConnections(providerData); setAuth('signed-in'); }
      } catch (error) {
        if (cancelled) return;
        if (error instanceof RequestError && error.status === 401) expireSession();
        else { setBootError(error instanceof Error ? error.message : 'The workspace could not be opened.'); setAuth('error'); }
      }
    }
    void boot(); return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    setDetail(null); setSelectedWorkerId(null); setTab('office'); setTaskFilter(''); setOfficeError(''); setSyncError(false);
    attention.current = { projectId: selectedId, initialized: false, seen: new Set() };
    setNewTaskRequest(false);
    if (!selectedId || auth !== 'signed-in') return;
    let cancelled = false, inFlight = false;
    const controller = new AbortController();
    const epoch = sessionEpoch.current, owner = userIdRef.current;
    setOfficeLoading(true);
    async function load(initialLoad: boolean) {
      if (inFlight || (!initialLoad && document.hidden)) return;
      inFlight = true;
      try { const next = await api<ProjectDetail>(`/api/projects/${selectedId}`, { signal: controller.signal }); if (!cancelled && epoch === sessionEpoch.current && owner === userIdRef.current && projectRef.current === selectedId) { applyOffice(next); setOfficeError(''); setSyncError(false); } }
      catch (error) { if (!cancelled) { if (error instanceof RequestError && error.status === 401) expireSession(); else if (initialLoad) setOfficeError(error instanceof Error ? error.message : 'This office could not be opened.'); else setSyncError(true); } }
      finally { inFlight = false; if (!cancelled && initialLoad) setOfficeLoading(false); }
    }
    void load(true); const timer = window.setInterval(() => { void load(false); }, 5_000);
    return () => { cancelled = true; controller.abort(); window.clearInterval(timer); };
  }, [selectedId, auth, applyOffice, expireSession]);
  useEffect(() => { if (!toast) return; const timer = window.setTimeout(() => setToast(null), toast.error ? 10_000 : 5_000); return () => window.clearTimeout(timer); }, [toast]);
  const mutate: Mutate = async (work, message) => {
    if (busyRef.current) return false;
    busyRef.current = true; setBusy(true);
    const previousAttention = attentionVersion.current;
    try {
      await work();
      const refreshes = await Promise.allSettled([refreshLists(), refreshOffice()]);
      if (attentionVersion.current === previousAttention && refreshes.some(result => result.status === 'rejected')) setToast({ text: 'Your change was saved. The view could not refresh; use Refresh workspace to try again.', error: true });
      else if (message && attentionVersion.current === previousAttention) setToast({ text: message, error: false });
      return true;
    }
    catch (error) { if (error instanceof RequestError && error.status === 401) expireSession(); setToast({ text: error instanceof Error ? error.message : 'The request could not be completed.', error: true }); return false; }
    finally { busyRef.current = false; setBusy(false); }
  };
  const selectedWorker = detail?.workers.find(w => w.id === selectedWorkerId);
  const selectedProject = detail?.project ?? projects.find(p => p.id === selectedId);
  const connectedCount = connections.connections.filter(c => c.status === 'connected').length;
  const activeProjects = projects.filter(p => !p.archived);
  const query = commandSearch.trim().toLowerCase();
  const searchProjects = query ? projects.filter(project => `${project.name} ${project.description}`.toLowerCase().includes(query)).slice(0, 6) : [];
  const searchWorkers = query ? (detail?.workers ?? []).filter(worker => `${worker.name} ${worker.role}`.toLowerCase().includes(query)).slice(0, 6) : [];
  const pendingReviews = activeProjects.reduce((count, project) => count + project.pendingApprovalCount, 0);
  function openConnections() { setWorkerDialog(false); setSelectedWorkerId(null); navigate('connections'); }
  async function briefing() {
    if (!detail) return;
    const manager = detail.workers.find(w => w.isManager);
    if (!manager) { setToast({ text: 'Add a manager to this office to request a team briefing.', error: true }); return; }
    setSelectedWorkerId(manager.id);
    if (!manager.connectionId || !manager.model) return;
    if (briefingRequest.current?.projectId !== detail.project.id || briefingRequest.current.workerId !== manager.id) briefingRequest.current = { projectId: detail.project.id, workerId: manager.id, requestId: crypto.randomUUID() };
    const requestId = briefingRequest.current.requestId;
    await mutate(async () => { await api<SendResponse>(`/api/projects/${detail.project.id}/manager/briefing`, json('POST', { requestId })); briefingRequest.current = null; }, 'Team briefing requested');
  }
  if (auth === 'loading') return <div className="app-gate"><div className="gate-logo"><Blocks size={28} /></div><h1>Agent Office</h1><Spinner label="Opening your workspace" /></div>;
  if (auth === 'signed-out') return <div className="signin-page"><div className="signin-art"><MiniOffice color="sage" /><span className="page-eyebrow">A SPACE FOR YOUR AI TEAM</span><h1>Your next great project<br />starts with an office.</h1></div><div className="signin-content"><div className="brand brand-dark"><span className="brand-symbol"><Blocks size={24} /></span><span>agent<span className="brand-separator">/</span><strong>office</strong></span></div><div><Badge tone="green"><LockKeyhole size={12} /> Private workspace</Badge><h2>Welcome to your office.</h2><p>Sign in to manage your projects, meet your AI workers, and keep every team's work together.</p><a href="/signin-with-chatgpt?return_to=/" target="_top" className="button button-primary signin-button">Sign in with ChatGPT <ArrowUpRight size={17} /></a><small>Your model connections are managed separately after sign-in.</small></div><span className="signin-footer">Agent Management Platform</span></div></div>;
  if (auth === 'error') return <div className="app-gate"><span className="gate-logo"><Blocks size={28} /></span><h1>Let's reopen your workspace.</h1><p>{bootError}</p><button className="button button-primary" onClick={() => window.location.reload()}>Try again <ArrowRight size={16} /></button></div>;
  return <div className="app-shell">
    {mobileNav && <button className="nav-scrim" aria-label="Close navigation" onClick={() => setMobileNav(false)} />}
    <aside className={`sidebar ${mobileNav ? 'sidebar-open' : ''}`}><button className="brand" onClick={() => navigate('offices')} aria-label="Agent Office home"><span className="brand-symbol"><Blocks size={24} /></span><span>agent<span className="brand-separator">/</span><strong>office</strong></span></button><div className="workspace-switch" title="Your private workspace"><span className="workspace-mark">{(user?.name ?? 'Your workspace')[0]?.toUpperCase()}</span><div><strong>Your workspace</strong><span>Private · Personal</span></div><LockKeyhole size={13} /></div>
      <div className="sidebar-label">WORKSPACE</div><nav className="main-nav"><button className={view === 'offices' ? 'active' : ''} onClick={() => navigate('offices')} title="All offices" aria-label="All offices"><Grid2X2 size={19} /><span className="rail-label">Offices</span><span className="nav-count">{activeProjects.length}</span></button><button className={view === 'connections' ? 'active' : ''} onClick={() => navigate('connections')} title="Model connections" aria-label="Model connections"><Unplug size={19} /><span className="rail-label">Models</span>{connectedCount > 0 && <i className="nav-connected-dot" />}</button></nav>
      <div className="sidebar-label your-offices-label"><span>YOUR OFFICES</span><button aria-label="Create an office" onClick={() => setProjectDialog('blank')}><Plus size={15} /></button></div><nav className="office-nav">{activeProjects.map(project => <button key={project.id} className={selectedId === project.id ? 'active' : ''} onClick={() => navigate('office', project.id)} title={project.name} aria-label={`Open ${project.name} office`}><span className={`office-nav-icon theme-${project.theme}`}><Building2 size={14} /></span><span>{project.name}</span>{project.pendingApprovalCount > 0 ? <b>{project.pendingApprovalCount}</b> : project.runningCount > 0 ? <i className="nav-working-dot" /> : null}</button>)}{!activeProjects.length && <span className="sidebar-empty">Your offices will live here.</span>}</nav>
      <div className="sidebar-bottom"><div className="sidebar-tip"><span>✦</span><strong>Your AI workspace</strong><p>Bring your favorite models together in one office.</p><button onClick={() => navigate('connections')}>Explore connections <ArrowUpRight size={13} /></button></div><div className="sidebar-user"><Avatar name={user?.name ?? 'Your account'} color="#c6c9bd" size="small" /><div><strong>{user?.name ?? 'Your account'}</strong><span>Personal workspace</span></div><a href="/signout-with-chatgpt?return_to=/" target="_top" aria-label="Sign out" title="Sign out"><LogOut size={17} /></a></div></div>
    </aside>
    <div className="app-main"><header className="topbar">
      <button className="icon-button mobile-menu" onClick={() => setMobileNav(true)} aria-label="Open navigation"><Menu size={20} /></button>
      <div className="office-selector"><Building2 size={17} /><select aria-label="Select an office" value={selectedId ?? ''} onChange={event => event.target.value ? navigate('office', event.target.value) : navigate('offices')}><option value="">All offices</option>{activeProjects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}{selectedProject?.archived && <option value={selectedProject.id}>{selectedProject.name} · Archived</option>}</select><ChevronDown size={13} /></div>
      <div className="command-search"><Search size={16} /><input aria-label="Find an office or worker" placeholder={detail ? 'Search offices or workers…' : 'Search offices…'} value={commandSearch} onChange={event => setCommandSearch(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') setCommandSearch(''); if (event.key === 'Enter' && searchProjects[0]) navigate('office', searchProjects[0].id); }} />{commandSearch ? <button className="icon-button" aria-label="Clear search" onClick={() => setCommandSearch('')}><X size={13} /></button> : null}
        {query && <div className="command-results">{searchProjects.length > 0 && <div className="command-group-label">Offices</div>}{searchProjects.map(project => <button key={project.id} onClick={() => navigate('office', project.id)}><span className={`command-result-icon theme-${project.theme}`}><Building2 size={15} /></span><div><strong>{project.name}</strong><span>{project.archived ? 'Archived office' : `${project.workerCount} workers`}</span></div><ArrowUpRight size={13} /></button>)}{searchWorkers.length > 0 && <div className="command-group-label">Current office's workers</div>}{searchWorkers.map(worker => <button key={worker.id} onClick={() => { setCommandSearch(''); setTab('office'); setSelectedWorkerId(worker.id); }}><Avatar name={worker.name} color={worker.color} size="small" /><div><strong>{worker.name}</strong><span>{worker.role}</span></div><ArrowUpRight size={13} /></button>)}{!searchProjects.length && !searchWorkers.length && <p>No matching offices or workers.</p>}</div>}
      </div>
      <div className="topbar-actions"><button className="icon-button refresh-workspace" title="Refresh workspace" aria-label="Refresh workspace" onClick={() => { void mutate(async () => {}); }} disabled={busy}><ActivityIcon size={17} /></button><button className={`icon-button attention-bell ${pendingReviews ? 'has-attention' : ''}`} title={`${pendingReviews} pending approvals`} aria-label={`Review ${pendingReviews} pending approvals across your offices`} onClick={() => { navigate('offices'); setReviewOnly(true); }}><Bell size={17} />{pendingReviews > 0 && <span>{pendingReviews > 99 ? '99+' : pendingReviews}</span>}</button>{view === 'office' && detail ? <button className="button button-primary topbar-create" aria-label="Create a new task" title="New task" disabled={detail.project.archived} onClick={() => { setSelectedWorkerId(null); setTab('tasks'); setNewTaskRequest(true); }}><Plus size={16} /><span>New task</span></button> : <button className="button button-primary topbar-create" aria-label="Create a new office" title="New office" onClick={() => setProjectDialog('blank')}><Plus size={16} /><span>New office</span></button>}<Avatar name={user?.name ?? 'You'} color="#c7b7ed" size="small" /></div>
    </header>
      {view === 'offices' && <OfficeOverview projects={projects} onSelect={id => navigate('office', id)} onCreate={template => setProjectDialog(template ?? 'blank')} attentionOnly={reviewOnly} onShowAll={() => setReviewOnly(false)} syncingFailed={listSyncError} />}
      {view === 'connections' && <ConnectionsPage data={connections} mutate={mutate} busy={busy} onConnect={provider => setConnectionDialog(provider ?? 'default')} />}
      {view === 'office' && <>{officeLoading ? <div className="office-loading"><Spinner label="Opening your office" /></div> : officeError || !detail ? <div className="page-content"><button className="inline-link" onClick={() => navigate('offices')}><ArrowLeft size={15} /> All offices</button><Empty icon={<Building2 size={27} />} title="This office couldn't be opened.">{officeError || 'Choose an office from the sidebar to continue.'}</Empty></div> : <div className="office-page"><section className="office-title-block"><div className="office-title-main"><span className={`office-title-icon theme-${detail.project.theme}`}><Building2 size={24} /></span><div><div className="office-title-eyebrow">PROJECT OFFICE <span>•</span> {detail.project.archived ? 'ARCHIVED' : 'PRIVATE'}</div><h1 title={detail.project.name}>{detail.project.name}</h1><p>{detail.project.description || detail.project.goal || 'A dedicated space for your project and its AI team.'}</p></div></div><div className="office-title-actions"><button className="icon-button office-settings" title="Office settings" aria-label="Office settings" onClick={() => setProjectDialog('edit')}><Settings2 size={18} /></button><button className="button button-ghost" onClick={() => setWorkerDialog(true)} disabled={detail.project.archived}><Plus size={16} /> New worker</button></div></section>
        {detail.project.archived && <div className="archived-office-notice"><FolderOpen size={16} /><span>This office is archived. Its conversations and files are preserved.</span><button className="inline-link" onClick={() => setProjectDialog('edit')}>Office settings <ArrowUpRight size={13} /></button></div>}
        <div className="office-summary"><div><span className="summary-icon"><Users size={17} /></span><strong>{detail.workers.length}</strong><span>team members</span></div><div><span className="summary-icon blue"><CircleDot size={17} /></span><strong>{detail.workers.filter(w => w.status === 'working').length}</strong><span>working now</span></div><div><span className="summary-icon amber"><ShieldCheck size={17} /></span><strong>{detail.approvals.filter(a => a.status === 'pending').length}</strong><span>need approval</span></div><div><span className="summary-icon green"><CheckCheck size={17} /></span><strong>{detail.tasks.filter(t => t.status === 'done').length}</strong><span>tasks completed</span></div><span className={`sync-state ${syncError ? 'sync-warning' : ''}`}><i /> {syncError ? 'Connection interrupted · retrying' : 'Updates every few seconds'}</span></div>
        <div className="office-tabbar"><div>{([{ id: 'office', label: 'Office', icon: Building2 }, { id: 'team', label: 'Team', icon: Users }, { id: 'tasks', label: 'Tasks', icon: ListTodo }, { id: 'knowledge', label: 'Knowledge', icon: FolderOpen }, { id: 'approvals', label: 'Approvals', icon: ShieldCheck }] as const).map(item => <button className={tab === item.id ? 'active' : ''} key={item.id} onClick={() => setTab(item.id)}><item.icon size={15} />{item.label}{item.id === 'approvals' && detail.approvals.some(a => a.status === 'pending') && <span>{detail.approvals.filter(a => a.status === 'pending').length}</span>}</button>)}</div><span className="project-isolation-label"><LockKeyhole size={12} /> Dedicated project context</span></div>
        {tab === 'office' ? <div className={`office-live-layout ${selectedWorker ? 'has-worker-selected' : ''}`}><div className="office-center"><div className="scene-heading"><div><span className={`scene-mode ${syncError ? 'sync-warning' : ''}`}><span /> {syncError ? 'LAST KNOWN OFFICE' : 'LIVE OFFICE'}</span><h2>Office floor</h2></div><span><ArrowDownLeft size={13} /> Select a teammate to start</span></div><div className="office-scene-wrap"><Suspense fallback={<div className="scene-loading"><Spinner label="Getting the office ready" /></div>}><OfficeScene workers={detail.workers} selectedWorkerId={selectedWorkerId} onSelectWorker={setSelectedWorkerId} theme={detail.project.theme} /></Suspense></div><div className="scene-footer"><span><span className="legend-dot working" />Working</span><span><span className="legend-dot ready" />Idle / on break</span><span><span className="legend-dot approval" />Needs approval</span><span className="scene-footer-tip"><Command size={12} /> Drag to look around · Scroll to zoom</span></div>
          {!detail.workers.some(w => !!w.connectionId) && <div className="office-connect-banner"><span className="connect-banner-icon"><Sparkles size={21} /></span><div><strong>Connect your team to a model</strong><p>Add a model provider, then choose a model for each teammate.</p></div><button className="button button-soft" onClick={openConnections}>Connect models <ArrowUpRight size={14} /></button></div>}
          <div className="team-strip-heading"><h3>Your team <span>{detail.workers.length}</span></h3><button className="inline-link" onClick={() => setTab('team')}>View everyone <ArrowUpRight size={13} /></button></div><div className="team-strip">{detail.workers.slice(0, 8).map(worker => <button className={selectedWorkerId === worker.id ? 'selected' : ''} key={worker.id} onClick={() => setSelectedWorkerId(worker.id)}><Avatar name={worker.name} color={worker.color} manager={worker.isManager} /><div><strong>{worker.name}</strong><span><i className={`worker-status-dot status-${worker.status}`} />{workerStatusLabels[worker.status]}</span></div><ChevronRight size={13} /></button>)}<button className="team-strip-add" onClick={() => setWorkerDialog(true)}><span><Plus size={17} /></span><strong>Add a teammate</strong></button></div></div><ActivityPanel key={detail.project.id} detail={detail} onSelectWorker={setSelectedWorkerId} onBriefing={() => { void briefing(); }} onReviewApprovals={() => { setSelectedWorkerId(null); setTab('approvals'); }} busy={busy} syncingFailed={syncError} /></div> : <div className="office-section-content">{tab === 'team' && <TeamPanel workers={detail.workers} onSelectWorker={setSelectedWorkerId} onNew={() => setWorkerDialog(true)} />}{tab === 'tasks' && <TaskBoard key={`${detail.project.id}-${taskFilter}`} projectId={detail.project.id} tasks={detail.tasks} workers={detail.workers} mutate={mutate} busy={busy} onApprovals={() => setTab('approvals')} workerFilter={taskFilter} openNewTask={newTaskRequest} onNewTaskHandled={consumeTaskRequest} />}{tab === 'knowledge' && <KnowledgePanel key={detail.project.id} projectId={detail.project.id} memory={detail.memory} files={detail.files} mutate={mutate} busy={busy} />}{tab === 'approvals' && <ApprovalsPanel projectId={detail.project.id} approvals={detail.approvals} workers={detail.workers} mutate={mutate} busy={busy} onTasks={() => setTab('tasks')} />}</div>}
      </div>}</>}
      <footer className="app-footer"><span><Blocks size={12} /> AGENT MANAGEMENT PLATFORM</span><span><LockKeyhole size={11} /> Your projects, kept separate. Your work, kept together.</span></footer>
    </div>
    {selectedWorker && detail && <><button className="drawer-scrim" aria-label="Close worker workspace" onClick={closeDrawer} /><WorkerDrawer key={`${detail.project.id}-${selectedWorker.id}`} projectId={detail.project.id} worker={selectedWorker} connections={connections.connections} tasks={detail.tasks} runs={detail.runs} mutate={mutate} busy={busy} onClose={closeDrawer} onConnect={openConnections} onOpenTasks={id => { setSelectedWorkerId(null); setTaskFilter(id); setTab('tasks'); }} /></>}
    {projectDialog && (projectDialog !== 'edit' || !!detail) && <ProjectDialog key={projectDialog === 'edit' ? `edit-${detail?.project.id}` : `new-${projectDialog}`}  {...(projectDialog === 'edit' && detail ? { project: detail.project } : { initialTemplate: projectDialog === 'edit' ? 'blank' : projectDialog })} onClose={closeProject} onCreated={id => id ? navigate('office', id) : navigate('offices')} mutate={mutate} busy={busy} />}
    {workerDialog && detail && <Modal title="Meet your next teammate" subtitle="A focused role, a model of your choice, and a conversation of its own." onClose={closeWorkerDialog}><WorkerForm projectId={detail.project.id} connections={connections.connections} mutate={mutate} busy={busy} onDone={closeWorkerDialog} onConnect={openConnections} /></Modal>}
    {connectionDialog && <ConnectionDialog provider={connectionDialog === 'default' ? 'openai' : connectionDialog} ready={connections.secretStorageReady} mutate={mutate} busy={busy} onClose={closeConnection} />}
    {toast && <div className={`toast ${toast.error ? 'toast-error' : ''}`} role={toast.error ? 'alert' : 'status'}><span>{toast.error ? <Bell size={17} /> : <Check size={17} />}</span><p>{toast.text}</p><button aria-label="Dismiss notification" onClick={() => setToast(null)}><X size={16} /></button></div>}
  </div>;
}
