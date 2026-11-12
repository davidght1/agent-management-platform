import { useId, useRef, useState } from 'react';
import { Check, RefreshCw, Search } from 'lucide-react';
import type { Connection, DesktopModelDescriptor } from '@amp/office-contracts';

export interface AgentConnectionGroup { label: string; connections: Connection[]; }
export function agentConnectionGroups(connections: Connection[]): AgentConnectionGroup[] {
  const groups: AgentConnectionGroup[] = [
    { label: 'Subscription accounts', connections: [] },
    { label: 'Free on this computer', connections: [] },
    { label: 'API connections', connections: [] },
  ];
  for (const connection of connections) {
    const index = connection.desktopProvider === 'ollama' || connection.provider === 'ollama' ? 1 : connection.desktopProvider === 'codex' || connection.desktopProvider === 'claude-code' ? 0 : 2;
    groups[index]!.connections.push(connection);
  }
  return groups.filter(group => group.connections.length > 0);
}

/** The native runtime supplies every offered model and label; there is no quality ranking. */
export function nativeModelChoices(connection: Connection, query = ''): DesktopModelDescriptor[] {
  const needle = query.trim().toLocaleLowerCase();
  return [...new Set(connection.models)].filter(id => id.trim()).map(id => {
    const descriptor = connection.modelDescriptors?.find(item => item.id === id);
    return { id, ...(descriptor?.displayName ? { displayName: descriptor.displayName } : {}), ...(descriptor?.description ? { description: descriptor.description } : {}), ...(descriptor?.isDefault === true ? { isDefault: true } : {}) };
  }).filter(model => !needle || `${model.id} ${model.displayName ?? ''} ${model.description ?? ''}`.toLocaleLowerCase().includes(needle));
}

/** Only one explicitly reported default can be preselected on an intentional connection change. */
export function defaultAgentModel(connection: Connection | undefined): string {
  if (!connection?.desktopProvider && connection?.provider !== 'ollama') return '';
  const defaults = nativeModelChoices(connection).filter(model => model.isDefault);
  return defaults.length === 1 ? defaults[0]!.id : '';
}

export function connectionNeedsAttention(connection: Connection): boolean {
  return connection.status !== 'connected' || connection.desktopProvider === 'claude-code' || connection.desktopProvider === 'codex' && connection.authMode !== 'subscription';
}

export function AgentModelSources() {
  return <div className="agent-model-sources" aria-label="Model connection sources">
    <div><strong>Subscription accounts</strong><span>Codex through your ChatGPT plan</span></div>
    <div><strong>Free on this computer</strong><span>Installed local models · no inference API fee</span></div>
    <div><strong>API connections</strong><span>Optional · separate provider billing</span></div>
  </div>;
}

export interface AgentModelPickerProps {
  connection: Connection;
  value: string;
  onChange: (value: string) => void;
  onRefresh?: () => Promise<void>;
  disabled?: boolean;
}

export function AgentModelPicker({ connection, value, onChange, onRefresh, disabled = false }: AgentModelPickerProps) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState('');
  const connectionRef = useRef(connection.id);
  connectionRef.current = connection.id;
  const models = nativeModelChoices(connection);
  const visible = nativeModelChoices(connection, query);
  const selected = models.find(model => model.id === value);
  const retained = Boolean(value) && !visible.some(model => model.id === value);
  const catalog = connection.modelCatalog;
  const checked = catalog?.checkedAt && Number.isFinite(Date.parse(catalog.checkedAt)) ? catalog.checkedAt : undefined;
  const state = catalog?.status ?? 'unavailable';
  const statusLabel = !catalog ? 'Availability not reported' : state === 'fresh' ? 'Model list checked' : state === 'stale' ? 'Last known model list' : 'Model list unavailable';
  async function refresh() {
    if (!onRefresh || disabled || refreshing) return;
    const requestedConnection = connection.id;
    setRefreshing(true); setRefreshError('');
    try { await onRefresh(); }
    catch (error) { if (connectionRef.current === requestedConnection) setRefreshError(error instanceof Error ? error.message : 'Available models could not be refreshed.'); }
    finally { if (connectionRef.current === requestedConnection) setRefreshing(false); }
  }
  return <section className="agent-model-picker" aria-label="Agent model selection">
    <div className="agent-model-picker-heading"><div><h4>Choose this agent’s model</h4><p>Each agent keeps its own connection and model.</p></div>{onRefresh && <button type="button" className="button button-ghost" disabled={disabled || refreshing} onClick={() => { void refresh(); }}><RefreshCw size={13} className={refreshing ? 'is-spinning' : ''} />{refreshing ? 'Refreshing models…' : 'Refresh available models'}</button>}</div>
    <div className={`agent-model-catalog-status is-${state}`} role="status" aria-label="Model availability"><span>{statusLabel}{catalog?.incomplete && ' · partial list'}</span>{checked ? <span>Last checked <time dateTime={checked}>{new Date(checked).toLocaleString()}</time></span> : <span>Last check not available</span>}{catalog?.message && <p>{catalog.message}</p>}{catalog?.incomplete && <p>The runtime returned only part of its model list. Refresh to check again.</p>}</div>
    {refreshError && <p className="inline-warning" role="alert">{refreshError}</p>}
    <label className="agent-model-search"><Search size={14} /><input type="search" aria-label="Search available models" value={query} onChange={event => setQuery(event.target.value)} disabled={disabled} placeholder="Search by model name, ID or description" /></label>
    <div className="agent-model-choice-heading"><label htmlFor={`${id}-model`}>Available models for this agent</label><span>{visible.length} of {models.length} returned</span></div>
    <select id={`${id}-model`} aria-label="Available models for this agent" className="agent-model-choice-list" size={Math.min(7, Math.max(3, visible.length + 1 + Number(retained)))} value={value} disabled={disabled} required onChange={event => onChange(event.target.value)}>
      <option value="" disabled>Choose an available model</option>
      {retained && <optgroup label="Current selection"><option value={value} disabled={!selected}>{selected?.displayName || value}{selected ? ' — current selection' : ' — unavailable in the returned list'}</option></optgroup>}
      {visible.map(model => <option key={model.id} value={model.id}>{model.displayName || model.id}{model.displayName && model.displayName !== model.id ? ` · ${model.id}` : ''}{model.isDefault ? ' · Provider default' : ''}</option>)}
    </select>
    {!visible.length && <p className="agent-model-empty">{query.trim() ? 'No returned models match this search. Your selection has been kept.' : 'No models were returned by this connection. Set up the connection or refresh its models.'}</p>}
    {value && <div className={`agent-model-selected ${!selected ? 'is-unavailable' : ''}`} aria-label="Selected model"><div><Check size={14} /><strong>{selected?.displayName || value}</strong>{selected?.isDefault && <span>Provider default</span>}</div><code>{value}</code>{selected?.description && <p>{selected.description}</p>}{!selected && <p>This saved selection is not in the returned model list. It is retained; choose another model explicitly to replace it.</p>}</div>}
    <p className="agent-model-source-note">{connection.desktopProvider === 'ollama' || connection.provider === 'ollama' ? 'Installed local models run on this computer without an account or inference API fee. Agent Office adds no request quota; memory and speed depend on your hardware.' : connection.desktopProvider === 'codex' ? 'Uses your ChatGPT plan through official Codex. Provider plan and rate limits apply. Agent Office adds no per-agent request quota.' : 'This native integration requires provider approval before it can be used. Its saved selection does not unlock the connection.'}</p>
  </section>;
}
