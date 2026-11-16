import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Activity as ActivityIcon, ArrowLeft, ArrowRight, ArrowUpRight, BarChart3, Bell, Building2, CalendarDays, Check, ChevronDown, Cpu, FileCheck2, FolderOpen, Grid2X2, List, ListTodo, LockKeyhole, LogOut, Menu, MoreHorizontal, Moon, Plus, Search, Settings2, ShieldCheck, SlidersHorizontal, Sun, Users, X } from 'lucide-react';
import type { ConnectionsResponse, DesktopStatus, OfficeTemplate, Project, ProjectDetail, Provider, SendResponse, User, Worker } from '@amp/office-contracts';
import { api, json, RequestError, type Mutate } from './api';
import { officeAlerts } from './attention';
import { assistedTestModelLabel, assistedTestNotice, assistedTestModelNotice } from './external-test';
import { Badge, Empty, Modal, Spinner } from './components/ui';
import { ProjectDialog } from './components/ProjectDialog';
import { AgentDirectory } from './components/AgentDirectory';
import { AgentEditor } from './components/AgentEditor';
import { AgentAvatar } from './components/AgentAvatar';
import { ConnectionDialog, ConnectionsPage } from './components/ConnectionsPage';
import { ApprovalsPanel, TaskBoard } from './components/TaskBoard';
import { DesktopWorkflows } from './components/DesktopWorkflows';
import { KnowledgePanel } from './components/KnowledgePanel';
import { WorkerDrawer } from './components/WorkerDrawer';
import { OfficeActivity, OfficeMeetings, OfficeReports } from './components/OfficePages';
import { ResultsPage } from './components/ResultsPage';
import { DesktopPermissions } from './components/DesktopConnections';
import { connectionDescription } from './desktop';
import { activateCommandTarget, firstCommandTarget, type CommandTarget } from './command-search';
import { officePaletteOptions } from './office-palettes';
import { bindPreviewUnloadGuard, confirmLeavePreview } from './preview-unsaved';
import './desktop.css';
const OfficeScene = lazy(async () => ({ default: (await import('./components/OfficeScene')).OfficeScene }));

type MainView = 'offices' | 'office' | 'connections';
type OfficeTab = 'office' | 'agents' | 'tasks' | 'activity' | 'meetings' | 'reports' | 'results' | 'settings' | 'approvals';
const navigation = [
  { id: 'office', label: 'Office', icon: Building2 },
  { id: 'agents', label: 'Agents', icon: Users },
  { id: 'tasks', label: 'Tasks', icon: ListTodo },
  { id: 'activity', label: 'Activity', icon: ActivityIcon },
  { id: 'meetings', label: 'Meetings', icon: CalendarDays },
  { id: 'reports', label: 'Reports', icon: BarChart3 },
  { id: 'results', label: 'Results', icon: FileCheck2 },
] as const;
function readRoute(): { view: MainView; projectId: string | null; tab: OfficeTab } {
  if (window.location.hash === '#/connections') return { view: 'connections', projectId: null, tab: 'settings' };
  const match = window.location.hash.match(/^#\/office\/([a-zA-Z0-9-]{1,100})(?:\/(agents|tasks|activity|meetings|reports|results|settings|approvals))?$/);
  return match ? { view: 'office', projectId: match[1]!, tab: (match[2] as OfficeTab | undefined) ?? 'office' } : { view: 'offices', projectId: null, tab: 'office' };
}

function OfficeOverview({ projects, onSelect, onCreate, onSettings, onReview, attentionOnly = false, onShowAll, syncingFailed }: { projects: Project[]; onSelect: (id: string) => void; onCreate: (template?: OfficeTemplate) => void; onSettings: (id: string) => void; onReview: (id: string) => void; attentionOnly?: boolean; onShowAll: () => void; syncingFailed: boolean }) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All');
  const [archived, setArchived] = useState(false);
  const [sort, setSort] = useState('newest');
  const [list, setList] = useState(false);
  const active = projects.filter(project => !project.archived);
  const categories = [...new Set(active.flatMap(project => project.categories ?? []))];
  const shown = projects.filter(project => project.archived === (attentionOnly ? false : archived)
    && (!attentionOnly || project.pendingApprovalCount > 0)
    && (category === 'All' || (project.categories ?? []).includes(category))
    && `${project.name} ${project.description} ${(project.categories ?? []).join(' ')}`.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name) : Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return <main className="page-content organizations-page">
    <div className="page-heading"><div><h1>Organizations</h1><p>Each organization is an independent virtual company with its own agents, office and settings. Choose one to enter, or create a new one.</p></div><button className="button button-primary" onClick={() => onCreate()}><Plus size={16} /> Create New Organization</button></div>
    {syncingFailed && <div className="inline-warning" role="status">Connection interrupted. Showing the last saved status and retrying.</div>}
    <div className="organization-stats">{[
      { icon: Building2, label: 'Organizations', value: active.length },
      { icon: Users, label: 'Employees', value: active.reduce((sum, project) => sum + project.workerCount, 0) },
      { icon: Grid2X2, label: 'Departments', value: active.reduce((sum, project) => sum + (project.departmentCount ?? 0), 0) },
      { icon: ActivityIcon, label: 'Active runs', value: active.reduce((sum, project) => sum + project.runningCount, 0) },
    ].map(item => <div className="organization-stat" key={item.label}><span className="stat-icon"><item.icon size={19} /></span><div><span>{item.label}</span><strong>{item.value}</strong></div></div>)}</div>
    <div className="organization-toolbar"><label className="search-field"><Search size={16} /><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search by name, category or description..." aria-label="Search organizations" /></label><div className="organization-view-controls"><button className="button button-ghost" onClick={() => setArchived(!archived)}>{archived ? 'Active organizations' : 'Archive'}</button><select value={sort} onChange={event => setSort(event.target.value)} aria-label="Sort organizations"><option value="newest">Newest first</option><option value="name">Name A–Z</option></select><button className={`icon-button ${!list ? 'active' : ''}`} aria-label="Grid view" aria-pressed={!list} onClick={() => setList(false)}><Grid2X2 size={17} /></button><button className={`icon-button ${list ? 'active' : ''}`} aria-label="List view" aria-pressed={list} onClick={() => setList(true)}><List size={18} /></button></div></div>
    <div className="organization-filters">{['All', ...categories].map(item => <button key={item} className={`filter-chip ${category === item ? 'active' : ''}`} onClick={() => setCategory(item)}>{item}<span>{item === 'All' ? active.length : active.filter(project => (project.categories ?? []).includes(item)).length}</span></button>)}{attentionOnly && <button className="filter-chip active" onClick={onShowAll}>Pending approval <X size={12} /></button>}</div>
    {shown.length ? <div className={`organization-grid ${list ? 'is-list' : ''}`}>{shown.map(project => <article className="organization-card" key={project.id}>
      <div className="organization-card-top"><span className={`organization-icon theme-${project.theme}`}>{project.name.trim().slice(0, 1).toUpperCase()}</span><div><button className="organization-name" onClick={() => onSelect(project.id)}>{project.name}</button><div className="organization-card-meta"><span className={`organization-status ${project.runningCount ? 'running' : 'idle'}`}><i />{project.isTestOffice ? 'Assisted test' : project.archived ? 'Archived' : project.runningCount ? 'Active' : 'Idle'}</span><span><CalendarDays size={12} />{new Date(project.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span></div></div><button className="icon-button" aria-label={`Settings for ${project.name}`} onClick={() => onSettings(project.id)}><MoreHorizontal size={18} /></button></div>
      <div className="organization-categories">{(project.categories ?? []).map(item => <span key={item}>{item}</span>)}</div>
      {project.description && <p className="organization-description">{project.description}</p>}
      <div className="organization-card-stats"><div><span><Users size={14} />Employees</span><strong>{project.workerCount}</strong></div><div><span><Grid2X2 size={14} />Departments</span><strong>{project.departmentCount ?? 0}</strong></div></div>
      <button className="organization-enter" onClick={() => onSelect(project.id)}>Enter organization <ArrowRight size={15} /></button>
      {project.pendingApprovalCount > 0 && <button className="organization-approval-count" onClick={() => onReview(project.id)}><ShieldCheck size={13} />Review {project.pendingApprovalCount} pending approvals<ArrowRight size={13} /></button>}
    </article>)}</div> : <Empty icon={<Building2 size={28} />} title={search ? 'No matching organizations' : attentionOnly ? 'No pending approvals' : archived ? 'No archived organizations' : 'Create your first organization'} action={<button className="button button-primary" onClick={() => onCreate()}><Plus size={15} /> Create organization</button>}>{search ? 'Try another name or category.' : 'Each organization gets its own office, Manager and independent project context.'}</Empty>}
  </main>;
}

function AttentionPanel({ detail, onOpenWorker, onApprovals }: { detail: ProjectDetail; onOpenWorker: (id: string) => void; onApprovals: () => void }) {
  const alerts = officeAlerts(detail);
  return <div className="attention-content"><div className="attention-caption"><ShieldCheck size={15} /><span>System notices from this office's recorded activity.</span></div>{alerts.length ? alerts.map(alert => <article className={`attention-item attention-${alert.kind}`} key={alert.key}><div><strong>{alert.workerName}</strong><Badge tone={alert.kind === 'error' ? 'red' : 'amber'}>{alert.kind === 'approval' ? 'Approval' : alert.kind === 'provider_action' ? 'Provider action' : 'Issue'}</Badge></div><h3>{alert.title}</h3><p>{alert.detail}</p><button className="button button-ghost" onClick={() => alert.kind === 'approval' ? onApprovals() : alert.workerId && onOpenWorker(alert.workerId)}>{alert.kind === 'approval' ? 'Review proposal' : 'Open agent'}<ArrowUpRight size={14} /></button></article>) : <Empty icon={<ShieldCheck size={24} />} title="No pending issues">Approvals and agent problems will appear here as they are recorded.</Empty>}</div>;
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
  const [desktopMode, setDesktopMode] = useState(false);
  const [desktopRefreshError, setDesktopRefreshError] = useState('');
  const [officeData, setDetail] = useState<ProjectDetail | null>(null);
  const [officeLoading, setOfficeLoading] = useState(false);
  const [officeError, setOfficeError] = useState('');
  const [syncError, setSyncError] = useState(false);
  const [listSyncError, setListSyncError] = useState(false);
  const [tab, setTab] = useState<OfficeTab>(initial.tab);
  const [selectedWorkerId, setSelectedWorkerId] = useState<string | null>(null);
  const [drawerInitialTab, setDrawerInitialTab] = useState<'overview' | 'chat'>('overview');
  const [taskFilter, setTaskFilter] = useState('');
  const [taskToOpen, setTaskToOpen] = useState<string | null>(null);
  const [projectDialog, setProjectDialog] = useState<OfficeTemplate | 'edit' | null>(null);
  const [workerDialog, setWorkerDialog] = useState(false);
  const [editingWorkerId, setEditingWorkerId] = useState<string | null>(null);
  const [editorTab, setEditorTab] = useState<'profile' | 'avatar' | 'instructions' | 'model'>('profile');
  const [avatarsOpen, setAvatarsOpen] = useState(false);
  const [attentionOpen, setAttentionOpen] = useState(false);
  const [layoutOpen, setLayoutOpen] = useState(false);
  const [focusWorkerId, setFocusWorkerId] = useState<string | null>(null);
  const [focusToken, setFocusToken] = useState(0);
  const [settingsTab, setSettingsTab] = useState<'general' | 'models' | 'knowledge'>('general');
  const [darkMode, setDarkMode] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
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
  const closeWorkerDialog = useCallback(() => { setWorkerDialog(false); setEditingWorkerId(null); }, []);
  const closeConnection = useCallback(() => setConnectionDialog(null), []);
  const closeDrawer = useCallback(() => setSelectedWorkerId(null), []);
  const consumeTaskRequest = useCallback(() => setNewTaskRequest(false), []);
  const consumeTaskOpen = useCallback(() => setTaskToOpen(null), []);
  function navigate(next: MainView, id: string | null = null, nextTab: OfficeTab = 'office') {
    const hash = next === 'office' && id ? `#/office/${id}${nextTab === 'office' ? '' : '/' + nextTab}` : `#/${next}`;
    if (window.location.hash !== hash && !confirmLeavePreview()) return false;
    setView(next); setSelectedId(next === 'office' ? id : null); setTab(nextTab);
    setMobileNav(false); setSelectedWorkerId(null); setEditingWorkerId(null); setWorkerDialog(false);
    setReviewOnly(false); setCommandSearch(''); setNewTaskRequest(false); setTaskToOpen(null); setAttentionOpen(false);
    if (window.location.hash !== hash) window.history.pushState(null, '', hash);
    window.dispatchEvent(new Event('office-route-accepted'));
    return true;
  }
  function goTab(next: OfficeTab) { return !!selectedId && navigate('office', selectedId, next); }
  useEffect(() => { setProjectDialog(null); setWorkerDialog(false); setEditingWorkerId(null); setConnectionDialog(null); setAvatarsOpen(false); setAttentionOpen(false); setLayoutOpen(false); }, [selectedId, view]);
  useEffect(() => {
    let acceptedHash = window.location.hash;
    const remember = () => { acceptedHash = window.location.hash; };
    const handle = () => {
      if (window.location.hash !== acceptedHash && !confirmLeavePreview()) { window.history.replaceState(null, '', acceptedHash); return; }
      acceptedHash = window.location.hash;
      const route = readRoute(); setView(route.view); setSelectedId(route.projectId); setTab(route.tab); setMobileNav(false); setCommandSearch(''); setNewTaskRequest(false); setTaskToOpen(null); setSelectedWorkerId(null); setEditingWorkerId(null); setAttentionOpen(false);
    };
    window.addEventListener('office-route-accepted', remember);
    window.addEventListener('hashchange', handle);
    window.addEventListener('popstate', handle);
    const unbindUnload = bindPreviewUnloadGuard(window);
    return () => { window.removeEventListener('office-route-accepted', remember); window.removeEventListener('hashchange', handle); window.removeEventListener('popstate', handle); unbindUnload(); };
  }, []);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); searchInput.current?.focus(); } };
    window.addEventListener('keydown', shortcut); return () => window.removeEventListener('keydown', shortcut);
  }, []);
  const expireSession = useCallback(() => {
    sessionEpoch.current += 1;
    authRef.current = 'signed-out';
    userIdRef.current = null;
    projectListAbort.current?.abort();
    setAuth('signed-out'); setUser(null); setProjects([]); setDetail(null); setListSyncError(false);
    setConnections({ connections: [], secretStorageReady: false });
    setDesktopMode(false); setDesktopRefreshError('');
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
  const refreshDesktop = useCallback(async () => {
    if (!desktopMode || authRef.current !== 'signed-in') return;
    const epoch = sessionEpoch.current;
    const data = await api<ConnectionsResponse>('/api/connections');
    if (epoch === sessionEpoch.current && authRef.current === 'signed-in') { setConnections(data); setDesktopRefreshError(''); }
  }, [desktopMode]);
  const refreshAgentModels = useCallback(async () => {
    const epoch = sessionEpoch.current, owner = userIdRef.current;
    if (!desktopMode || authRef.current !== 'signed-in' || !owner) return;
    try {
      await api('/api/desktop/models/refresh', json('POST', {}));
      if (epoch === sessionEpoch.current && authRef.current === 'signed-in' && owner === userIdRef.current) await refreshDesktop();
    } catch (error) {
      if (epoch === sessionEpoch.current && error instanceof RequestError && error.status === 401) expireSession();
      throw error;
    }
  }, [desktopMode, expireSession, refreshDesktop]);
  useEffect(() => {
    if (!desktopMode || auth !== 'signed-in') return;
    let stopped = false, inFlight = false;
    let providerSnapshot = '';
    const controller = new AbortController();
    async function poll() {
      if (stopped || inFlight || document.hidden) return;
      inFlight = true;
      try {
        const status = await api<DesktopStatus>('/api/desktop/status', { signal: controller.signal });
        if (!stopped) {
          const snapshot = JSON.stringify(status.providers.map(provider => [provider.provider, provider.status, provider.authMode, provider.account, provider.models, provider.modelCatalog, provider.modelDescriptors]));
          if (providerSnapshot !== snapshot) {
            const data = await api<ConnectionsResponse>('/api/connections', { signal: controller.signal });
            if (!stopped) { setConnections(data); providerSnapshot = snapshot; }
          } else setConnections(current => ({ ...current, desktop: status }));
          setDesktopRefreshError('');
        }
      } catch (error) {
        if (!stopped) {
          if (error instanceof RequestError && error.status === 401) expireSession();
          else setDesktopRefreshError(error instanceof Error ? error.message : 'Local runtime status is unavailable.');
        }
      } finally { inFlight = false; }
    }
    const timer = window.setInterval(() => { void poll(); }, 4_000);
    function visibility() { if (!document.hidden) void poll(); }
    document.addEventListener('visibilitychange', visibility);
    return () => { stopped = true; controller.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', visibility); };
  }, [desktopMode, auth, expireSession]);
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
        const session = await api<{ user: User; desktop?: boolean }>('/api/session');
        if (cancelled) return;
        setUser(session.user); setDesktopMode(session.desktop === true);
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
    setDetail(null); setSelectedWorkerId(null); setTab(readRoute().tab); setTaskFilter(''); setTaskToOpen(null); setFocusWorkerId(null); setOfficeError(''); setSyncError(false);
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
  const externalTestMode = detail?.project.isTestOffice === true;
  const externalTestRuns = detail?.externalTest?.runs ?? [];
  const editingWorker = detail?.workers.find(worker => worker.id === editingWorkerId);
  const alerts = detail ? officeAlerts(detail) : [];
  const pageTitle = view === 'offices' ? 'Agentic Office' : view === 'connections' ? 'Settings' : ({ office: 'Virtual Office', agents: 'Agents', tasks: 'Tasks', activity: 'Activity', meetings: 'Meetings', reports: 'Reports', results: 'Results', settings: 'Settings', approvals: 'Approvals' } satisfies Record<OfficeTab, string>)[tab];
  const officeInitials = (selectedProject?.name ?? 'David Offices').split(/\s+/).map(word => word[0]).join('').slice(0, 2).toUpperCase() || 'DO';
  const runtimeProviders = detail ? [...new Set(detail.workers.filter(worker => worker.connectionId).map(worker => { const connection = connections.connections.find(candidate => candidate.id === worker.connectionId); return connection?.desktopProvider ? connectionDescription(connection) : worker.provider; }).filter(Boolean))].join(' + ') : '';
  const activeProjects = projects.filter(p => !p.archived);
  const query = commandSearch.trim().toLowerCase();
  const searchProjects = query ? projects.filter(project => `${project.name} ${project.description}`.toLowerCase().includes(query)).slice(0, 6) : [];
  const searchWorkers = query ? (detail?.workers ?? []).filter(worker => `${worker.name} ${worker.role}`.toLowerCase().includes(query)).slice(0, 6) : [];
  const searchTasks = query ? (detail?.tasks ?? []).filter(task => `${task.title} ${task.description}`.toLowerCase().includes(query)).slice(0, 4) : [];
  const searchPages = query && detail ? navigation.filter(item => item.label.toLowerCase().includes(query)) : [];
  function activateSearch(target: CommandTarget | null) {
    activateCommandTarget(target, {
      organization: id => navigate('office', id),
      worker: id => { setCommandSearch(''); openWorker(id); },
      task: openTask,
      page: id => { const page = navigation.find(item => item.id === id); if (page) goTab(page.id); },
    });
  }
  const pendingReviews = activeProjects.reduce((count, project) => count + project.pendingApprovalCount, 0) + (connections.desktop?.permissions.length ?? 0);
  function openConnections() { setWorkerDialog(false); setEditingWorkerId(null); setSelectedWorkerId(null); setSettingsTab('models'); if (selectedId) goTab('settings'); else navigate('connections'); }
  function openWorkerResult(id: string) { setDrawerInitialTab('chat'); setSelectedWorkerId(id); }
  function openTask(id: string) { if (!goTab('tasks')) return; setSelectedWorkerId(null); setTaskFilter(''); setTaskToOpen(id); }
  function openWorker(id: string) { setDrawerInitialTab('overview'); setSelectedWorkerId(id); }
  function editWorker(worker: Worker, initialTab: 'profile' | 'avatar' | 'instructions' | 'model' = 'profile') { setSelectedWorkerId(null); setEditorTab(initialTab); setEditingWorkerId(worker.id); setWorkerDialog(false); }
  function addWorker() { setEditorTab('profile'); setEditingWorkerId(null); setWorkerDialog(true); }
  function locateWorker(id: string) { if (!goTab('office')) return; setSelectedWorkerId(null); setFocusWorkerId(id); setFocusToken(value => value + 1); }
  function openWorkerTasks(id: string) { if (!goTab('tasks')) return; setSelectedWorkerId(null); setTaskFilter(id); }
  function assignWorker(id: string) { if (!goTab('tasks')) return; setSelectedWorkerId(null); setTaskFilter(id); setNewTaskRequest(true); }
  function newTask() { if (!goTab('tasks')) return; setSelectedWorkerId(null); setTaskFilter(''); setNewTaskRequest(true); }

  async function briefing() {
    if (!detail) return;
    if (externalTestMode) { const testManager = detail.workers.find(worker => worker.isManager); if (testManager) openWorkerResult(testManager.id); setToast({ text: 'Ask this test manager through the connected ChatGPT conversation.', error: false }); return; }
    const manager = detail.workers.find(w => w.isManager);
    if (!manager) { setToast({ text: 'Add a manager to this office to request a team briefing.', error: true }); return; }
    setDrawerInitialTab('chat'); setSelectedWorkerId(manager.id);
    if (!manager.connectionId || !manager.model) return;
    if (briefingRequest.current?.projectId !== detail.project.id || briefingRequest.current.workerId !== manager.id) briefingRequest.current = { projectId: detail.project.id, workerId: manager.id, requestId: crypto.randomUUID() };
    const requestId = briefingRequest.current.requestId;
    await mutate(async () => { await api<SendResponse>(`/api/projects/${detail.project.id}/manager/briefing`, json('POST', { requestId })); briefingRequest.current = null; }, 'Team briefing requested');
  }
  if (auth === 'loading') return <div className="app-gate"><span className="brand-symbol">DO</span><h1>Agentic Office</h1><Spinner label="Opening your workspace" /></div>;
  if (auth === 'signed-out') return <div className="signin-page"><div className="signin-content"><span className="brand-symbol">DO</span><h1>Agentic Office</h1><p>Sign in to open your organizations, AI teams and project offices.</p><a href="/signin-with-chatgpt?return_to=/" target="_top" className="button button-primary">Sign in with ChatGPT <ArrowRight size={16} /></a><small>Your model connections are configured separately after sign-in.</small></div></div>;
  if (auth === 'error') return <div className="app-gate"><span className="brand-symbol">DO</span><h1>Could not open your workspace</h1><p>{bootError}</p><button className="button button-primary" onClick={() => window.location.reload()}>Try again</button></div>;
  return <div className={`app-shell${externalTestMode ? ' has-assisted-test' : ''}`} data-theme={darkMode ? 'dark' : 'light'}>
    {mobileNav && <button className="nav-scrim" aria-label="Close navigation" onClick={() => setMobileNav(false)} />}
    <aside className={`sidebar ${mobileNav ? 'sidebar-open' : ''}`}>
      <button className="brand" onClick={() => navigate('offices')} aria-label="All organizations" title="All organizations"><span className="brand-symbol">{officeInitials}</span></button>
      <nav className="main-nav" aria-label="Office navigation">{navigation.map(item => <button key={item.id} className={view === 'office' && (tab === item.id || item.id === 'tasks' && tab === 'approvals') ? 'active' : ''} onClick={() => { const id = selectedId ?? activeProjects[0]?.id; if (id) navigate('office', id, item.id); else setProjectDialog('blank'); }} title={item.label}><item.icon size={21} /><span className="rail-label">{item.label}</span></button>)}</nav>
      <div className="rail-settings"><button className={`rail-settings-button ${view === 'connections' || view === 'office' && tab === 'settings' ? 'active' : ''}`} onClick={() => selectedId ? goTab('settings') : navigate('connections')} title="Settings"><Settings2 size={21} /><span>Settings</span></button></div>
    </aside>
    <div className="app-main">
      <header className="topbar">
        <button className="icon-button mobile-menu" onClick={() => setMobileNav(true)} aria-label="Open navigation"><Menu size={20} /></button>
        <strong className="topbar-page-title">{pageTitle}</strong>
        <div className="office-selector"><Building2 size={13} /><select aria-label="Choose organization" value={selectedId ?? ''} onChange={event => event.target.value ? navigate('office', event.target.value) : navigate('offices')}><option value="">Organizations</option>{activeProjects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}{selectedProject?.archived && <option value={selectedProject.id}>{selectedProject.name} · Archived</option>}</select><ChevronDown size={12} /></div>
        <div className="command-search"><Search size={15} /><input ref={searchInput} aria-label="Search agents, tasks and pages" placeholder="Search agents, tasks, pages..." value={commandSearch} onChange={event => setCommandSearch(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') setCommandSearch(''); if (event.key === 'Enter') { event.preventDefault(); activateSearch(firstCommandTarget({ projects: searchProjects, workers: searchWorkers, tasks: searchTasks, pages: searchPages })); } }} />{query ? <button className="icon-button" aria-label="Clear search" onClick={() => setCommandSearch('')}><X size={13} /></button> : <kbd>Ctrl K</kbd>}
          {query && <div className="command-results">{searchProjects.length > 0 && <div className="command-group-label">Organizations</div>}{searchProjects.map(project => <button key={project.id} onClick={() => activateSearch({ kind: 'organization', id: project.id })}><Building2 size={16} /><div><strong>{project.name}</strong><span>{project.workerCount} employees</span></div><ArrowUpRight size={13} /></button>)}{searchWorkers.length > 0 && <div className="command-group-label">Agents</div>}{searchWorkers.map(worker => <button key={worker.id} onClick={() => activateSearch({ kind: 'worker', id: worker.id })}><AgentAvatar name={worker.name} color={worker.color} avatar={worker.avatar} size={30} /><div><strong>{worker.name}</strong><span>{worker.jobTitle || worker.role}</span></div><ArrowUpRight size={13} /></button>)}{searchTasks.map(task => <button key={task.id} onClick={() => activateSearch({ kind: 'task', id: task.id })}><ListTodo size={16} /><div><strong>{task.title}</strong><span>{task.status.replace('_', ' ')}</span></div><ArrowUpRight size={13} /></button>)}{searchPages.map(item => <button key={item.id} onClick={() => activateSearch({ kind: 'page', id: item.id })}><item.icon size={16} /><strong>{item.label}</strong></button>)}{!searchProjects.length && !searchWorkers.length && !searchTasks.length && !searchPages.length && <p>No matching organizations, agents or tasks.</p>}</div>}
        </div>
        <div className="topbar-actions"><span className={`runtime-status ${syncError || listSyncError || desktopRefreshError ? 'is-warning' : ''}`} title="Office connection status"><i />{syncError || listSyncError || desktopRefreshError ? 'Reconnecting' : desktopMode ? 'This computer' : 'Online'}</span><span className="runtime-provider" title={runtimeProviders || `${connectedCount} connected provider accounts`}><Cpu size={13} />{externalTestMode ? 'ChatGPT · assisted test' : runtimeProviders || (connectedCount ? desktopMode ? 'Local connections' : 'Provider APIs' : 'No provider')}</span><button className="icon-button attention-bell" aria-label={`Review ${pendingReviews} pending approvals across all organizations`} title="Approvals and alerts" onClick={() => { if (connections.desktop?.permissions.length) document.getElementById('desktop-permissions')?.focus(); else { navigate('offices'); setReviewOnly(true); } }}><Bell size={16} />{pendingReviews > 0 && <span>{pendingReviews}</span>}</button>{detail ? <button className="button button-primary topbar-create" aria-label="New task" title="New task" disabled={detail.project.archived} onClick={newTask}><Plus size={15} /><span>New task</span></button> : <button className="button button-primary topbar-create" aria-label="New organization" title="New organization" onClick={() => setProjectDialog('blank')}><Plus size={15} /><span>New organization</span></button>}<button className="icon-button theme-toggle" onClick={() => setDarkMode(!darkMode)} aria-label={darkMode ? 'Use light theme' : 'Use dark theme'} title={darkMode ? 'Light theme' : 'Dark theme'}>{darkMode ? <Sun size={16} /> : <Moon size={16} />}</button></div>
      </header>
      {view === 'offices' && <OfficeOverview projects={projects} onSelect={id => navigate('office', id)} onCreate={template => setProjectDialog(template ?? 'blank')} onSettings={id => navigate('office', id, 'settings')} onReview={id => navigate('office', id, 'approvals')} attentionOnly={reviewOnly} onShowAll={() => setReviewOnly(false)} syncingFailed={listSyncError} />}
      {view === 'connections' && <div className="settings-page"><ConnectionsPage data={connections} mutate={mutate} busy={busy} onConnect={provider => setConnectionDialog(provider ?? 'default')} onRefreshDesktop={refreshDesktop} desktopRefreshError={desktopRefreshError} /><div className="account-bar"><span><LockKeyhole size={14} />{desktopMode ? 'Saved on this computer · Local desktop' : `${user?.name} · Private account`}</span>{!desktopMode && <a href="/signout-with-chatgpt?return_to=/" target="_top"><LogOut size={14} />Sign out</a>}</div></div>}
      {view === 'office' && detail && externalTestMode && <div className="external-test-banner" role="status"><Cpu size={18} /><div><strong>{assistedTestModelLabel}</strong><p>{detail.externalTest?.office.closedAt ? 'This assisted-test session is closed. Saved responses and results remain available.' : assistedTestNotice}</p><small>{assistedTestModelNotice}</small></div><span>TEST OFFICE</span></div>}
      {view === 'office' && (officeLoading ? <div className="office-loading"><Spinner label="Opening organization" /></div> : officeError || !detail ? <main className="page-content"><button className="button button-ghost" onClick={() => navigate('offices')}><ArrowLeft size={15} />Organizations</button><Empty icon={<Building2 size={27} />} title="Organization unavailable">{officeError || 'Select an organization to open its office.'}</Empty></main> : <>
        {detail.project.archived && <div className="archived-office-notice"><FolderOpen size={15} /><span>This organization is archived.</span><button className="text-button" onClick={() => setProjectDialog('edit')}>Restore organization</button></div>}
        {tab === 'office' && <main className="office-stage-page">
          <div className="office-status-hud">{[
            { label: 'Working', count: detail.workers.filter(worker => worker.status === 'working').length, color: '#3b82f6' },
            { label: 'Waiting', count: detail.workers.filter(worker => worker.status === 'waiting_approval').length, color: '#d8b335' },
            { label: 'Blocked', count: detail.workers.filter(worker => worker.status === 'error').length, color: '#e46477' },
            { label: 'Paused', count: detail.workers.filter(worker => worker.status === 'paused').length, color: '#9b83cb' },
            { label: 'Completed', count: detail.tasks.filter(task => task.status === 'done').length, color: '#52a891' },
            { label: 'Available', count: detail.workers.filter(worker => worker.status === 'idle').length, color: '#42a35c' },
          ].map(status => <span className="status-chip" key={status.label}><i style={{ background: status.color }} /><strong>{status.count}</strong>{status.label}</span>)}<button className="status-chip office-manager-button" onClick={() => { const manager = detail.workers.find(worker => worker.isManager); if (manager) openWorker(manager.id); }}><Users size={12} />Manager</button>{alerts.length > 0 && <button className="status-chip status-attention" onClick={() => setAttentionOpen(true)}><Bell size={12} />{alerts.length} need attention</button>}</div>
          <button className="button button-ghost office-layout-action" onClick={() => setLayoutOpen(true)}><SlidersHorizontal size={13} />Edit layout</button>
          <Suspense fallback={<div className="scene-loading"><Spinner label="Loading office" /></div>}><OfficeScene workers={detail.workers} selectedWorkerId={selectedWorkerId ?? focusWorkerId} onSelectWorker={openWorker} focusWorkerId={focusWorkerId} focusToken={focusToken} theme={detail.project.theme} /></Suspense>
        </main>}
        {tab === 'agents' && <AgentDirectory detail={detail} onAdd={addWorker} onEdit={worker => editWorker(worker)} onLocate={locateWorker} onAssign={assignWorker} onOpen={openWorker} onAvatars={() => setAvatarsOpen(true)} />}
        {tab === 'tasks' && <div className="page-content tasks-page"><div className="page-heading"><div><h1>Tasks</h1><p>Plan, assign and review work across your organization.</p></div></div><div className="page-tabs"><button className="active">Task board</button><button onClick={() => goTab('approvals')}>Approvals <span>{detail.approvals.filter(approval => approval.status === 'pending').length}</span></button></div><TaskBoard key={`${detail.project.id}-${taskFilter}`} projectId={detail.project.id} tasks={detail.tasks} workers={detail.workers} runs={detail.runs} mutate={mutate} busy={busy} onApprovals={() => goTab('approvals')} workerFilter={taskFilter} externalTestMode={externalTestMode} openNewTask={newTaskRequest} onNewTaskHandled={consumeTaskRequest} initialTaskId={taskToOpen} onInitialTaskHandled={consumeTaskOpen} />{desktopMode && !externalTestMode && <DesktopWorkflows key={detail.project.id} projectId={detail.project.id} workers={detail.workers} tasks={detail.tasks} />}</div>}
        {tab === 'approvals' && <div className="page-content approvals-page"><div className="page-heading"><div><h1>Approvals</h1><p>Review the exact proposed action before an agent starts it.</p></div><button className="button button-ghost" onClick={() => goTab('tasks')}><ArrowLeft size={14} />Task board</button></div><ApprovalsPanel projectId={detail.project.id} approvals={detail.approvals} workers={detail.workers} tasks={detail.tasks} runs={detail.runs} onOpenTask={openTask} mutate={mutate} busy={busy} onTasks={() => goTab('tasks')} /></div>}
        {tab === 'activity' && <OfficeActivity detail={detail} onOpenWorker={openWorker} onApprovals={() => goTab('approvals')} />}
        {tab === 'meetings' && <OfficeMeetings detail={detail} mutate={mutate} busy={busy} onOpenTask={openTask} onApprovals={() => goTab('approvals')} />}
        {tab === 'reports' && <OfficeReports detail={detail} onBriefing={() => { void briefing(); }} onOpenWorker={openWorker} onOpenResult={openWorkerResult} busy={busy} /> }
        {tab === 'results' && <ResultsPage detail={detail} mutate={mutate} busy={busy} onOpenWorker={openWorkerResult} onOpenTasks={id => id ? openTask(id) : goTab('tasks')} onOpenKnowledge={() => { setSettingsTab('knowledge'); goTab('settings'); }} />}
        {tab === 'settings' && <main className="page-content settings-page"><div className="page-heading"><div><h1>Settings</h1><p>Manage your organization, AI providers and shared context.</p></div><button className="button button-ghost" onClick={() => setProjectDialog('edit')}><Settings2 size={14} />Edit organization</button></div><div className="page-tabs settings-tabs">{([{ id: 'general', title: 'General' }, { id: 'models', title: 'AI Integration' }, { id: 'knowledge', title: 'Knowledge & files' }] as const).map(item => <button key={item.id} className={settingsTab === item.id ? 'active' : ''} onClick={() => setSettingsTab(item.id)}>{item.title}</button>)}</div>
          {settingsTab === 'general' && <><section className="settings-card"><div className="settings-card-heading"><Building2 size={18} /><div><h2>{detail.project.name}</h2><p>{detail.project.description || 'Independent project organization'}</p></div></div><dl className="settings-definition"><div><dt>Categories</dt><dd>{detail.project.categories?.join(', ') || 'Not categorized'}</dd></div><div><dt>Project goal</dt><dd>{detail.project.goal || 'No goal set'}</dd></div><div><dt>Repository</dt><dd>{detail.project.repositoryUrl ? <a href={detail.project.repositoryUrl} target="_blank" rel="noreferrer">{detail.project.repositoryUrl}</a> : 'Not linked'}</dd></div><div><dt>Access</dt><dd><LockKeyhole size={13} />{desktopMode ? 'Local desktop · This computer' : `Private · ${user?.name}`}</dd></div></dl><button className="button button-primary" onClick={() => setProjectDialog('edit')}>Edit organization</button></section><section className="settings-card"><h2>Team management</h2><p>Each agent has a role, department, reporting manager and workspace.</p><button className="button button-ghost" onClick={() => goTab('agents')}>Manage agents<ArrowRight size={14} /></button></section><div className="account-bar"><span><LockKeyhole size={14} />{desktopMode ? 'Saved on this computer · No automatic cloud synchronization' : user?.email}</span>{!desktopMode && <a href="/signout-with-chatgpt?return_to=/" target="_top"><LogOut size={14} />Sign out</a>}</div></>}
          {settingsTab === 'models' && <ConnectionsPage data={connections} mutate={mutate} busy={busy} onConnect={provider => setConnectionDialog(provider ?? 'default')} onRefreshDesktop={refreshDesktop} desktopRefreshError={desktopRefreshError} />}
          {settingsTab === 'knowledge' && <KnowledgePanel key={detail.project.id} projectId={detail.project.id} memory={detail.memory} files={detail.files} mutate={mutate} busy={busy} />}
        </main>}
      </>)}
    </div>
    {selectedWorker && detail && <><button className="drawer-scrim" aria-label="Close agent details" onClick={closeDrawer} /><WorkerDrawer key={`${detail.project.id}-${selectedWorker.id}`} projectId={detail.project.id} worker={selectedWorker} initialTab={drawerInitialTab} externalTestMode={externalTestMode} externalTestRuns={externalTestRuns} approvals={detail.approvals} onApprovals={() => goTab('approvals')} onOpenTask={openTask} workers={detail.workers} connections={connections.connections} tasks={detail.tasks} runs={detail.runs} mutate={mutate} busy={busy} onClose={closeDrawer} onConnect={openConnections} onOpenTasks={openWorkerTasks} onAssign={assignWorker} onEdit={initialTab => editWorker(selectedWorker, initialTab === 'model' ? 'model' : 'profile')} onFocus={() => locateWorker(selectedWorker.id)} onOpenWorker={openWorker} /></>}
    {projectDialog && (projectDialog !== 'edit' || !!detail) && <ProjectDialog key={projectDialog === 'edit' ? `edit-${detail?.project.id}` : `new-${projectDialog}`} {...(projectDialog === 'edit' && detail ? { project: detail.project } : { initialTemplate: projectDialog === 'edit' ? 'blank' : projectDialog })} onClose={closeProject} onCreated={id => id ? navigate('office', id) : navigate('offices')} mutate={mutate} busy={busy} />}
    {(workerDialog || editingWorker) && detail && <AgentEditor key={editingWorker?.id ?? 'new-agent'} projectId={detail.project.id} workers={detail.workers} {...(editingWorker ? { worker: editingWorker } : {})} connections={connections.connections} runs={detail.runs} mutate={mutate} busy={busy} onClose={closeWorkerDialog} onConnect={openConnections} {...(desktopMode ? { onRefreshModels: refreshAgentModels } : {})} initialTab={editorTab} externalTestMode={externalTestMode} externalTestRuns={externalTestRuns} />}
    {avatarsOpen && detail && <Modal title="Agent avatars" subtitle="Choose an agent to customize their avatar." onClose={() => setAvatarsOpen(false)} wide><div className="avatar-gallery">{detail.workers.map(worker => <button key={worker.id} onClick={() => { setAvatarsOpen(false); editWorker(worker, 'avatar'); }}><AgentAvatar name={worker.name} color={worker.color} avatar={worker.avatar} size={64} /><strong>{worker.name}</strong><span>{worker.jobTitle || worker.role}</span></button>)}</div></Modal>}
    {attentionOpen && detail && <Modal title="Approvals & attention" subtitle={detail.project.name} onClose={() => setAttentionOpen(false)}><AttentionPanel detail={detail} onOpenWorker={id => { setAttentionOpen(false); openWorker(id); }} onApprovals={() => { setAttentionOpen(false); goTab('approvals'); }} /></Modal>}
    {layoutOpen && detail && <Modal title="Office layout" subtitle="Customize your office accent and assigned workspaces." onClose={() => setLayoutOpen(false)}><div className="dialog-form"><label className="field"><span>Office accent</span><select value={detail.project.theme} disabled={busy} onChange={event => { const theme = event.target.value; void mutate(async () => { await api(`/api/projects/${detail.project.id}`, json('PATCH', { theme, expectedUpdatedAt: detail.project.updatedAt ?? null })); }, 'Office appearance updated'); }}>{officePaletteOptions(detail.project.theme).map(palette => <option key={palette.value} value={palette.value}>{palette.label}</option>)}</select></label><div className="layout-workspaces"><h3>Agent workspaces</h3>{detail.workers.map(worker => <button key={worker.id} onClick={() => { setLayoutOpen(false); editWorker(worker); }}><AgentAvatar name={worker.name} color={worker.color} avatar={worker.avatar} size={32} /><strong>{worker.name}</strong><span>{worker.workspace || 'Unassigned'}</span><Settings2 size={14} /></button>)}</div><div className="dialog-actions"><button className="button button-primary" onClick={() => setLayoutOpen(false)}>Done</button></div></div></Modal>}
    {connectionDialog && <ConnectionDialog provider={connectionDialog === 'default' ? 'openai' : connectionDialog} ready={connections.secretStorageReady} mutate={mutate} busy={busy} onClose={closeConnection} />}
    {desktopMode && connections.desktop && <DesktopPermissions permissions={connections.desktop.permissions} mutate={mutate} busy={busy} />}
    {toast && <div className={`toast ${toast.error ? 'toast-error' : ''}`} role={toast.error ? 'alert' : 'status'}><span>{toast.error ? <Bell size={17} /> : <Check size={17} />}</span><p>{toast.text}</p><button aria-label="Dismiss notification" onClick={() => setToast(null)}><X size={16} /></button></div>}
  </div>;
}
