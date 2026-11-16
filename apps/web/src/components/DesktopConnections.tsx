import { Check, Download, ExternalLink, FolderOpen, HardDrive, LogIn, LogOut, RefreshCw, ShieldCheck, Terminal } from 'lucide-react';
import { useState } from 'react';
import type { Connection, DesktopPermission, DesktopProvider, DesktopProviderStatus, DesktopStatus } from '@amp/office-contracts';
import { api, json, type Mutate } from '../api';
import { desktopProviderLabels } from '../desktop';
import { Badge, Field } from './ui';
import { LocalModelCatalog } from './LocalModelCatalog';
import { DesktopMaintenance } from './DesktopMaintenance';

const setupLinks: Record<DesktopProvider, string> = {
  codex: 'https://developers.openai.com/codex/cli',
  'claude-code': 'https://code.claude.com/docs/en/setup',
  ollama: 'https://ollama.com/download',
};
const providerCopy: Record<DesktopProvider, string> = {
  codex: 'Use official Codex with your ChatGPT account. Sign-in opens in your browser.',
  'claude-code': 'Use official Claude Code with your Claude account. Complete its native sign-in.',
  ollama: 'Use models installed on this computer. No paid inference API key is required.',
};
const statusLabels: Record<DesktopProviderStatus['status'], string> = {
  missing: 'Setup required', 'signed-out': 'Sign in required', ready: 'Ready', error: 'Needs attention',
};

export interface DesktopConnectionsProps {
  status: DesktopStatus;
  connections: Connection[];
  mutate: Mutate;
  busy: boolean;
  onRefresh: () => Promise<void>;
  refreshError?: string;
}

export function DesktopConnections({ status, connections, mutate, busy, onRefresh, refreshError = '' }: DesktopConnectionsProps) {
  const [model, setModel] = useState('qwen3:0.6b');
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  async function refresh() {
    setRefreshing(true); setError('');
    try { await onRefresh(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Local status could not be refreshed.'); }
    finally { setRefreshing(false); }
  }
  async function action(path: string, body: unknown, message: string) {
    setError('');
    const ok = await mutate(async () => { await api(path, json('POST', body)); await onRefresh(); }, message);
    if (!ok) setError('The local action could not complete. Check the message and refresh status.');
  }
  const ollama = status.providers.find(provider => provider.provider === 'ollama');
  const pulling = status.downloads.some(download => download.status === 'downloading' || download.status === 'queued');
  const modelValid = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(model.trim()) && !/(?:^|[-:])cloud(?:$|[-:])/i.test(model.trim());
  return <section className="desktop-connections" aria-label="Desktop model connections">
    <div className="desktop-storage-note"><HardDrive size={19} /><div><strong>Your office, on this computer</strong><p>Projects and conversations are saved locally. They are not automatically synchronized with the website or another computer.</p></div><button className="button button-ghost" onClick={() => { void refresh(); }} disabled={refreshing || busy}><RefreshCw size={14} />{refreshing ? 'Refreshing…' : 'Refresh local status'}</button></div>
    {(refreshError || error) && <div className="inline-warning" role="status">{error || refreshError}</div>}
    <div className="desktop-provider-grid">{status.providers.map(provider => {
      const requiresApproval = provider.provider === 'claude-code' && provider.requiresProviderApproval === true;
      const connected = connections.find(connection => connection.desktopProvider === provider.provider && connection.status === 'connected');
      const waiting = provider.login?.status === 'starting' || provider.login?.status === 'waiting';
      return <article className={`desktop-provider-card desktop-provider-${provider.provider}`} key={provider.provider}>
        <header><span className="desktop-provider-icon">{provider.provider === 'ollama' ? <HardDrive size={25} /> : <Terminal size={25} />}</span><Badge tone={requiresApproval ? 'amber' : provider.status === 'ready' ? 'green' : provider.status === 'error' ? 'red' : 'amber'} dot>{requiresApproval ? 'Requires Anthropic approval' : statusLabels[provider.status]}</Badge></header>
        <h3>{desktopProviderLabels[provider.provider]}</h3><p>{requiresApproval ? 'Using a Claude subscription inside this third-party Office requires prior Anthropic approval, which this app does not have. Your approval cannot enable that integration.' : providerCopy[provider.provider]}</p>
        <p className="desktop-provider-message" role="status">{provider.message}</p>
        {provider.version && <small>Installed version {provider.version}</small>}
        {!requiresApproval && provider.account && <small>Signed in as {provider.account}</small>}
        {!requiresApproval && provider.login && <div className={`desktop-login-state is-${provider.login.status}`}><strong>{provider.login.status === 'completed' ? 'Native sign-in completed' : provider.login.status === 'failed' ? 'Sign-in needs attention' : 'Complete sign-in in your browser'}</strong><p>{provider.login.message}</p></div>}
        <div className="desktop-provider-actions">
          {requiresApproval && provider.installed && <button className="button button-primary" disabled={busy} onClick={() => { void action('/api/desktop/open-tool', { provider: 'claude-code' }, 'Opened standalone official Claude Code. Its commands are separate from Office workers.'); }}><ExternalLink size={14} />Open official Claude Code</button>}
          {!provider.installed && (provider.provider === 'ollama' ? <button className="button button-primary" onClick={() => document.getElementById('local-engine-maintenance')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}><Download size={14} />Open local engine setup</button> : <a className="button button-primary" href={setupLinks[provider.provider]} target="_blank" rel="noopener noreferrer">Set up {desktopProviderLabels[provider.provider]}<ExternalLink size={13} /></a>)}
          {!requiresApproval && provider.installed && provider.provider !== 'ollama' && !provider.authenticated && <button className="button button-primary" disabled={busy || waiting} onClick={() => { void action('/api/desktop/login', { provider: provider.provider }, 'Native sign-in started. Complete it in your browser.'); }}><LogIn size={14} />{waiting ? 'Waiting for sign-in…' : `Sign in to ${desktopProviderLabels[provider.provider]}`}</button>}
          {!requiresApproval && provider.status === 'ready' && !connected && <button className="button button-primary" disabled={busy || !provider.models.length} onClick={() => { void action('/api/desktop/connections', { provider: provider.provider }, `${desktopProviderLabels[provider.provider]} is available to your offices`); }}><Check size={14} />Use in my offices</button>}
          {!requiresApproval && connected && <span className="desktop-connected-label"><Check size={14} />Added to your connections</span>}
          {!requiresApproval && provider.installed && provider.authenticated && provider.provider !== 'ollama' && <button className="button button-ghost" disabled={busy} onClick={() => { void action('/api/desktop/logout', { provider: provider.provider }, 'Native account signed out'); }}><LogOut size={13} />Sign out</button>}
        </div>
        {requiresApproval ? <div className="desktop-model-list"><strong>Standalone tool only</strong><p>The official CLI opens in its own terminal. Its conversations and commands do not become Office worker runs. For Claude inside your offices, the optional Anthropic API connection below uses separate API billing.</p><a href="https://platform.claude.com/docs/en/agent-sdk/quickstart" target="_blank" rel="noopener noreferrer">Anthropic integration requirements<ExternalLink size={12} /></a></div> : <div className="desktop-model-list"><strong>{provider.provider === 'ollama' ? 'Available local chat models' : 'Models reported by the runtime'}</strong>{provider.models.length ? <ul>{provider.models.map(name => <li key={name}>{name}</li>)}</ul> : <p>{provider.provider === 'ollama' ? 'No verified local chat models are available yet. Download a text model or check its Ollama compatibility.' : 'Models appear after the runtime is ready and signed in.'}</p>}</div>}
      </article>;
    })}</div>
    <DesktopMaintenance status={status} mutate={mutate} busy={busy} onRefresh={onRefresh} />
    <LocalModelCatalog status={status} busy={busy} onDownload={model => action('/api/desktop/models/pull', { model }, 'Local model download started')} onDownloadBatch={models => action('/api/desktop/models/pull-batch', { models }, 'Selected local models added to the download queue')} />
    <details className="desktop-model-advanced"><summary>Advanced: download or update by exact model tag</summary><section className="desktop-model-download"><div><h3>Download by model tag</h3><p>Download or update an Ollama model on this computer. Model weights use disk space and memory; downloads need an internet connection. Refresh reads the installed catalog. New downloads are explicit; tracked library tags can receive automatic weight updates under maintenance settings.</p></div><form onSubmit={event => { event.preventDefault(); if (modelValid && !busy && !pulling && ollama?.installed) void action('/api/desktop/models/pull', { model: model.trim() }, 'Local model download started'); }}><Field label="Ollama model"><input aria-label="Ollama model to download" value={model} maxLength={160} onChange={event => setModel(event.target.value)} placeholder="qwen3:0.6b" /></Field><button className="button button-primary" disabled={busy || pulling || !modelValid || !ollama?.installed}><Download size={14} />Download / update model</button></form><p className="desktop-download-hint">Small starting examples: qwen3:0.6b (about 0.5 GB) or qwen3:1.7b (about 1.4 GB). Sizes depend on the selected tag. Check the model's licence and hardware requirements before downloading. <a href="https://ollama.com/library" target="_blank" rel="noopener noreferrer">Browse the Ollama library<ExternalLink size={12} /></a></p>
    </section></details>
    {status.downloads.length > 0 && <section className="desktop-download-queue" aria-label="Local model download queue"><div className="section-heading"><div><h3>Downloads on this computer</h3><p>Selected models download one at a time. You can cancel an active or queued download.</p></div></div><div className="desktop-downloads">{status.downloads.map(download => <article key={download.id} data-download-state={download.status}><div><strong>{download.model}</strong><span>{download.status === 'completed' ? 'Download completed' : download.status === 'failed' ? 'Download failed' : download.status === 'queued' ? 'Queued' : download.status === 'cancelled' ? 'Cancelled' : 'Downloading'}</span></div>{download.status === 'downloading' && <progress aria-label={`Download ${download.model}`} max={Math.max(1, download.total)} value={download.completed} />}<p role="status">{download.message}</p>{download.total > 0 && <small>{Math.round(download.completed / 1024 / 1024)} / {Math.round(download.total / 1024 / 1024)} MiB</small>}{(download.status === 'downloading' || download.status === 'queued') && <button className="button button-ghost" disabled={busy} onClick={() => { void action(`/api/desktop/models/downloads/${encodeURIComponent(download.id)}/cancel`, {}, 'Local model download cancelled'); }}>Cancel {download.status === 'queued' ? 'queued download' : 'download'}</button>}</article>)}</div></section>}
    <details className="desktop-data-location"><summary><FolderOpen size={14} />Local data location</summary><code>{status.dataDirectory}</code><p>Keep this folder when updating the application. Provider sign-in is managed by the official provider tools.</p></details>
  </section>;
}

export function DesktopPermissions({ permissions, mutate, busy }: { permissions: DesktopPermission[]; mutate: Mutate; busy: boolean }) {
  if (!permissions.length) return null;
  return <aside className="desktop-permission-panel" id="desktop-permissions" tabIndex={-1} aria-label="Local tool permission requests" role="region"><header><ShieldCheck size={20} /><div><h2>Local action needs your approval</h2><p>{permissions.length} pending {permissions.length === 1 ? 'request' : 'requests'} from the native coding tools.</p></div></header><div>{permissions.map(permission => <article key={permission.id}><div className="desktop-permission-heading"><strong>{permission.title}</strong><Badge tone="amber">{desktopProviderLabels[permission.provider]}</Badge></div>{(permission.projectName || permission.workerName) && <p>{permission.projectName}{permission.projectName && permission.workerName ? ' · ' : ''}{permission.workerName}</p>}<details className="desktop-permission-detail"><summary>Review exact proposed action</summary><pre dir="auto">{permission.description}</pre></details>{permission.command && <pre dir="auto">{permission.command}</pre>}{!!permission.paths?.length && <ul>{permission.paths.map(path => <li key={path}><code>{path}</code></li>)}</ul>}<small>Local job <code>{permission.jobId}</code> · {permission.kind}</small>{(permission.projectId || permission.workerId) && <small>Office {permission.projectId ?? 'Not reported'} · Worker {permission.workerId ?? 'Not reported'}</small>}<div className="desktop-permission-actions"><button className="button button-ghost" disabled={busy} onClick={() => { void mutate(async () => { await api(`/api/desktop/permissions/${encodeURIComponent(permission.id)}/decision`, json('POST', { decision: 'deny' })); }, 'Local action denied'); }}>Deny</button><button className="button button-primary" disabled={busy} onClick={() => { void mutate(async () => { await api(`/api/desktop/permissions/${encodeURIComponent(permission.id)}/decision`, json('POST', { decision: 'allow-once' })); }, 'Allowed this local action once'); }}>Allow once</button></div></article>)}</div></aside>;
}
