import { ChevronDown, ChevronUp, Download, ExternalLink, HardDrive, Play, RefreshCw, Settings2, ShieldCheck, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { localModelCatalog, type DesktopMaintenanceSettings, type DesktopMaintenanceStatus, type DesktopOllamaEngineStatus, type DesktopStatus } from '@amp/office-contracts';
import { api, json, type Mutate } from '../api';
import { installedLocalModel, localModelSize } from '../local-models';
import { Badge, Spinner } from './ui';

type MaintenanceAction = 'check' | 'settings' | 'runtime/install' | 'runtime/start' | 'runtime/cancel' | 'models/track' | 'models/update';
type MaintenanceMutation = (action: MaintenanceAction, body: unknown) => Promise<void>;
const activeEngineStates = new Set<DesktopOllamaEngineStatus['status']>(['starting', 'downloading', 'verifying', 'installing', 'waiting-idle']);
const engineLabels: Record<DesktopOllamaEngineStatus['status'], string> = { 'not-installed': 'Setup available', stopped: 'Stopped', starting: 'Starting', ready: 'Ready', downloading: 'Downloading engine', verifying: 'Verifying download', installing: 'Installing engine', 'waiting-idle': 'Waiting for idle', failed: 'Needs attention' };
const modelLabels = { current: 'Matches last check', available: 'Update available', queued: 'Queued', updating: 'Updating', failed: 'Update failed', 'not-installed': 'Not installed', unknown: 'Not verified' } as const;
const policies: { key: keyof Pick<DesktopMaintenanceSettings, 'autoCheck' | 'autoRuntimeUpdates' | 'autoModelUpdates'>; label: string; detail: string }[] = [
  { key: 'autoCheck', label: 'Check for updates automatically', detail: 'Check official stable engine releases and tracked model versions while the app is running. Checks need internet access.' },
  { key: 'autoRuntimeUpdates', label: 'Update app-managed Ollama when idle', detail: 'Keep the app-managed engine on the checked stable release after local work finishes. External Ollama keeps its own update process.' },
  { key: 'autoModelUpdates', label: 'Update tracked model weights automatically', detail: 'Update the same installed tags when their weights change. New model families, sizes and packs are never selected automatically.' },
];

function checkedTime(value?: string) {
  if (!value) return 'Not yet checked';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Check time unavailable' : date.toLocaleString();
}

export function isNewerStableEngine(installed?: string, latest?: string): boolean {
  const version = (value?: string) => value?.match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  const current = version(installed), candidate = version(latest);
  if (!current || !candidate || candidate[4]) return false;
  for (let index = 1; index <= 3; index++) {
    if (Number(candidate[index]) !== Number(current[index])) return Number(candidate[index]) > Number(current[index]);
  }
  return !!current[4];
}

export function maintenanceActionUrl(action: MaintenanceAction): string {
  return action === 'check' || action === 'settings' ? `/api/desktop/maintenance/${action}` : `/api/desktop/${action}`;
}

export interface DesktopMaintenanceViewProps {
  maintenance: DesktopMaintenanceStatus;
  eligibleInstalledModels: string[];
  busy: boolean;
  onAction: MaintenanceMutation;
  error?: string;
}

export function DesktopMaintenanceView({ maintenance, eligibleInstalledModels, busy, onAction, error = '' }: DesktopMaintenanceViewProps) {
  const { engine, settings } = maintenance;
  const active = activeEngineStates.has(engine.status);
  const updateAvailable = isNewerStableEngine(engine.installedVersion, engine.latestVersion);
  const setupAvailable = engine.supported && (engine.mode === 'external' || !engine.installedVersion || engine.status === 'not-installed');
  const downloadSize = engine.downloadBytes ? localModelSize(engine.downloadBytes) : 'approximately 1.6 GB';
  const untracked = [...new Set(eligibleInstalledModels)].filter(model => !settings.trackedModels.includes(model));
  const tracked = settings.trackedModels.map(model => maintenance.models.find(entry => entry.model === model) ?? { model, state: 'unknown' as const, message: 'No version check is recorded for this tag.' });
  const availableModels = tracked.filter(model => model.state === 'available' || model.state === 'failed' && model.updateRetryAt).map(model => model.model);
  const updateBatch = availableModels.slice(0, 8);
  return <div className="desktop-maintenance-body">
    {(error || maintenance.error) && <div className="inline-warning" role="status"><strong>Update status needs attention</strong><p>{error || maintenance.error}</p><span>Offline or failed checks do not establish that the engine or model weights are current. Existing installed models remain available when their local engine is running.</span></div>}
    <section className="desktop-engine-card" aria-label="Local Ollama engine status">
      <div className="desktop-engine-heading"><span><HardDrive size={22} /></span><div><h3>Ollama engine</h3><p>{engine.mode === 'external' ? engine.installedVersion ? 'Existing external installation' : 'External Ollama mode' : 'Managed by Agent Office'}</p></div><Badge tone={engine.status === 'ready' ? 'green' : engine.status === 'failed' ? 'red' : 'amber'} dot>{engineLabels[engine.status]}</Badge></div>
      <p className="desktop-engine-message" role="status">{engine.message}</p>
      <dl className="desktop-engine-versions"><div><dt>Installed version</dt><dd>{engine.installedVersion ?? 'Not reported'}</dd></div><div><dt>Latest checked stable</dt><dd>{engine.latestVersion ?? 'Not yet checked'}</dd></div><div><dt>Last engine check</dt><dd><time dateTime={engine.lastCheckedAt}>{checkedTime(engine.lastCheckedAt)}</time></dd></div></dl>
      {(engine.updateError || engine.updateRetryAt) && <div className="inline-warning" role="status"><strong>Last engine update needs attention</strong>{engine.updateError && <p>{engine.updateError}</p>}{engine.updateRetryAt && <p>Next automatic retry no earlier than <time dateTime={engine.updateRetryAt}>{checkedTime(engine.updateRetryAt)}</time>.</p>}{engine.status === 'ready' && engine.installedVersion && <p>The installed engine {engine.installedVersion} is still ready.</p>}<p>Automatic retry is delayed. An explicit engine setup or update action can retry now.</p></div>}
      {engine.status === 'waiting-idle' && <div className="desktop-maintenance-idle"><ShieldCheck size={16} /><span>The engine update is waiting for local work to finish. No global Ollama process is stopped to force the update.</span></div>}
      {['downloading', 'verifying', 'installing'].includes(engine.status) && <div className="desktop-engine-progress"><progress aria-label="Local engine setup progress" {...(engine.status === 'downloading' && engine.downloadBytes ? { max: engine.downloadBytes, value: Math.max(0, Math.min(engine.completedBytes ?? 0, engine.downloadBytes)) } : {})} /><span>{engine.status === 'downloading' ? engine.downloadBytes ? `${engine.completedBytes ? localModelSize(engine.completedBytes) : '0 MB'} / ${localModelSize(engine.downloadBytes)}` : 'Downloading the official engine archive…' : engine.status === 'verifying' ? 'Verifying the official archive before installation…' : 'Installing the downloaded engine…'}</span></div>}
      {!engine.supported && <p className="desktop-maintenance-note">App-managed engine setup is available on supported Windows computers. An external Ollama installation can still be used on this computer.</p>}
      {engine.mode === 'external' && <p className="desktop-maintenance-note">Your external Ollama keeps its own update flow and is not replaced automatically. App-managed setup uses a separate private service and its own model storage. Existing external weights are not moved or copied; download selected models into managed storage when needed. The engine download is separate from model weights.</p>}
      {setupAvailable && !active && <div className="desktop-engine-install-note"><strong>First setup downloads the engine · {downloadSize}</strong><p>{engine.downloadBytes ? 'This is the size reported for the checked engine archive.' : 'The exact archive size will appear after an online release check.'} Model weights are a separate download; installing the engine does not choose a model pack or remove existing weights.</p></div>}
      <div className="desktop-engine-actions">
        {setupAvailable && !active && <button className="button button-primary" disabled={busy} onClick={() => { void onAction('runtime/install', {}); }}><Download size={14} />Install local engine · {downloadSize}</button>}
        {!setupAvailable && engine.supported && !active && updateAvailable && <button className="button button-primary" disabled={busy} onClick={() => { void onAction('runtime/install', {}); }}><Download size={14} />Update local engine</button>}
        {engine.mode === 'managed' && !!engine.installedVersion && ['stopped', 'failed'].includes(engine.status) && <button className="button button-ghost" disabled={busy} onClick={() => { void onAction('runtime/start', {}); }}><Play size={14} />Start local engine</button>}
        {active && engine.status !== 'starting' && <button className="button button-ghost" disabled={busy} onClick={() => { void onAction('runtime/cancel', {}); }}><X size={14} />Cancel engine {engine.mode === 'managed' && engine.installedVersion ? 'update' : 'setup'}</button>}
        {engine.mode === 'external' && <a className="button button-ghost" href="https://ollama.com/download" target="_blank" rel="noopener noreferrer">{engine.installedVersion ? 'Update external Ollama' : 'Set up external Ollama'}<ExternalLink size={12} /></a>}
      </div>
    </section>
    <section className="desktop-update-policies" aria-label="Automatic maintenance settings"><div><h3>Automatic maintenance</h3><p>Checks and updates apply while this app is running. Current and latest versions are compared with the last successful online check.</p></div>{policies.map(policy => <label key={policy.key}><input type="checkbox" checked={settings[policy.key]} disabled={busy} onChange={event => { void onAction('settings', { [policy.key]: event.target.checked }); }} /><span><strong>{policy.label}</strong><small>{policy.detail}</small></span></label>)}</section>
    <section className="desktop-tracked-models" aria-label="Tracked local model updates"><div className="desktop-tracked-heading"><div><h3>Tracked model weights</h3><p>Tracking follows exact installed library tags. A changed tag digest can download updated weights; it does not switch to another size or model family.</p></div><Badge>{settings.trackedModels.length} tracked</Badge></div>
      {!!untracked.length && <div className="desktop-track-existing"><div><strong>{untracked.length} installed library {untracked.length === 1 ? 'model can' : 'models can'} join automatic maintenance</strong><div>{untracked.map(model => <code key={model}>{model}</code>)}</div><p>Only these already installed tags will be tracked. Automatic model updates follow the setting above.</p></div><button className="button button-ghost" disabled={busy} onClick={() => { void onAction('models/track', { models: untracked, enabled: true }); }}>Track installed library models</button></div>}
      {!tracked.length ? <p className="desktop-maintenance-empty">No model tags are tracked yet. Library downloads you choose join tracking; automatic updates start only once weights are installed. Existing weights join only when you choose Track installed library models. No new model weights are downloaded just by opening this panel.</p> : <div className="desktop-model-updates">{tracked.map(model => <article key={model.model}><div className="desktop-model-update-heading"><code>{model.model}</code><Badge tone={model.state === 'current' ? 'green' : model.state === 'failed' ? 'red' : ['available', 'queued', 'updating'].includes(model.state) ? 'amber' : 'neutral'}>{modelLabels[model.state]}</Badge></div>{model.message && <p role="status">{model.message}</p>}{(model.updateError || model.updateRetryAt) && <div className="inline-warning" role="status"><strong>Automatic model retry delayed</strong>{model.updateError && <p>{model.updateError}</p>}{model.updateRetryAt && <p>Next automatic retry no earlier than <time dateTime={model.updateRetryAt}>{checkedTime(model.updateRetryAt)}</time>.</p>}<p>Use Retry model update to retry now when local work is idle. Existing installed weights are preserved.</p></div>}{model.state === 'not-installed' && <p>Weights are not installed. Choose a download in the library to install this tag.</p>}<details><summary>Version digests</summary><dl><div><dt>Installed digest</dt><dd><code>{model.installedDigest ?? 'Not reported'}</code></dd></div><div><dt>Latest checked digest</dt><dd><code>{model.latestDigest ?? 'Not yet checked'}</code></dd></div></dl></details><div className="desktop-model-update-actions">{(model.state === 'available' || model.state === 'failed' && model.updateRetryAt) && <button className="button button-ghost" disabled={busy} onClick={() => { void onAction('models/update', { models: [model.model] }); }}><Download size={12} />{model.updateRetryAt ? 'Retry model update' : 'Update model'}</button>}<button className="text-button" disabled={busy} onClick={() => { void onAction('models/track', { models: [model.model], enabled: false }); }}>Stop tracking {model.model}</button></div></article>)}</div>}
      {!!availableModels.length && <div className="desktop-model-update-batch"><button className="button button-primary" disabled={busy} onClick={() => { void onAction('models/update', { models: updateBatch }); }}><Download size={14} />{availableModels.length > 8 ? 'Update next 8 models' : `Update ${availableModels.length} tracked ${availableModels.length === 1 ? 'model' : 'models'}`}</button>{availableModels.length > 8 && <p>{availableModels.length - 8} more available {availableModels.length - 8 === 1 ? 'update remains' : 'updates remain'} for a later batch. This action selects only the first eight listed available tags.</p>}</div>}
    </section>
    <div className="desktop-maintenance-footer"><div><span>Last update check: <time dateTime={maintenance.lastCheckedAt}>{checkedTime(maintenance.lastCheckedAt)}</time></span>{maintenance.checking && <Spinner label="Checking official update sources" />}</div><button className="button button-ghost" disabled={busy || maintenance.checking} onClick={() => { void onAction('check', {}); }}><RefreshCw size={14} />Check for updates</button></div>
    <p className="desktop-maintenance-app-note">Agent Office itself updates through your private GitHub installer workflow. <a href="https://github.com/davidght1/agent-management-platform/actions/workflows/desktop.yml" target="_blank" rel="noopener noreferrer">Open app downloads<ExternalLink size={12} /></a> Automatic engine or tracked-model maintenance does not update the app or its bundled catalog.</p>
  </div>;
}

export function DesktopMaintenance({ status, mutate, busy, onRefresh }: { status: DesktopStatus; mutate: Mutate; busy: boolean; onRefresh: () => Promise<void> }) {
  const [open, setOpen] = useState(true);
  const [maintenance, setMaintenance] = useState<DesktopMaintenanceStatus | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let running = false;
    async function refresh() {
      if (running || controller.signal.aborted || document.hidden) return;
      running = true;
      try {
        const next = await api<DesktopMaintenanceStatus>('/api/desktop/maintenance', { signal: controller.signal });
        if (!controller.signal.aborted) { setMaintenance(next); setError(''); }
      } catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Maintenance status is unavailable.'); }
      finally { running = false; }
    }
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 5_000);
    function visible() { if (!document.hidden) void refresh(); }
    document.addEventListener('visibilitychange', visible);
    return () => { controller.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', visible); };
  }, [open, attempt]);
  async function action(path: MaintenanceAction, body: unknown) {
    const ok = await mutate(async () => {
      await api(maintenanceActionUrl(path), json('POST', body));
      const next = await api<DesktopMaintenanceStatus>('/api/desktop/maintenance');
      setMaintenance(next); setError('');
      await onRefresh();
    }, path === 'settings' ? 'Local maintenance preferences saved' : path === 'models/track' ? 'Tracked model choices saved' : 'Local maintenance request recorded');
    if (!ok) setError('The maintenance request could not complete. Review the recorded error and try again when ready.');
  }
  const ollama = status.providers.find(provider => provider.provider === 'ollama');
  const installed = ollama?.installedModels ?? ollama?.models ?? [];
  const eligible = localModelCatalog.filter(model => installedLocalModel(model.tag, installed)).map(model => model.tag);
  return <section className="desktop-maintenance" id="local-engine-maintenance" aria-label="Local engine and update maintenance"><header><span className="desktop-maintenance-icon"><Settings2 size={20} /></span><div><h2>Local engine &amp; updates</h2><p>Set up the local engine and maintain the installed models you choose.</p></div><button className="icon-button" aria-label={open ? 'Hide local engine updates' : 'Show local engine updates'} aria-expanded={open} onClick={() => setOpen(current => !current)}>{open ? <ChevronUp size={18} /> : <ChevronDown size={18} />}</button></header>{open && (maintenance ? <DesktopMaintenanceView maintenance={maintenance} eligibleInstalledModels={eligible} busy={busy} onAction={action} error={error} /> : <div className="desktop-maintenance-loading">{error ? <><p className="inline-warning" role="status">{error}</p><button className="button button-ghost" onClick={() => setAttempt(current => current + 1)}>Retry maintenance status</button></> : <Spinner label="Reading local engine and update status" />}</div>)}</section>;
}
