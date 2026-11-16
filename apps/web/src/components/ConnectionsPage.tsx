import { useCallback, useState, type FormEvent } from 'react';
import { ArrowUpRight, Check, ChevronRight, KeyRound, LockKeyhole, Plus, ShieldCheck, Sparkles, Trash2, Unplug } from 'lucide-react';
import type { Connection, ConnectionsResponse, Provider } from '@amp/office-contracts';
import { api, json, providerLabels, relativeTime, type Mutate } from '../api';
import { Badge, Empty, Field, Modal } from './ui';
import { connectionDescription } from '../desktop';
import { DesktopConnections } from './DesktopConnections';
import { DesktopBackup } from './DesktopBackup';

const vendors: { key: Provider; mark: string; detail: string; color: string }[] = [
  { key: 'openai', mark: '◉', detail: 'OpenAI models & managed Codex workers', color: 'openai' },
  { key: 'anthropic', mark: '✳', detail: 'Claude conversations & managed agents', color: 'anthropic' },
  { key: 'gemini', mark: '✦', detail: 'Google Gemini models', color: 'gemini' },
];
export function ConnectionDialog({ provider = 'openai', ready, mutate, busy, onClose }: { provider?: Provider; ready: boolean; mutate: Mutate; busy: boolean; onClose: () => void }) {
  const [selected, setSelected] = useState<Provider>(provider === 'ollama' ? 'openai' : provider);
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const close = useCallback(onClose, [onClose]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    await mutate(async () => { await api<{ connection: Connection }>('/api/connections', json('POST', { name: name.trim() || providerLabels[selected], provider: selected, apiKey: key.trim() })); setKey(''); onClose(); }, 'Provider connection saved');
  }
  return <Modal title="Connect a model provider" subtitle="Give your workers the models they need. Mix providers across your team." onClose={close}>
    <form className="dialog-form" onSubmit={e => { void submit(e); }}>
      <div className="vendor-picker">{vendors.map(v => <button type="button" key={v.key} className={selected === v.key ? 'selected' : ''} onClick={() => setSelected(v.key)}><span className={`provider-mark ${v.color}`}>{v.mark}</span>{providerLabels[v.key]}</button>)}</div>
      <Field label="Connection name"><input maxLength={120} value={name} onChange={e => setName(e.target.value)} placeholder={providerLabels[selected]} /></Field>
      <Field label="API key" hint="Your key is sent securely to the server and is never returned to the browser."><input type="password" required value={key} onChange={e => setKey(e.target.value)} maxLength={4096} autoComplete="off" spellCheck={false} placeholder="Paste your provider API key" /></Field>
      <div className="security-note"><ShieldCheck size={18} /><p>Credentials are stored encrypted. Model requests use your provider account and may incur usage charges. Signing in to this workspace is separate from connecting a model provider.</p></div>
      {!ready && <div className="inline-warning">Secure credential storage is not ready yet. Your administrator needs to complete the connection setup before keys can be saved.</div>}
      <div className="modal-actions"><button type="button" className="button button-ghost" onClick={onClose}>Cancel</button><button className="button button-primary" disabled={busy || !ready || !key.trim()}><KeyRound size={15} /> Connect provider</button></div>
    </form>
  </Modal>;
}
export function ConnectionsPage({ data, mutate, busy, onConnect, onRefreshDesktop, desktopRefreshError }: { data: ConnectionsResponse; mutate: Mutate; busy: boolean; onConnect: (provider?: Provider) => void; onRefreshDesktop?: () => Promise<void>; desktopRefreshError?: string }) {
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  return <div className="page-content connections-page"><div className="page-title-row"><div><h1>AI Integration</h1><p>Manage provider accounts and the models available to your teams.</p></div><button className="button button-primary" onClick={() => onConnect()}><Plus size={16} /> Add connection</button></div>
    {data.desktop && onRefreshDesktop && <DesktopConnections status={data.desktop} connections={data.connections} mutate={mutate} busy={busy} onRefresh={onRefreshDesktop} refreshError={desktopRefreshError ?? ''} />}
    <details className="desktop-api-options" open={!data.desktop}><summary>{data.desktop ? 'Optional: connect a paid provider API' : 'Provider API connections'}</summary><div className="provider-showcase">{vendors.map(v => <article key={v.key}><span className={`provider-mark provider-mark-large ${v.color}`}>{v.mark}</span><h3>{providerLabels[v.key]}</h3><p>{v.detail}</p><button className="inline-link" onClick={() => onConnect(v.key)}>Connect provider <ArrowUpRight size={14} /></button></article>)}</div></details>
    <section className="connections-section"><div className="section-heading"><div><h2>Your connections</h2><p>Available across your offices. Conversations stay inside their own project.</p></div><Badge>{data.connections.length} {data.connections.length === 1 ? 'connection' : 'connections'}</Badge></div>
      {!data.connections.length ? <Empty icon={<Unplug size={26} />} title="No provider connections yet" action={!data.desktop && <button className="button button-primary" onClick={() => onConnect()}><Plus size={15} /> Connect your first provider</button>}>{data.desktop ? 'Sign in above or install a local model, then choose Use in my offices.' : 'Add an API key, then choose a connection and model for each worker.'}</Empty> : <div className="connection-list">{data.connections.map(c => <div className="connection-row" key={c.id}><span className={`provider-mark ${c.provider}`}>{vendors.find(v => v.key === c.provider)?.mark ?? '◈'}</span><div className="connection-name"><strong>{c.name}</strong><span>{connectionDescription(c)} · {c.models.length} models available · added {relativeTime(c.createdAt)}</span></div><Badge tone={c.status === 'connected' ? 'green' : 'amber'} dot>{c.status === 'connected' ? 'Connected' : 'Needs attention'}</Badge><button className={`icon-button ${confirmDelete === c.id ? 'danger-icon' : ''}`} title={confirmDelete === c.id ? 'Confirm removal' : 'Remove connection'} aria-label={confirmDelete === c.id ? `Confirm removal of ${c.name}` : `Remove ${c.name}`} disabled={busy} onClick={() => { if (confirmDelete !== c.id) { setConfirmDelete(c.id); return; } void mutate(async () => { await api(`/api/connections/${c.id}`, json('DELETE')); setConfirmDelete(null); }, 'Provider connection removed'); }}>{confirmDelete === c.id ? <Check size={18} /> : <Trash2 size={17} />}</button></div>)}</div>}
    </section>{data.desktop && <DesktopBackup busy={busy} />}<div className="connection-explainer"><div><LockKeyhole size={22} /><h3>Credential security</h3><p>Keys stay on the server. Each worker has its own conversation, and each office keeps its own memory, tasks, and files.</p></div><div><Sparkles size={22} /><h3>Multiple providers</h3><p>Use Claude for one worker, Codex for another, and Gemini for a third. Choose the best fit for each role.</p></div><div><ChevronRight size={22} /><h3>Execution & approvals</h3><p>Give workers clear instructions, review their work, and decide when to approve tasks. Runs reflect real provider responses.</p></div></div>
  </div>;
}
