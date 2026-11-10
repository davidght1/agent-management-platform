import { useState, type FormEvent } from 'react';
import { Sparkles } from 'lucide-react';
import type { Connection, NewWorker, Provider, Runtime, Worker } from '@amp/office-contracts';
import { api, json, providerLabels, runtimeLabels, type Mutate } from '../api';
import { Avatar, Field } from './ui';
const colors = ['#b3a2d4', '#83ad99', '#d1ad7a', '#87b2ce', '#cd91a0', '#9eaaa1'];
export function WorkerForm({ projectId, worker, connections, mutate, busy, onDone, onConnect }: { projectId: string; worker?: Worker; connections: Connection[]; mutate: Mutate; busy: boolean; onDone: () => void; onConnect: () => void }) {
  const [name, setName] = useState(worker?.name ?? '');
  const [role, setRole] = useState(worker?.role ?? '');
  const [instructions, setInstructions] = useState(worker?.instructions ?? '');
  const [connectionId, setConnectionId] = useState(worker?.connectionId ?? '');
  const [runtime, setRuntime] = useState<Runtime>(worker?.runtime ?? 'chat');
  const [model, setModel] = useState(worker?.model ?? '');
  const [color, setColor] = useState(worker?.color ?? colors[Math.floor(Math.random() * colors.length)]!);
  const [avatar] = useState(worker?.avatar ?? Math.floor(Math.random() * 8));
  const selected = connections.find(c => c.id === connectionId);
  function connectionChanged(id: string) { setConnectionId(id); setModel(''); setRuntime('chat'); }
  const expectedProvider: Partial<Record<Runtime, Provider>> = { codex: 'openai', 'claude-managed': 'anthropic' };
  async function submit(event: FormEvent) {
    event.preventDefault();
    const body: NewWorker = { name: name.trim(), role: role.trim(), instructions, connectionId: connectionId || null, runtime, model, color, avatar, isManager: worker?.isManager ?? false };
    if (expectedProvider[runtime] && selected?.provider !== expectedProvider[runtime]) return;
    await mutate(async () => { await api(worker ? `/api/projects/${projectId}/workers/${worker.id}` : `/api/projects/${projectId}/workers`, json(worker ? 'PATCH' : 'POST', body)); onDone(); }, worker ? 'Worker settings saved' : 'A new teammate joined your office');
  }
  return <form onSubmit={e => { void submit(e); }} className="dialog-form worker-form">
    <div className="worker-appearance"><Avatar name={name || 'New worker'} color={color} size="large" manager={worker?.isManager ?? false} /><div><span>WORKER APPEARANCE</span><div className="color-options">{colors.map(value => <button type="button" key={value} className={color === value ? 'chosen' : ''} style={{ backgroundColor: value }} aria-label={`Choose ${value} avatar color`} aria-pressed={color === value} onClick={() => setColor(value)} />)}</div></div></div>
    <div className="form-grid"><Field label="Name"><input required maxLength={120} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Error Analysis" /></Field><Field label="Role"><input required maxLength={160} value={role} onChange={e => setRole(e.target.value)} placeholder="e.g. Log analyst" /></Field></div>
    <Field label="Instructions" hint="This worker keeps its own conversation. Only this office's shared context is included."><textarea rows={4} value={instructions} maxLength={24000} onChange={e => setInstructions(e.target.value)} placeholder="Describe this worker's responsibilities and how it should approach its work…" /></Field>
    <Field label="Model connection"><select value={connectionId} onChange={e => connectionChanged(e.target.value)}><option value="">Set up later</option>{connections.map(c => <option key={c.id} value={c.id} disabled={c.status !== 'connected'}>{c.name} · {providerLabels[c.provider]}{c.status !== 'connected' ? ' · needs attention' : ''}</option>)}</select></Field>
    {connections.length === 0 && <button type="button" className="inline-link" onClick={onConnect}><Sparkles size={14} /> Connect a model provider</button>}
    {selected && <div className="form-grid"><Field label="Runtime"><select value={runtime} onChange={e => setRuntime(e.target.value as Runtime)}><option value="chat">{runtimeLabels.chat}</option>{selected.provider === 'openai' && <option value="codex">{runtimeLabels.codex}</option>}{selected.provider === 'anthropic' && <option value="claude-managed">{runtimeLabels['claude-managed']}</option>}</select></Field><Field label="Model"><input list={`models-${worker?.id ?? 'new'}`} value={model} onChange={e => setModel(e.target.value)} placeholder="Select or enter model ID" required={!!connectionId} maxLength={200} /><datalist id={`models-${worker?.id ?? 'new'}`}>{selected.models.map(m => <option key={m} value={m} />)}</datalist></Field></div>}
    {selected && runtime !== 'chat' && <p className="field-note">Managed coding uses your provider's hosted agent service. Availability and supported models depend on your provider account.{runtime === 'claude-managed' && ' Managed Claude runs have a $1.25 spending limit per run, and sandbox networking is disabled.'}</p>}
    <div className="modal-actions"><button type="button" className="button button-ghost" onClick={onDone}>Cancel</button><button className="button button-primary" type="submit" disabled={busy || !name.trim() || !role.trim() || (!!connectionId && !model.trim())}>{worker ? 'Save worker' : 'Add worker'}</button></div>
  </form>;
}
