import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Bot, CheckCheck, ChevronDown, CircleHelp, ListTodo, MessageSquare, Pause, Play, Send, Settings2, Share2, ShieldCheck, Sparkles, X } from 'lucide-react';
import type { Connection, Message, Run, SendResponse, Task, Worker } from '@amp/office-contracts';
import { api, json, relativeTime, runtimeLabels, workerStatusLabels, type Mutate } from '../api';
import { Avatar, Badge, Empty, Spinner } from './ui';
import { WorkerForm } from './WorkerForm';

export function WorkerDrawer({ projectId, worker, connections, tasks, runs, mutate, busy, onClose, onConnect, onOpenTasks }: { projectId: string; worker: Worker; connections: Connection[]; tasks: Task[]; runs: Run[]; mutate: Mutate; busy: boolean; onClose: () => void; onConnect: () => void; onOpenTasks: (workerId: string) => void }) {
  const [tab, setTab] = useState<'chat' | 'tasks' | 'settings'>('chat');
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sharedMessages, setSharedMessages] = useState<Set<string>>(new Set());
  const pendingRequest = useRef<{ content: string; id: string } | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const latestWorker = useRef(worker.id);
  latestWorker.current = worker.id;
  const relatedRuns = runs.filter(run => run.workerId === worker.id);
  const latestRun = [...relatedRuns].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
  const activeRun = relatedRuns.find(run => run.status === 'starting' || run.status === 'running');
  const relatedTasks = tasks.filter(task => task.workerId === worker.id);
  const connection = connections.find(c => c.id === worker.connectionId);
  const connected = connection?.status === 'connected' && !!worker.model;
  const tone = worker.status === 'working' ? 'blue' : worker.status === 'waiting_approval' ? 'amber' : worker.status === 'error' ? 'red' : worker.status === 'paused' ? 'neutral' : 'green';
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    async function load(initial: boolean) {
      if (!initial && document.hidden) return;
      try {
        const result = await api<{ messages: Message[] }>(`/api/projects/${projectId}/workers/${worker.id}/messages`, { signal: controller.signal });
        if (!cancelled) { setMessages(result.messages); setLoadError(''); }
      } catch (error) {
        if (!cancelled && initial) setLoadError(error instanceof Error ? error.message : 'Could not load this conversation.');
      } finally { if (!cancelled && initial) setLoading(false); }
    }
    void load(true);
    const timer = window.setInterval(() => { void load(false); }, 5_000);
    return () => { cancelled = true; controller.abort(); window.clearInterval(timer); };
  }, [projectId, worker.id]);
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [messages.length, activeRun?.id]);
  useEffect(() => {
    function key(event: KeyboardEvent) { if (event.key === 'Escape' && !document.querySelector('.modal-backdrop')) onClose(); }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  async function send() {
    if (!draft.trim() || sending || !connected || worker.status === 'paused' || activeRun) return;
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
  return <aside className="worker-drawer" aria-label={`${worker.name} workspace`}>
    <div className="drawer-topline"><span>{worker.isManager ? 'OFFICE MANAGER' : 'WORKER WORKSPACE'}</span><button className="icon-button" onClick={onClose} aria-label="Close worker workspace"><X size={19} /></button></div>
    <div className="drawer-worker"><Avatar name={worker.name} color={worker.color} manager={worker.isManager} size="large" /><div><h2>{worker.name}</h2><p>{worker.role}</p><Badge tone={tone} dot>{workerStatusLabels[worker.status]}</Badge></div></div>
    <div className="drawer-model"><span className="model-symbol"><Sparkles size={13} /></span><span>{worker.model || 'No model selected'}</span><span>{runtimeLabels[worker.runtime]}</span><button className="icon-button" aria-label="Configure worker model" onClick={() => setTab('settings')}><ChevronDown size={14} /></button></div>
    <div className="drawer-tabs"><button className={tab === 'chat' ? 'active' : ''} onClick={() => setTab('chat')}><MessageSquare size={15} /> Chat</button><button className={tab === 'tasks' ? 'active' : ''} onClick={() => setTab('tasks')}><ListTodo size={15} /> Tasks <span>{relatedTasks.length}</span></button><button className={tab === 'settings' ? 'active' : ''} onClick={() => setTab('settings')}><Settings2 size={15} /> Settings</button></div>
    {tab === 'chat' && <><div className="chat-history">{loading ? <div className="chat-loading"><Spinner label="Opening conversation" /></div> : loadError ? <div className="inline-warning">{loadError}</div> : !messages.length ? <div className="chat-intro"><span className="chat-intro-icon"><Bot size={26} /></span><h3>Meet {worker.name}.</h3><p>{worker.instructions || `${worker.name} is your ${worker.role.toLowerCase()}. Start a conversation, provide context, and give it a focused task.`}</p><div><CircleHelp size={13} /> This conversation belongs only to this worker and office.</div></div> : messages.map(message => <article className={`chat-message message-${message.role}`} key={message.id}><div className="message-byline">{message.role === 'assistant' ? <Avatar name={worker.name} color={worker.color} size="small" /> : <span className="user-message-avatar">Y</span>}<strong>{message.role === 'assistant' ? worker.name : message.role === 'system' ? 'Office' : 'You'}</strong><time>{relativeTime(message.createdAt)}</time></div><div className="message-content" dir="auto">{message.content}</div>{message.role === 'assistant' && <button className="share-reply" disabled={busy || sharedMessages.has(message.id)} title="Make this reply shared context for workers in this office" onClick={() => { void shareToMemory(message); }}><Share2 size={12} />{sharedMessages.has(message.id) ? 'Shared to office memory' : 'Share to office memory'}</button>}</article>)}{latestRun?.status === 'failed' && <div className="inline-warning worker-run-problem" role="status"><strong>A run needs attention.</strong><p>{latestRun.error || 'The provider could not finish this run. Review your connection and try again when ready.'}</p></div>}{activeRun && <div className={`active-run ${worker.status === 'waiting_approval' ? 'active-run-waiting' : ''}`} role="status">{worker.status === 'waiting_approval' ? <><span className="provider-action-label"><ShieldCheck size={14} /> Waiting for provider action</span><p>{activeRun.error || 'The provider paused this run for an action. Review the requirement in your provider session before it can continue.'}</p><span>Office task approval does not authorize a provider-native action.</span></> : <><Spinner label={`${worker.name} is working`} />{activeRun.error ? <p>{activeRun.error}</p> : <span>Progress is saved with this office.</span>}</>}</div>}<div ref={end} /></div>
      {!connected && <div className="chat-connection-notice"><Sparkles size={17} /><div><strong>Give {worker.name} a model.</strong><p>{connections.length ? 'Choose a connection and model in worker settings.' : 'Connect a provider to start this conversation.'}</p></div><button className="inline-link" onClick={() => connections.length ? setTab('settings') : onConnect()}>Set up <ArrowUpRight size={13} /></button></div>}
      {worker.status === 'paused' && <div className="inline-warning drawer-warning">This worker is paused. Resume it from Settings to start a new run.</div>}
      <div className="chat-composer"><textarea dir="auto" rows={3} aria-label={`Message ${worker.name}`} placeholder={connected ? `Message ${worker.name}…` : 'Connect a model to start a conversation…'} value={draft} maxLength={32000} disabled={!connected || worker.status === 'paused' || sending} onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }} /><div><span>{activeRun ? 'A run is in progress' : 'Enter to send · Shift + Enter for a new line'}</span><button className="send-button" aria-label="Send message" onClick={() => { void send(); }} disabled={busy || !connected || !draft.trim() || worker.status === 'paused' || !!activeRun}>{sending ? <Spinner label="" /> : <Send size={17} />}</button></div></div>
    </>}
    {tab === 'tasks' && <div className="drawer-scroll"><div className="drawer-section-heading"><h3>{worker.name}'s tasks</h3><button className="inline-link" onClick={() => onOpenTasks(worker.id)}>Task board <ArrowUpRight size={14} /></button></div>{!relatedTasks.length ? <Empty icon={<ListTodo size={25} />} title="Ready for a clear brief." action={<button className="button button-soft" onClick={() => onOpenTasks(worker.id)}>Open task board</button>}>Create a task and assign it to {worker.name} to keep work focused.</Empty> : <div className="worker-task-list">{relatedTasks.map(task => <button key={task.id} onClick={() => onOpenTasks(worker.id)}><span className={`task-state-dot ${task.status}`} /><div><strong>{task.title}</strong><p>{task.description || 'No additional instructions'}</p></div>{task.status === 'done' && <CheckCheck size={17} />}</button>)}</div>}</div>}
    {tab === 'settings' && <div className="drawer-scroll"><WorkerForm key={worker.id} projectId={projectId} worker={worker} connections={connections} mutate={mutate} busy={busy} onDone={() => setTab('chat')} onConnect={onConnect} /><div className="worker-pause"><div><strong>{worker.status === 'paused' ? 'Resume this worker' : 'Pause new work'}</strong><p>{activeRun ? 'A run is in progress. It continues at the provider until it finishes.' : 'Pausing prevents new work and keeps this conversation intact.'}</p></div><button className="button button-ghost" disabled={busy || !!activeRun} onClick={() => { void mutate(async () => { await api(`/api/projects/${projectId}/workers/${worker.id}`, json('PATCH', { status: worker.status === 'paused' ? 'idle' : 'paused' })); }, worker.status === 'paused' ? 'Worker resumed' : 'Worker paused'); }}>{worker.status === 'paused' ? <Play size={14} /> : <Pause size={14} />}{worker.status === 'paused' ? 'Resume' : 'Pause new work'}</button></div></div>}
  </aside>;
}
