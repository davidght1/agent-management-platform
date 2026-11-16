import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Bot, CheckCheck, ChevronDown, CircleHelp, Copy, ListTodo, LocateFixed, MapPin, MessageSquare, Pause, Pencil, Play, Plus, Send, Share2, ShieldCheck, Sparkles, UserRound, X } from 'lucide-react';
import { isIncompleteOutputWarning, type Approval, type Connection, type ExternalTestRunView, type Message, type ProjectMemory, type Run, type SendResponse, type Task, type Worker } from '@amp/office-contracts';
import { api, json, relativeTime, runtimeLabels, providerLabels, workerStatusLabels, type Mutate } from '../api';
import { AgentAvatar } from './AgentAvatar';
import { desktopRuntimeDescription, executionLabel, isDesktopRuntime } from '../desktop';
import { Empty, Spinner } from './ui';
import { assistedTestModelLabel, assistedTestModelNotice, assistedTestNotice } from '../external-test';

export interface WorkerDrawerProps {
  projectId: string;
  worker: Worker;
  workers: Worker[];
  connections: Connection[];
  tasks: Task[];
  runs: Run[];
  approvals: Approval[];
  onApprovals: () => void;
  onOpenTask: (taskId: string) => void;
  mutate: Mutate;
  busy: boolean;
  onClose: () => void;
  onConnect: () => void;
  onOpenTasks: (workerId: string) => void;
  onAssign: (workerId: string) => void;
  onEdit: (tab?: 'role' | 'model') => void;
  onFocus: () => void;
  onOpenWorker: (workerId: string) => void;
  initialTab?: 'overview' | 'chat' | 'tasks';
  externalTestMode?: boolean;
  externalTestRuns?: ExternalTestRunView[];
}

type ProfileTab = 'overview' | 'chat' | 'tasks';
const profileTabs: { id: ProfileTab; label: string; icon: typeof UserRound }[] = [
  { id: 'overview', label: 'Overview', icon: UserRound },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'tasks', label: 'Tasks', icon: ListTodo },
];

export function WorkerDrawer({ projectId, worker, workers, connections, tasks, runs, approvals, onApprovals, onOpenTask, mutate, busy, onClose, onConnect, onOpenTasks, onAssign, onEdit, onFocus, onOpenWorker, initialTab = 'overview', externalTestMode = false, externalTestRuns = [] }: WorkerDrawerProps) {
  const [tab, setTab] = useState<ProfileTab>(initialTab);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [copiedSession, setCopiedSession] = useState(false);
  const [sessionCopyFailed, setSessionCopyFailed] = useState(false);
  const [sharedMessages, setSharedMessages] = useState<Set<string>>(new Set());
  const pendingRequest = useRef<{ content: string; id: string } | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const conversationScope = `${projectId}:${worker.id}`;
  const latestScope = useRef(conversationScope);
  latestScope.current = conversationScope;
  const messageGeneration = useRef(0);
  const sendInFlight = useRef(false);

  const officeWorkers = workers.filter(candidate => candidate.projectId === projectId);
  const manager = officeWorkers.find(candidate => candidate.id === worker.reportingManagerId);
  const directReports = officeWorkers.filter(candidate => candidate.reportingManagerId === worker.id);
  const testRuns = externalTestMode ? externalTestRuns.filter(run => run.projectId === projectId && run.workerId === worker.id).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)) : [];
  const activeTestRun = testRuns.find(run => run.status === 'working' && Date.parse(run.leaseExpiresAt) > Date.now());
  const testClaimActive = externalTestMode && (!!activeTestRun || worker.status === 'working');
  const latestTestRun = testRuns[0];
  const relatedRuns = externalTestMode ? [] : runs.filter(run => run.projectId === projectId && run.workerId === worker.id);
  const latestRun = [...relatedRuns].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
  const activeRun = relatedRuns.find(run => run.status === 'starting' || run.status === 'running');
  const relatedTasks = tasks.filter(task => task.projectId === projectId && task.workerId === worker.id);
  const completedTasks = relatedTasks.filter(task => task.status === 'done').length;
  const ownerApprovals = approvals.filter(approval => approval.projectId === projectId && approval.workerId === worker.id && approval.status === 'pending');
  const connection = connections.find(candidate => candidate.id === worker.connectionId);
  const connected = !externalTestMode && connection?.status === 'connected' && !!worker.model;
  const nativeRuntime = isDesktopRuntime(worker.runtime);
  const providerActionRequired = !!activeRun && worker.status === 'waiting_approval';
  const failedRun = !activeRun && latestRun?.status === 'failed' ? latestRun : undefined;
  const cancelledRun = !activeRun && latestRun?.status === 'cancelled' ? latestRun : undefined;
  const incompleteRun = !activeRun && latestRun?.status === 'completed' && isIncompleteOutputWarning(latestRun.error) ? latestRun : undefined;
  const incompleteBadge = !!incompleteRun && worker.status !== 'paused' && ownerApprovals.length === 0;
  const activity = externalTestMode ? activeTestRun ? worker.currentTask || 'An assisted-test task is claimed in the connected ChatGPT conversation' : ownerApprovals.length ? `${ownerApprovals[0]!.title} — awaiting your approval` : worker.status === 'paused' ? 'New assisted-test claims are paused' : latestTestRun?.status === 'working' ? 'Recorded claim lease elapsed; waiting for refresh' : latestTestRun?.status === 'completed' ? 'Assisted-test reply saved' : latestTestRun && ['failed', 'expired', 'cancelled'].includes(latestTestRun.status) ? `Assisted-test record: ${latestTestRun.status}` : 'Waiting for the connected ChatGPT conversation' : providerActionRequired ? nativeRuntime ? 'Waiting for your local tool permission' : 'Waiting for an action at the provider'
    : activeRun ? worker.currentTask || 'Responding in worker conversation'
      : worker.status === 'paused' ? 'New work is paused'
        : ownerApprovals.length ? `${ownerApprovals[0]!.title} — awaiting your approval`
          : cancelledRun ? 'The latest run was cancelled'
            : incompleteRun ? 'The latest response is incomplete'
              : worker.status === 'error' || failedRun ? 'A run needs attention' : 'No task in focus';
  const panelId = `worker-${worker.id}-details`;
  const tabId = (value: ProfileTab) => `worker-${worker.id}-tab-${value}`;

  useEffect(() => {
    if (tab !== 'chat') return;
    let cancelled = false;
    const controller = new AbortController();
    const scope = conversationScope;
    setLoading(true);
    async function load(initial: boolean) {
      if (sendInFlight.current || !initial && document.hidden) return;
      const generation = ++messageGeneration.current;
      try {
        const result = await api<{ messages: Message[] }>(`/api/projects/${projectId}/workers/${worker.id}/messages`, { signal: controller.signal });
        if (!cancelled && latestScope.current === scope && generation === messageGeneration.current) { setMessages(result.messages); setLoadError(''); }
      } catch (error) {
        if (!cancelled && initial && latestScope.current === scope && generation === messageGeneration.current) setLoadError(error instanceof Error ? error.message : 'Could not load this conversation.');
      } finally {
        if (!cancelled && initial) setLoading(false);
      }
    }
    void load(true);
    const timer = window.setInterval(() => { void load(false); }, 5_000);
    return () => { cancelled = true; ++messageGeneration.current; controller.abort(); window.clearInterval(timer); };
  }, [projectId, worker.id, conversationScope, tab]);

  useEffect(() => {
    if (tab === 'chat') end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [tab, messages.length, activeRun?.id]);

  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape' && !document.querySelector('.modal-backdrop')) onClose();
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);

  async function send() {
    if (externalTestMode || !draft.trim() || sending || sendInFlight.current || busy || !connected || worker.status === 'paused' || activeRun) return;
    const content = draft.trim();
    if (pendingRequest.current?.content !== content) pendingRequest.current = { content, id: crypto.randomUUID() };
    const requestId = pendingRequest.current.id;
    const scope = conversationScope;
    // A successful send is newer than any poll already in flight. Polling resumes
    // afterwards so later provider replies still arrive in this conversation.
    ++messageGeneration.current;
    sendInFlight.current = true;
    setSending(true);
    try {
      const succeeded = await mutate(async () => {
        const result = await api<SendResponse>(`/api/projects/${projectId}/workers/${worker.id}/messages`, json('POST', { content, requestId }));
        if (latestScope.current === scope) { setMessages(result.messages); setLoadError(''); setLoading(false); setDraft(''); pendingRequest.current = null; }
      });
      if (!succeeded && latestScope.current === scope) setDraft(content);
    } finally {
      if (latestScope.current === scope) { sendInFlight.current = false; setSending(false); setLoading(false); }
    }
  }

  async function shareToMemory(message: Message) {
    await mutate(async () => {
      const context = await api<{ memory: ProjectMemory }>(`/api/projects/${projectId}`);
      const addition = `## Shared from ${worker.name}\n\n${message.content}`;
      const content = [context.memory.content.trim(), addition].filter(Boolean).join('\n\n');
      if (content.length > 64000) throw new Error('Office memory is full. Shorten the shared note or edit the memory first.');
      await api(`/api/projects/${projectId}/memory`, json('PUT', { content, expectedUpdatedAt: context.memory.updatedAt }));
      setSharedMessages(current => new Set([...current, message.id]));
    }, 'Reply shared with this office through project memory');
  }

  function changeAvailability() {
    if (testClaimActive) return;
    void mutate(async () => {
      await api(`/api/projects/${projectId}/workers/${worker.id}`, json('PATCH', { status: worker.status === 'paused' ? 'idle' : 'paused' }));
    }, worker.status === 'paused' ? 'Worker resumed' : 'Worker paused');
  }

  return <aside className="worker-drawer agent-profile" aria-label={`${worker.name} workspace`}>
    <div className="agent-profile-heading">
      <div className="agent-profile-identity">
        <AgentAvatar name={worker.name} color={worker.color} avatar={worker.avatar} size={44} />
        <div><h2>{worker.name}</h2><p>{worker.jobTitle || worker.role}</p></div>
      </div>
      <button className="icon-button" onClick={onClose} aria-label="Close worker workspace"><X size={18} /></button>
    </div>
    <div className="agent-profile-badges">
      <span className="agent-profile-role">{worker.role}</span>
      <span className={`agent-state agent-state-${incompleteBadge ? 'incomplete' : worker.status}`}><i />{externalTestMode && activeTestRun ? 'Assisted test claimed' : providerActionRequired ? nativeRuntime ? 'Local permission required' : 'Waiting at provider' : !activeRun && !activeTestRun && ownerApprovals.length && (externalTestMode || worker.status !== 'paused') ? 'Awaiting your approval' : incompleteBadge ? 'Response incomplete' : workerStatusLabels[worker.status]}</span>
      {worker.workspace && <span className="agent-profile-location"><MapPin size={12} />{worker.workspace}</span>}
    </div>
    <div className="agent-profile-actions">
      <button onClick={onFocus}><LocateFixed size={14} /> Focus</button>
      <button onClick={() => onAssign(worker.id)} disabled={busy || worker.status === 'paused'}><Plus size={14} /> Assign task</button>
      <button onClick={() => onEdit('role')} disabled={busy}><Pencil size={14} /> Edit</button>
    </div>
    <div className={`agent-activity-card ${providerActionRequired || incompleteRun ? 'agent-activity-waiting' : failedRun ? 'agent-activity-error' : ''}`}>
      <span>Current activity</span><p>{activity}</p>{externalTestMode && <div className="external-test-source-label">{assistedTestModelLabel} · exact model ID not verified</div>}
      {providerActionRequired && <div className="agent-profile-notice" role="status"><strong><ShieldCheck size={14} />{nativeRuntime ? 'Local tool permission required' : 'Provider action required'}</strong><p>{activeRun.error || (nativeRuntime ? 'Review the exact command or file request in the local action panel to continue.' : 'Review the requirement in your provider session before this run can continue.')}</p><small>{nativeRuntime ? 'Allow once applies only to the displayed native tool request.' : 'Office task approval does not authorize a provider-native action.'}</small></div>}
      {!activeRun && ownerApprovals.length > 0 && <div className="agent-profile-notice owner-approval-notice" role="status"><strong><ShieldCheck size={14} />Waiting for your decision in this office</strong><p>{ownerApprovals.length} {ownerApprovals.length === 1 ? 'task proposal needs' : 'task proposals need'} your review. No provider run has started for these proposals.</p><button className="button button-small button-primary" onClick={onApprovals}>Review approvals<ArrowUpRight size={13} /></button></div>}
      {activeRun && <div className="agent-provider-reference"><span>{executionLabel(activeRun) ?? `${providerLabels[activeRun.provider]} · ${runtimeLabels[activeRun.runtime]}`}</span><strong>{activeRun.model}</strong>{activeRun.providerSessionId && <label><span>Provider session reference</span><input readOnly value={activeRun.providerSessionId} aria-label="Provider session reference" onFocus={event => event.currentTarget.select()} /><button className="button button-small button-ghost" onClick={async () => { try { if (!navigator.clipboard) throw new Error('Clipboard unavailable'); await navigator.clipboard.writeText(activeRun.providerSessionId!); setCopiedSession(true); setSessionCopyFailed(false); } catch { setCopiedSession(false); setSessionCopyFailed(true); } }}><Copy size={12} />{copiedSession ? 'Copied' : 'Copy reference'}</button></label>}{sessionCopyFailed && <small role="status">Select the session reference above and copy it manually.</small>}{providerActionRequired && <small>{nativeRuntime ? 'Review the pending local action panel. Office task approval is separate.' : 'Continue in this provider session. An office task approval cannot approve the provider’s own action.'}</small>}</div>}
      {activeRun?.desktopJob && <button className="button button-ghost" disabled={busy} onClick={() => { void mutate(async () => { await api(`/api/desktop/projects/${projectId}/runs/${activeRun.id}/cancel`, json('POST', {})); }, 'Local run stopped'); }}>Stop this local run</button>}
      {!activeRun && latestRun && executionLabel(latestRun) && <div className="desktop-run-evidence"><strong>{executionLabel(latestRun)}</strong><span>Latest run: {latestRun.status}</span>{latestRun.desktopJob?.workDirectory && <code>{latestRun.desktopJob.workDirectory}</code>}{latestRun.desktopJob?.processExitCode !== undefined && <small>Native process exit code: {latestRun.desktopJob.processExitCode}</small>}{!!latestRun.desktopJob?.observations.length && <ul>{latestRun.desktopJob.observations.map((observation, index) => <li key={index}>{observation}</li>)}</ul>}</div>}
      {failedRun && <div className="agent-profile-notice" role="status"><p>{failedRun.error || 'The provider could not finish the latest run. Review the model connection and try again when ready.'}</p></div>}
      {cancelledRun && <div className="agent-profile-notice" role="status"><strong>Run cancelled</strong><p>{cancelledRun.error || 'The latest run stopped before completion. Review any saved output before starting another request.'}</p></div>}
      {incompleteRun && <div className="agent-profile-notice" role="status"><strong>Response incomplete</strong><p>{incompleteRun.error}</p><small>Response completion does not verify a complete product. Review the saved output and request a complete revision.</small></div>}
      {activeRun && !providerActionRequired && <small className="agent-profile-run"><Spinner label="Run in progress" />{activeRun.error && <span>{activeRun.error}</span>}</small>}
    </div>
    <div className="drawer-tabs agent-profile-tabs" role="tablist" aria-label="Worker details" onKeyDown={event => {
      const index = profileTabs.findIndex(item => item.id === tab);
      const target = event.key === 'ArrowRight' ? (index + 1) % profileTabs.length : event.key === 'ArrowLeft' ? (index + profileTabs.length - 1) % profileTabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? profileTabs.length - 1 : null;
      if (target === null) return;
      event.preventDefault();
      const selected = profileTabs[target]!.id;
      setTab(selected);
      document.getElementById(tabId(selected))?.focus();
    }}>
      {profileTabs.map(({ id, label, icon: Icon }) => <button key={id} id={tabId(id)} type="button" role="tab" aria-selected={tab === id} aria-controls={panelId} tabIndex={tab === id ? 0 : -1} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}><Icon size={14} />{label}{id === 'tasks' && <span>{relatedTasks.length}</span>}</button>)}
    </div>

    {tab === 'overview' && <div id={panelId} role="tabpanel" aria-labelledby={tabId('overview')} className="drawer-scroll agent-profile-panel">
      {ownerApprovals.length > 0 && <section className="agent-profile-section agent-pending-proposals"><div className="agent-profile-section-heading"><h3>Awaiting your approval</h3><span>{ownerApprovals.length}</span></div>{ownerApprovals.map(approval => <article key={approval.id}><strong>{approval.title}</strong><small>Waiting in this office · requested {relativeTime(approval.createdAt)}</small><details><summary>What needs approval?</summary><p dir="auto">{approval.description}</p></details><div><button className="button button-small button-ghost" onClick={() => onOpenTask(approval.taskId)}>Open task</button><button className="button button-small button-primary" onClick={onApprovals}>Review proposal</button></div></article>)}</section>}
      <section className="agent-profile-section"><h3>Profile</h3>
        <dl className="agent-profile-facts">
          <div><dt>Department</dt><dd><span className="agent-profile-department">{worker.department || 'Unassigned'}</span></dd></div>
          <div><dt>Reports to</dt><dd>{manager ? <button className="agent-profile-manager" onClick={() => onOpenWorker(manager.id)}><AgentAvatar name={manager.name} color={manager.color} avatar={manager.avatar} size={22} />{manager.name}</button> : 'Not assigned'}</dd></div>
          <div><dt>Workspace</dt><dd>{worker.workspace || 'Unassigned'}</dd></div>
          <div><dt>Completed tasks</dt><dd><span className="agent-profile-completed">{completedTasks}{completedTasks > 0 && <CheckCheck size={13} />}</span></dd></div>
        </dl>
      </section>
      <section className="agent-profile-section"><div className="agent-profile-section-heading"><h3>Direct reports</h3><span>{directReports.length}</span></div>
        {directReports.length ? <div className="agent-profile-reports">{directReports.map(report => <button key={report.id} className="agent-profile-report" onClick={() => onOpenWorker(report.id)}><AgentAvatar name={report.name} color={report.color} avatar={report.avatar} size={30} /><span><strong>{report.name}</strong><small>{report.jobTitle || report.role}</small></span><ArrowUpRight size={13} /></button>)}</div> : <p className="agent-profile-empty">No direct reports assigned.</p>}
      </section>
      <section className="agent-profile-section"><div className="agent-profile-section-heading"><h3>{externalTestMode ? 'Test execution source' : 'Model'}</h3>{!externalTestMode && <button className="inline-link" onClick={() => onEdit('model')}>Configure <ArrowUpRight size={12} /></button>}</div>
        <div className="agent-profile-model"><Sparkles size={15} /><div><strong>{externalTestMode ? assistedTestModelLabel : worker.model || 'No model selected'}</strong><span>{externalTestMode ? 'Connected ChatGPT conversation' : connection?.name || 'No provider connection'}</span><small>{externalTestMode ? 'Exact model ID not verified' : runtimeLabels[worker.runtime]}</small>{!externalTestMode && nativeRuntime && <small>{desktopRuntimeDescription(worker.runtime)}</small>}</div></div>
        {externalTestMode ? <p className="external-test-notice">{assistedTestNotice}</p> : !connected && <button className="button button-soft agent-profile-model-setup" onClick={() => connections.length ? onEdit('model') : onConnect()}>{connections.length ? 'Choose a connection and model' : 'Connect a model provider'}<ArrowUpRight size={13} /></button>}
      </section>
      {externalTestMode && <AssistedTestRecords runs={testRuns} />}
      <section className="agent-profile-section"><h3>Instructions</h3><p className="agent-profile-instructions" dir="auto">{worker.instructions || 'No instructions have been added yet.'}</p></section>
      <div className="worker-pause agent-profile-availability"><div><strong>{worker.status === 'paused' ? 'Resume this worker' : 'Pause new work'}</strong><p>{externalTestMode ? testClaimActive ? 'Finish the current assisted-test claim before changing availability.' : 'Pausing prevents new assisted-test claims.' : activeRun ? 'The current provider run continues until it finishes.' : 'Keep the conversation intact while controlling new work.'}</p></div><button className="button button-ghost" disabled={busy || !!activeRun || testClaimActive} onClick={changeAvailability}>{worker.status === 'paused' ? <Play size={14} /> : <Pause size={14} />}{worker.status === 'paused' ? 'Resume' : 'Pause'}</button></div>
    </div>}

    {tab === 'chat' && <div id={panelId} role="tabpanel" aria-labelledby={tabId('chat')} className="agent-profile-chat">
      <div className="drawer-model"><span className="model-symbol"><Sparkles size={13} /></span><span>{externalTestMode ? assistedTestModelLabel : worker.model || 'No model selected'}</span><span>{externalTestMode ? 'Assisted test' : runtimeLabels[worker.runtime]}</span>{!externalTestMode && <button className="icon-button" aria-label="Configure worker model" onClick={() => onEdit('model')}><ChevronDown size={14} /></button>}</div>
      <div className="chat-history">
        {loading ? <div className="chat-loading"><Spinner label="Opening conversation" /></div> : loadError ? <div className="inline-warning">{loadError}</div> : !messages.length ? <div className="chat-intro"><span className="chat-intro-icon"><Bot size={26} /></span><h3>Meet {worker.name}.</h3><p>{worker.instructions || `${worker.name} is your ${(worker.jobTitle || worker.role).toLowerCase()}. Start a conversation, provide context, and give it a focused task.`}</p><div><CircleHelp size={13} /> This conversation belongs only to this worker and office.</div></div> : messages.map(message => <article className={`chat-message message-${message.role}`} key={message.id}>
          <div className="message-byline">{message.role === 'assistant' ? <AgentAvatar name={worker.name} color={worker.color} avatar={worker.avatar} size={25} /> : <span className="user-message-avatar">{message.role === 'system' ? 'O' : 'Y'}</span>}<strong>{message.role === 'assistant' ? worker.name : message.role === 'system' ? 'Office' : 'You'}</strong>{externalTestMode && message.role === 'assistant' && !message.runId && <span className="external-test-message-source">ChatGPT-assisted test</span>}<time>{relativeTime(message.createdAt)}</time></div>
          <div className="message-content" dir="auto">{message.content}</div>
          {message.role === 'assistant' && <button className="share-reply" disabled={busy || sharedMessages.has(message.id)} title="Make this reply shared context for workers in this office" onClick={() => { void shareToMemory(message); }}><Share2 size={12} />{sharedMessages.has(message.id) ? 'Shared to office memory' : 'Share to office memory'}</button>}
        </article>)}
        {activeRun && <div className={`active-run ${providerActionRequired ? 'active-run-waiting' : ''}`} role="status">{providerActionRequired ? <><span className="provider-action-label"><ShieldCheck size={14} /> {nativeRuntime ? 'Waiting for local permission' : 'Waiting for provider action'}</span><span>Review the requirement in the activity panel above.</span></> : <><Spinner label={`${worker.name} is working`} /><span>Progress is saved with this office.</span></>}</div>}
        {activeTestRun && <div className="active-run" role="status"><Spinner label="Assisted-test claim active" /><span>The reply is supplied by the active ChatGPT conversation.</span></div>}
        <div ref={end} />
      </div>
      {externalTestMode && <div className="chat-external-test-notice"><MessageSquare size={15} /><p>{assistedTestNotice}</p></div>}
      {!externalTestMode && !connected && <div className="chat-connection-notice"><Sparkles size={17} /><div><strong>Give {worker.name} a model.</strong><p>{connections.length ? 'Choose a connection and model in the agent editor.' : 'Connect a provider to start this conversation.'}</p></div><button className="inline-link" onClick={() => connections.length ? onEdit('model') : onConnect()}>Set up <ArrowUpRight size={13} /></button></div>}
      {worker.status === 'paused' && <div className="inline-warning drawer-warning">This worker is paused. Resume it from Overview to start a new run.</div>}
      <div className="chat-composer"><textarea dir="auto" rows={3} aria-label={`Message ${worker.name}`} placeholder={externalTestMode ? 'Continue this test in the connected ChatGPT chat…' : connected ? `Message ${worker.name}…` : 'Connect a model to start a conversation…'} value={draft} maxLength={32000} disabled={externalTestMode || !connected || worker.status === 'paused' || sending} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(); } }} /><div><span>{externalTestMode ? 'Website chat sends are disabled for this assisted test' : activeRun ? 'A run is in progress' : 'Enter to send · Shift + Enter for a new line'}</span><button className="send-button" aria-label="Send message" onClick={() => { void send(); }} disabled={externalTestMode || busy || sending || !connected || !draft.trim() || worker.status === 'paused' || !!activeRun}>{sending ? <Spinner label="" /> : <Send size={17} />}</button></div></div>
    </div>}

    {tab === 'tasks' && <div id={panelId} role="tabpanel" aria-labelledby={tabId('tasks')} className="drawer-scroll agent-profile-panel"><div className="drawer-section-heading"><h3>{worker.name}'s tasks</h3><button className="inline-link" onClick={() => onOpenTasks(worker.id)}>Task board <ArrowUpRight size={14} /></button></div>{!relatedTasks.length ? <Empty icon={<ListTodo size={25} />} title="Ready for a clear brief." action={<button className="button button-soft" onClick={() => onOpenTasks(worker.id)}>Open task board</button>}>Create a task and assign it to {worker.name} to keep work focused.</Empty> : <div className="worker-task-list">{relatedTasks.map(task => <button key={task.id} onClick={() => onOpenTasks(worker.id)}><span className={`task-state-dot ${task.status}`} /><div><strong>{task.title}</strong><p>{task.description || 'No additional instructions'}</p></div>{task.status === 'done' && <CheckCheck size={17} />}</button>)}</div>}</div>}
  </aside>;
}

const assistedTestStatuses: Record<ExternalTestRunView['status'], string> = { working: 'Claim active', completed: 'Reply saved', failed: 'Test failed', cancelled: 'Test cancelled', expired: 'Claim expired' };
export function AssistedTestRecords({ runs }: { runs: ExternalTestRunView[] }) {
  return <section className="agent-profile-section external-test-records"><div className="agent-profile-section-heading"><h3>Assisted-test records</h3><span>{runs.length}</span></div>{runs.length ? runs.slice(0, 5).map(run => <article key={run.id}><header><strong>{run.status === 'working' && Date.parse(run.leaseExpiresAt) <= Date.now() ? 'Claim lease elapsed' : assistedTestStatuses[run.status]}</strong><time>{relativeTime(run.finishedAt || run.createdAt)}</time></header><span>Source: ChatGPT-assisted test</span><small>{assistedTestModelNotice}</small>{run.status === 'working' && <small>Claim lease ends {new Date(run.leaseExpiresAt).toLocaleString()}.</small>}{run.error && <p className="external-test-record-error">{run.error}</p>}{run.output && <details><summary>Saved response</summary><p dir="auto">{run.output}</p></details>}</article>) : <p className="agent-profile-empty">No assisted-test replies have been recorded for this agent.</p>}</section>;
}
