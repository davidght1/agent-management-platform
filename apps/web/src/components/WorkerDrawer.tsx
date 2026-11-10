import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Bot, CheckCheck, ChevronDown, CircleHelp, Copy, ListTodo, LocateFixed, MapPin, MessageSquare, Pause, Pencil, Play, Plus, Send, Share2, ShieldCheck, Sparkles, UserRound, X } from 'lucide-react';
import type { Approval, Connection, Message, Run, SendResponse, Task, Worker } from '@amp/office-contracts';
import { api, json, relativeTime, runtimeLabels, providerLabels, workerStatusLabels, type Mutate } from '../api';
import { AgentAvatar } from './AgentAvatar';
import { Empty, Spinner } from './ui';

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
}

type ProfileTab = 'overview' | 'chat' | 'tasks';
const profileTabs: { id: ProfileTab; label: string; icon: typeof UserRound }[] = [
  { id: 'overview', label: 'Overview', icon: UserRound },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'tasks', label: 'Tasks', icon: ListTodo },
];

export function WorkerDrawer({ projectId, worker, workers, connections, tasks, runs, approvals, onApprovals, onOpenTask, mutate, busy, onClose, onConnect, onOpenTasks, onAssign, onEdit, onFocus, onOpenWorker, initialTab = 'overview' }: WorkerDrawerProps) {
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
  const latestWorker = useRef(worker.id);
  latestWorker.current = worker.id;

  const officeWorkers = workers.filter(candidate => candidate.projectId === projectId);
  const manager = officeWorkers.find(candidate => candidate.id === worker.reportingManagerId);
  const directReports = officeWorkers.filter(candidate => candidate.reportingManagerId === worker.id);
  const relatedRuns = runs.filter(run => run.projectId === projectId && run.workerId === worker.id);
  const latestRun = [...relatedRuns].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
  const activeRun = relatedRuns.find(run => run.status === 'starting' || run.status === 'running');
  const relatedTasks = tasks.filter(task => task.projectId === projectId && task.workerId === worker.id);
  const completedTasks = relatedTasks.filter(task => task.status === 'done').length;
  const ownerApprovals = approvals.filter(approval => approval.projectId === projectId && approval.workerId === worker.id && approval.status === 'pending');
  const connection = connections.find(candidate => candidate.id === worker.connectionId);
  const connected = connection?.status === 'connected' && !!worker.model;
  const providerActionRequired = !!activeRun && worker.status === 'waiting_approval';
  const failedRun = !activeRun && latestRun?.status === 'failed' ? latestRun : undefined;
  const activity = providerActionRequired ? 'Waiting for an action at the provider'
    : activeRun ? worker.currentTask || 'Responding in worker conversation'
      : worker.status === 'paused' ? 'New work is paused'
        : ownerApprovals.length ? `${ownerApprovals[0]!.title} — awaiting your approval`
          : worker.status === 'error' || failedRun ? 'A run needs attention' : 'No task in focus';
  const panelId = `worker-${worker.id}-details`;
  const tabId = (value: ProfileTab) => `worker-${worker.id}-tab-${value}`;

  useEffect(() => {
    if (tab !== 'chat') return;
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    async function load(initial: boolean) {
      if (!initial && document.hidden) return;
      try {
        const result = await api<{ messages: Message[] }>(`/api/projects/${projectId}/workers/${worker.id}/messages`, { signal: controller.signal });
        if (!cancelled) { setMessages(result.messages); setLoadError(''); }
      } catch (error) {
        if (!cancelled && initial) setLoadError(error instanceof Error ? error.message : 'Could not load this conversation.');
      } finally {
        if (!cancelled && initial) setLoading(false);
      }
    }
    void load(true);
    const timer = window.setInterval(() => { void load(false); }, 5_000);
    return () => { cancelled = true; controller.abort(); window.clearInterval(timer); };
  }, [projectId, worker.id, tab]);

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
    if (!draft.trim() || sending || busy || !connected || worker.status === 'paused' || activeRun) return;
    const content = draft.trim();
    if (pendingRequest.current?.content !== content) pendingRequest.current = { content, id: crypto.randomUUID() };
    const requestId = pendingRequest.current.id;
    setSending(true);
    const succeeded = await mutate(async () => {
      const result = await api<SendResponse>(`/api/projects/${projectId}/workers/${worker.id}/messages`, json('POST', { content, requestId }));
      if (latestWorker.current === worker.id) { setMessages(result.messages); setDraft(''); pendingRequest.current = null; }
    });
    if (!succeeded) setDraft(content);
    setSending(false);
  }

  async function shareToMemory(message: Message) {
    await mutate(async () => {
      const context = await api<{ memory: { content: string } }>(`/api/projects/${projectId}`);
      const addition = `## Shared from ${worker.name}\n\n${message.content}`;
      const content = [context.memory.content.trim(), addition].filter(Boolean).join('\n\n');
      if (content.length > 64000) throw new Error('Office memory is full. Shorten the shared note or edit the memory first.');
      await api(`/api/projects/${projectId}/memory`, json('PUT', { content }));
      setSharedMessages(current => new Set([...current, message.id]));
    }, 'Reply shared with this office through project memory');
  }

  function changeAvailability() {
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
      <span className={`agent-state agent-state-${worker.status}`}><i />{providerActionRequired ? 'Waiting at provider' : !activeRun && ownerApprovals.length && worker.status !== 'paused' ? 'Awaiting your approval' : workerStatusLabels[worker.status]}</span>
      {worker.workspace && <span className="agent-profile-location"><MapPin size={12} />{worker.workspace}</span>}
    </div>
    <div className="agent-profile-actions">
      <button onClick={onFocus}><LocateFixed size={14} /> Focus</button>
      <button onClick={() => onAssign(worker.id)} disabled={busy || worker.status === 'paused'}><Plus size={14} /> Assign task</button>
      <button onClick={() => onEdit('role')} disabled={busy}><Pencil size={14} /> Edit</button>
    </div>
    <div className={`agent-activity-card ${providerActionRequired ? 'agent-activity-waiting' : failedRun ? 'agent-activity-error' : ''}`}>
      <span>Current activity</span><p>{activity}</p>
      {providerActionRequired && <div className="agent-profile-notice" role="status"><strong><ShieldCheck size={14} /> Provider action required</strong><p>{activeRun.error || 'Review the requirement in your provider session before this run can continue.'}</p><small>Office task approval does not authorize a provider-native action.</small></div>}
      {!activeRun && ownerApprovals.length > 0 && <div className="agent-profile-notice owner-approval-notice" role="status"><strong><ShieldCheck size={14} />Waiting for your decision in this office</strong><p>{ownerApprovals.length} {ownerApprovals.length === 1 ? 'task proposal needs' : 'task proposals need'} your review. No provider run has started for these proposals.</p><button className="button button-small button-primary" onClick={onApprovals}>Review approvals<ArrowUpRight size={13} /></button></div>}
      {activeRun && <div className="agent-provider-reference"><span>{providerLabels[activeRun.provider]} · {runtimeLabels[activeRun.runtime]}</span><strong>{activeRun.model}</strong>{activeRun.providerSessionId && <label><span>Provider session reference</span><input readOnly value={activeRun.providerSessionId} aria-label="Provider session reference" onFocus={event => event.currentTarget.select()} /><button className="button button-small button-ghost" onClick={async () => { try { if (!navigator.clipboard) throw new Error('Clipboard unavailable'); await navigator.clipboard.writeText(activeRun.providerSessionId!); setCopiedSession(true); setSessionCopyFailed(false); } catch { setCopiedSession(false); setSessionCopyFailed(true); } }}><Copy size={12} />{copiedSession ? 'Copied' : 'Copy reference'}</button></label>}{sessionCopyFailed && <small role="status">Select the session reference above and copy it manually.</small>}{providerActionRequired && <small>Continue in this provider session. An office task approval cannot approve the provider’s own action.</small>}</div>}
      {failedRun && <div className="agent-profile-notice" role="status"><p>{failedRun.error || 'The provider could not finish the latest run. Review the model connection and try again when ready.'}</p></div>}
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
      <section className="agent-profile-section"><div className="agent-profile-section-heading"><h3>Model</h3><button className="inline-link" onClick={() => onEdit('model')}>Configure <ArrowUpRight size={12} /></button></div>
        <div className="agent-profile-model"><Sparkles size={15} /><div><strong>{worker.model || 'No model selected'}</strong><span>{connection?.name || 'No provider connection'}</span><small>{runtimeLabels[worker.runtime]}</small></div></div>
        {!connected && <button className="button button-soft agent-profile-model-setup" onClick={() => connections.length ? onEdit('model') : onConnect()}>{connections.length ? 'Choose a connection and model' : 'Connect a model provider'}<ArrowUpRight size={13} /></button>}
      </section>
      <section className="agent-profile-section"><h3>Instructions</h3><p className="agent-profile-instructions" dir="auto">{worker.instructions || 'No instructions have been added yet.'}</p></section>
      <div className="worker-pause agent-profile-availability"><div><strong>{worker.status === 'paused' ? 'Resume this worker' : 'Pause new work'}</strong><p>{activeRun ? 'The current provider run continues until it finishes.' : 'Keep the conversation intact while controlling new work.'}</p></div><button className="button button-ghost" disabled={busy || !!activeRun} onClick={changeAvailability}>{worker.status === 'paused' ? <Play size={14} /> : <Pause size={14} />}{worker.status === 'paused' ? 'Resume' : 'Pause'}</button></div>
    </div>}

    {tab === 'chat' && <div id={panelId} role="tabpanel" aria-labelledby={tabId('chat')} className="agent-profile-chat">
      <div className="drawer-model"><span className="model-symbol"><Sparkles size={13} /></span><span>{worker.model || 'No model selected'}</span><span>{runtimeLabels[worker.runtime]}</span><button className="icon-button" aria-label="Configure worker model" onClick={() => onEdit('model')}><ChevronDown size={14} /></button></div>
      <div className="chat-history">
        {loading ? <div className="chat-loading"><Spinner label="Opening conversation" /></div> : loadError ? <div className="inline-warning">{loadError}</div> : !messages.length ? <div className="chat-intro"><span className="chat-intro-icon"><Bot size={26} /></span><h3>Meet {worker.name}.</h3><p>{worker.instructions || `${worker.name} is your ${(worker.jobTitle || worker.role).toLowerCase()}. Start a conversation, provide context, and give it a focused task.`}</p><div><CircleHelp size={13} /> This conversation belongs only to this worker and office.</div></div> : messages.map(message => <article className={`chat-message message-${message.role}`} key={message.id}>
          <div className="message-byline">{message.role === 'assistant' ? <AgentAvatar name={worker.name} color={worker.color} avatar={worker.avatar} size={25} /> : <span className="user-message-avatar">{message.role === 'system' ? 'O' : 'Y'}</span>}<strong>{message.role === 'assistant' ? worker.name : message.role === 'system' ? 'Office' : 'You'}</strong><time>{relativeTime(message.createdAt)}</time></div>
          <div className="message-content" dir="auto">{message.content}</div>
          {message.role === 'assistant' && <button className="share-reply" disabled={busy || sharedMessages.has(message.id)} title="Make this reply shared context for workers in this office" onClick={() => { void shareToMemory(message); }}><Share2 size={12} />{sharedMessages.has(message.id) ? 'Shared to office memory' : 'Share to office memory'}</button>}
        </article>)}
        {activeRun && <div className={`active-run ${providerActionRequired ? 'active-run-waiting' : ''}`} role="status">{providerActionRequired ? <><span className="provider-action-label"><ShieldCheck size={14} /> Waiting for provider action</span><span>Review the requirement in the activity panel above.</span></> : <><Spinner label={`${worker.name} is working`} /><span>Progress is saved with this office.</span></>}</div>}
        <div ref={end} />
      </div>
      {!connected && <div className="chat-connection-notice"><Sparkles size={17} /><div><strong>Give {worker.name} a model.</strong><p>{connections.length ? 'Choose a connection and model in the agent editor.' : 'Connect a provider to start this conversation.'}</p></div><button className="inline-link" onClick={() => connections.length ? onEdit('model') : onConnect()}>Set up <ArrowUpRight size={13} /></button></div>}
      {worker.status === 'paused' && <div className="inline-warning drawer-warning">This worker is paused. Resume it from Overview to start a new run.</div>}
      <div className="chat-composer"><textarea dir="auto" rows={3} aria-label={`Message ${worker.name}`} placeholder={connected ? `Message ${worker.name}…` : 'Connect a model to start a conversation…'} value={draft} maxLength={32000} disabled={!connected || worker.status === 'paused' || sending} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(); } }} /><div><span>{activeRun ? 'A run is in progress' : 'Enter to send · Shift + Enter for a new line'}</span><button className="send-button" aria-label="Send message" onClick={() => { void send(); }} disabled={busy || sending || !connected || !draft.trim() || worker.status === 'paused' || !!activeRun}>{sending ? <Spinner label="" /> : <Send size={17} />}</button></div></div>
    </div>}

    {tab === 'tasks' && <div id={panelId} role="tabpanel" aria-labelledby={tabId('tasks')} className="drawer-scroll agent-profile-panel"><div className="drawer-section-heading"><h3>{worker.name}'s tasks</h3><button className="inline-link" onClick={() => onOpenTasks(worker.id)}>Task board <ArrowUpRight size={14} /></button></div>{!relatedTasks.length ? <Empty icon={<ListTodo size={25} />} title="Ready for a clear brief." action={<button className="button button-soft" onClick={() => onOpenTasks(worker.id)}>Open task board</button>}>Create a task and assign it to {worker.name} to keep work focused.</Empty> : <div className="worker-task-list">{relatedTasks.map(task => <button key={task.id} onClick={() => onOpenTasks(worker.id)}><span className={`task-state-dot ${task.status}`} /><div><strong>{task.title}</strong><p>{task.description || 'No additional instructions'}</p></div>{task.status === 'done' && <CheckCheck size={17} />}</button>)}</div>}</div>}
  </aside>;
}
