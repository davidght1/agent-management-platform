import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { BookOpen, Check, CircleUserRound, Cpu, FileText, Pause, Play, Search, Sparkles, UserRound, X } from 'lucide-react';
import type { Connection, ExternalTestRunView, NewWorker, Run, Runtime, Worker, WorkerPatchRequest } from '@amp/office-contracts';
import { api, json, providerLabels, RequestError, runtimeLabels, type Mutate } from '../api';
import { connectionDescription, connectionRuntimes, desktopRuntimeDescription, isDesktopRuntime } from '../desktop';
import { AgentAvatar } from './AgentAvatar';
import { agentDepartments, agentRoleCategories, agentRolePresets, type AgentRolePreset } from './role-catalog';
import { Field } from './ui';
import { assistedTestModelLabel, assistedTestModelNotice, assistedTestNotice } from '../external-test';
import { approximateWorkspace, numberedWorkspaces } from '../workspaces';
import { AgentModelPicker, AgentModelSources, agentConnectionGroups, connectionNeedsAttention, defaultAgentModel } from './AgentModelPicker';

export type AgentEditorTab = 'profile' | 'avatar' | 'instructions' | 'model';
export interface AgentEditorProps {
  projectId: string;
  workers: Worker[];
  worker?: Worker;
  connections: Connection[];
  runs: Run[];
  mutate: Mutate;
  busy: boolean;
  onClose: () => void;
  onConnect: () => void;
  onRefreshModels?: () => Promise<void>;
  initialTab?: AgentEditorTab;
  externalTestMode?: boolean;
  externalTestRuns?: ExternalTestRunView[];
}

const colors = ['#7c5cdb', '#2d9c95', '#e5b842', '#dc6b82', '#3c8fd1', '#ad6ecb', '#e28b49', '#617085'];
const roleByName = (name: string) => agentRolePresets.find(role => role.name.toLowerCase() === name.toLowerCase());
const editRevision = (worker?: Worker) => typeof worker?.editRevision === 'number' && Number.isSafeInteger(worker.editRevision) && worker.editRevision >= 0 ? worker.editRevision : undefined;

export function AgentEditor(props: AgentEditorProps) {
  const [baseline, setBaseline] = useState(() => props.worker ? { ...props.worker } : undefined);
  const [formRevision, setFormRevision] = useState(0);
  const [saveConflict, setSaveConflict] = useState(false);
  const [loadingLatest, setLoadingLatest] = useState(false);
  const [reloadError, setReloadError] = useState('');
  const reloadController = useRef<AbortController | null>(null);
  const baselineRef = useRef(baseline); baselineRef.current = baseline;
  const current = baseline ? props.worker?.id === baseline.id ? props.worker : props.workers.find(candidate => candidate.id === baseline.id && candidate.projectId === props.projectId) : undefined;
  const loadedRevision = editRevision(baseline), currentRevision = editRevision(current);
  const draftStale = !!baseline && (loadedRevision === undefined || saveConflict || currentRevision !== undefined && currentRevision > loadedRevision);
  useEffect(() => () => reloadController.current?.abort(), []);
  async function reload() {
    if (!baseline || loadingLatest) return;
    const opened = baseline;
    reloadController.current?.abort();
    const controller = new AbortController(); reloadController.current = controller;
    setLoadingLatest(true); setReloadError('');
    try {
      const { worker } = await api<{ worker: Worker }>(`/api/projects/${props.projectId}/workers/${opened.id}`, { signal: controller.signal });
      if (controller.signal.aborted || baselineRef.current !== opened) return;
      if (!worker || worker.id !== opened.id || worker.projectId !== props.projectId) throw new Error('This agent does not belong to this office.');
      if (editRevision(worker) === undefined) throw new Error('The latest agent did not include a valid edit version. Your draft is still open.');
      setBaseline({ ...worker }); setFormRevision(value => value + 1); setSaveConflict(false); setReloadError('');
    } catch (error) {
      if (!controller.signal.aborted && baselineRef.current === opened) setReloadError(error instanceof Error ? error.message : 'The latest agent could not be loaded. Your draft is still open.');
    } finally { if (!controller.signal.aborted) setLoadingLatest(false); }
  }
  const currentOperationsVerified = current && loadedRevision !== undefined && currentRevision !== undefined && currentRevision >= loadedRevision;
  const worker = baseline ? { ...baseline, ...(currentOperationsVerified ? { status: current.status, currentTask: current.currentTask } : {}) } : undefined;
  return <AgentEditorForm key={`${baseline?.id ?? 'new-agent'}-${formRevision}`} {...props} {...(worker ? { worker } : {})} draftStale={draftStale} loadingLatest={loadingLatest} reloadError={reloadError} onReload={() => { void reload(); }} onConflict={() => setSaveConflict(true)} />;
}

function AgentEditorForm({ projectId, workers: allWorkers, worker, connections, runs, mutate, busy, onClose, onConnect, onRefreshModels, initialTab = 'profile', externalTestMode = false, externalTestRuns = [], draftStale, loadingLatest, reloadError, onReload, onConflict }: AgentEditorProps & { draftStale: boolean; loadingLatest: boolean; reloadError: string; onReload: () => void; onConflict: () => void }) {
  const workers = allWorkers.filter(candidate => candidate.projectId === projectId);
  const id = useId();
  const container = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const defaultRole = roleByName(worker?.role ?? 'Delivery Manager');
  const occupied = new Map(workers.filter(candidate => candidate.id !== worker?.id && candidate.workspace).map(candidate => [candidate.workspace, candidate.name]));
  const firstDesk = numberedWorkspaces.find(desk => !occupied.has(desk)) ?? '';
  const [tab, setTab] = useState<AgentEditorTab>(initialTab);
  const [name, setName] = useState(worker?.name ?? '');
  const [role, setRole] = useState(worker?.role ?? defaultRole?.name ?? '');
  const [category, setCategory] = useState(defaultRole?.category ?? 'Project Management');
  const [roleSearch, setRoleSearch] = useState('');
  const [jobTitle, setJobTitle] = useState(worker?.jobTitle ?? '');
  const [department, setDepartment] = useState(worker?.department ?? defaultRole?.department ?? '');
  const [customDepartment, setCustomDepartment] = useState(false);
  const [reportingManagerId, setReportingManagerId] = useState(worker?.reportingManagerId ?? (worker ? '' : workers.find(candidate => candidate.isManager)?.id ?? ''));
  const [workspace, setWorkspace] = useState(worker?.workspace ?? firstDesk);
  const [active, setActive] = useState(worker?.status !== 'paused');
  const [instructions, setInstructions] = useState(worker?.instructions ?? defaultRole?.instructions ?? '');
  const [connectionId, setConnectionId] = useState(worker?.connectionId ?? '');
  const [runtime, setRuntime] = useState<Runtime>(worker?.runtime ?? 'chat');
  const [model, setModel] = useState(worker?.model ?? '');
  const [color, setColor] = useState(worker?.color ?? colors[workers.length % colors.length]!);
  const [avatar, setAvatar] = useState(worker?.avatar ?? workers.length % 12);
  const colorOptions = [...new Set([...(worker?.color ? [worker.color] : []), ...colors])];
  const preset = roleByName(role);
  const selectedConnection = connections.find(connection => connection.id === connectionId);
  const selectedManager = workers.find(candidate => candidate.id === reportingManagerId);
  const activeRun = runs.some(run => run.projectId === projectId && run.workerId === worker?.id && (run.status === 'starting' || run.status === 'running'));
  const activeTestClaim = externalTestMode && (externalTestRuns.some(run => run.projectId === projectId && run.workerId === worker?.id && run.status === 'working') || worker?.status === 'working');
  const instructionBytes = new TextEncoder().encode(instructions).length;
  const departments = [...new Set([...agentDepartments, ...workers.map(candidate => candidate.department).filter(Boolean), department].filter(Boolean))];
  const workspaceOptions = [...new Set(['CEO', ...numberedWorkspaces, ...workers.map(candidate => candidate.workspace).filter(Boolean), workspace].filter(Boolean))];
  const excludedManagers = new Set(worker ? [worker.id] : []);
  let changed = true;
  while (changed) {
    changed = false;
    for (const candidate of workers) if (candidate.reportingManagerId && excludedManagers.has(candidate.reportingManagerId) && !excludedManagers.has(candidate.id)) { excludedManagers.add(candidate.id); changed = true; }
  }
  const managerOptions = workers.filter(candidate => candidate.projectId === projectId && !excludedManagers.has(candidate.id));
  const matchingRoles = roleSearch.trim() ? agentRolePresets.filter(candidate => `${candidate.name} ${candidate.category} ${candidate.summary}`.toLowerCase().includes(roleSearch.trim().toLowerCase())) : [];
  const categoryRoles = agentRolePresets.filter(candidate => candidate.category === category);
  const allowedRuntimes = selectedConnection ? connectionRuntimes(selectedConnection) : ['chat'] as Runtime[];
  const runtimeMismatch = !allowedRuntimes.includes(runtime);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    container.current?.focus();
    function keyboard(event: KeyboardEvent) {
      const dialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')];
      if (dialogs.at(-1) !== container.current) return;
      if (event.key === 'Escape') { event.preventDefault(); closeRef.current(); return; }
      if (event.key !== 'Tab' || !container.current) return;
      const controls = [...container.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')];
      const first = controls[0], last = controls.at(-1);
      if (!first) { event.preventDefault(); container.current.focus(); }
      else if (event.shiftKey && (document.activeElement === first || document.activeElement === container.current)) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === container.current)) { event.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', keyboard);
    return () => { document.body.style.overflow = overflow; document.removeEventListener('keydown', keyboard); if (previous?.isConnected) previous.focus(); };
  }, []);

  function chooseRole(next: AgentRolePreset) {
    if (!instructions.trim() || instructions === preset?.instructions) setInstructions(next.instructions);
    if (!department || department === preset?.department) setDepartment(next.department);
    setRole(next.name); setCategory(next.category); setRoleSearch('');
  }
  function changeConnection(next: string) {
    const connection = connections.find(candidate => candidate.id === next);
    setConnectionId(next); setModel(defaultAgentModel(connection));
    setRuntime(connection ? connectionRuntimes(connection)[0]! : 'chat');
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    const expectedEditRevision = editRevision(worker);
    if (draftStale || loadingLatest || worker && expectedEditRevision === undefined || !name.trim() || !role.trim() || instructionBytes > 32_000 || activeTestClaim || (!externalTestMode && (runtimeMismatch || (connectionId && !model.trim())))) return;
    const body: NewWorker & WorkerPatchRequest = {
      name: name.trim(), role: role.trim(), jobTitle: jobTitle.trim(), department: department.trim(), reportingManagerId: reportingManagerId || null, workspace: workspace.trim(),
      instructions, ...(!externalTestMode ? { connectionId: connectionId || null, runtime, model: model.trim() } : {}), color, avatar, isManager: worker?.isManager ?? false,
      ...(!worker || active !== (worker.status !== 'paused') ? { status: active ? 'idle' : 'paused' } : {}),
      ...(worker && expectedEditRevision !== undefined ? { expectedEditRevision } : {}),
    };
    await mutate(async () => {
      try { await api(worker ? `/api/projects/${projectId}/workers/${worker.id}` : `/api/projects/${projectId}/workers`, json(worker ? 'PATCH' : 'POST', body)); }
      catch (error) { if (worker && error instanceof RequestError && error.status === 409) onConflict(); throw error; }
      onClose();
    }, worker ? 'Agent changes saved' : 'Agent added to this office');
  }
  async function toggleExisting() {
    const expectedEditRevision = editRevision(worker);
    if (!worker || activeTestClaim || draftStale || loadingLatest || expectedEditRevision === undefined) return;
    await mutate(async () => {
      try { await api(`/api/projects/${projectId}/workers/${worker.id}`, json('PATCH', { status: worker.status === 'paused' ? 'idle' : 'paused', expectedEditRevision })); }
      catch (error) { if (error instanceof RequestError && error.status === 409) onConflict(); throw error; }
      onClose();
    }, worker.status === 'paused' ? 'Agent reactivated' : externalTestMode ? 'Agent deactivated for new test claims' : 'Agent deactivated; existing provider work is not cancelled');
  }

  return <div className="agent-editor-backdrop modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="agent-editor" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} tabIndex={-1} ref={container}>
      <header className="agent-editor-heading"><div className="agent-editor-title"><AgentAvatar name={name || 'New agent'} color={color} avatar={avatar} size={42} /><div><h2 id={`${id}-title`}>{worker ? `Edit ${worker.name}` : 'Add new agent'}</h2><p>{jobTitle || role || 'Choose a role for your new teammate'}</p></div></div><button type="button" className="icon-button" aria-label="Close agent editor" onClick={onClose}><X size={18} /></button></header>
      <div className="agent-editor-tabs" role="tablist" aria-label="Agent settings" onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
        const current = tabs.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        event.preventDefault(); tabs[next]?.focus(); tabs[next]?.click();
      }}>{([
        ['profile', 'Profile', UserRound], ['avatar', 'Avatar', CircleUserRound], ['instructions', 'Instructions', FileText], ['model', 'AI model', Cpu],
      ] as const).map(([value, label, Icon]) => <button type="button" key={value} id={`${id}-${value}-tab`} role="tab" aria-selected={tab === value} aria-controls={`${id}-${value}`} className={tab === value ? 'active' : ''} onClick={() => setTab(value)}><Icon size={14} />{label}</button>)}</div>
      <form className="agent-editor-form" onSubmit={event => { void submit(event); }}>
        <div className="agent-editor-scroll">{draftStale && <div className="inline-warning" role="alert">This agent changed or its edit version needs verification. Your draft is still here and has not been saved. Load the latest agent before saving or changing its active status. Loading it discards this draft.<button type="button" className="inline-link" disabled={busy || loadingLatest} onClick={onReload}>{loadingLatest ? 'Loading latest agent…' : 'Load latest agent'}</button></div>}{reloadError && <div className="inline-warning" role="alert">{reloadError}</div>}<fieldset className="agent-editor-body" disabled={activeTestClaim}>{activeTestClaim && <div className="field-note external-test-notice">This agent has an active assisted-test claim. Profile edits are available after that claim finishes or expires.</div>}
          <section id={`${id}-profile`} role="tabpanel" aria-labelledby={`${id}-profile-tab`} hidden={tab !== 'profile'}>
            <Field label="Name"><input required value={name} maxLength={120} onChange={event => setName(event.target.value)} placeholder="Agent name" /></Field>
            <div className="agent-role-label">Role</div>
            <label className="agent-role-search"><Search size={14} /><input aria-label="Search predefined roles" placeholder={`Search ${agentRolePresets.length} roles...`} value={roleSearch} onChange={event => setRoleSearch(event.target.value)} /></label>
            {roleSearch.trim() && <div className="agent-role-results" aria-label="Matching roles">{matchingRoles.length ? matchingRoles.slice(0, 8).map(candidate => <button type="button" key={candidate.id} onClick={() => chooseRole(candidate)}><strong>{candidate.name}</strong><span>{candidate.category}</span></button>) : <p>No roles found. You can enter a custom role below.</p>}<small>{matchingRoles.length} matching {matchingRoles.length === 1 ? 'role' : 'roles'}</small></div>}
            <div className="agent-form-grid"><Field label="1 · Category"><select value={category} onChange={event => { const next = agentRolePresets.find(candidate => candidate.category === event.target.value); if (next) chooseRole(next); else { setRole(''); setCategory('Custom'); } }}><option value="Custom">Custom role</option>{agentRoleCategories.map(group => <option key={group.name} value={group.name}>{group.name} ({group.count})</option>)}</select></Field><Field label="2 · Role"><select value={preset?.id ?? '__custom'} onChange={event => { const next = agentRolePresets.find(candidate => candidate.id === event.target.value); if (next) chooseRole(next); else { setRole(''); setCategory('Custom'); } }}>{!preset && <option value="__custom">{role || 'Custom role'}</option>}{categoryRoles.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name} — {candidate.department}</option>)}{preset && <option value="__custom">Custom role…</option>}</select></Field></div>
            {!preset && <Field label="Custom role"><input value={role} required maxLength={240} onChange={event => setRole(event.target.value)} placeholder="Describe this agent’s role" /></Field>}
            <div className="agent-role-summary"><span className="agent-role-summary-icon"><FileText size={17} /></span><div><strong>{preset?.name || role || 'Custom role'}</strong><span>{preset?.category || 'Custom'}{department ? ` · ${department}` : ''}{selectedManager ? ` · reports to ${selectedManager.name}` : ''}</span><p>{preset?.summary || 'Define this agent’s responsibilities in the Instructions tab.'}</p></div><button type="button" onClick={() => setTab('instructions')}><BookOpen size={13} />{preset ? 'Predefined instructions' : 'Instructions'}</button></div>
            <p className="agent-field-note">Choose a category, then a role. The role brings predefined instructions; add your own on the Instructions tab.</p>
            <div className="agent-form-grid"><Field label="Job title" hint="Optional — shown instead of the role name"><input value={jobTitle} maxLength={100} onChange={event => setJobTitle(event.target.value)} placeholder={role || 'Job title'} /></Field><Field label="Department"><select value={customDepartment ? '__custom' : department} onChange={event => { if (event.target.value === '__custom') { setCustomDepartment(true); setDepartment(''); } else { setCustomDepartment(false); setDepartment(event.target.value); } }}><option value="">Unassigned</option>{departments.map(value => <option key={value} value={value}>{value}</option>)}<option value="__custom">Add department…</option></select>{customDepartment && <input aria-label="New department name" value={department} maxLength={100} onChange={event => setDepartment(event.target.value)} placeholder="New department name" />}</Field></div>
            <div className="agent-form-grid"><Field label="Reporting manager" hint="People in this agent’s reporting line are excluded to prevent cycles."><select value={reportingManagerId} onChange={event => setReportingManagerId(event.target.value)}><option value="">No reporting manager</option>{managerOptions.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name} — {candidate.jobTitle || candidate.role}</option>)}</select></Field><Field label="Workspace" hint="Numbered desks A-01–A-48 reserve an exact position. Other saved labels use an approximate position."><select value={workspace} onChange={event => setWorkspace(event.target.value)}><option value="">Unassigned</option>{workspaceOptions.map(value => <option key={value} value={value} disabled={occupied.has(value)}>{value === 'CEO' ? 'CEO · Manager cabin' : `${value} · ${approximateWorkspace(value) ? 'Saved label · approximate position' : 'Open Workspace'}`}{value === worker?.workspace ? ' — current desk' : occupied.has(value) ? ` — occupied by ${occupied.get(value)}` : ''}</option>)}</select></Field></div>
            <div className="agent-status-field"><span>Status</span><label className="agent-status-switch"><input type="checkbox" checked={active} onChange={event => setActive(event.target.checked)} /><span className="agent-toggle-track"><span /></span><span>{active ? 'Active — accepts new work' : 'Inactive — new work is paused'}</span></label>{activeRun && <small>Current provider work continues until it finishes, even when this agent is inactive.</small>}</div>
          </section>
          <section id={`${id}-avatar`} role="tabpanel" aria-labelledby={`${id}-avatar-tab`} hidden={tab !== 'avatar'}>
            <div className="agent-avatar-preview"><AgentAvatar name={name || 'New agent'} color={color} avatar={avatar} size={104} /><div><h3>{name || 'New agent'}</h3><p>Customize your agent’s appearance.</p><span>Preview updates immediately. Save changes to update the agent.</span></div></div>
            <div className="agent-role-label">Character</div><div className="agent-avatar-options">{Array.from({ length: 12 }, (_, value) => <button className={`agent-avatar-choice ${avatar % 12 === value ? 'selected' : ''}`} key={value} type="button" aria-label={`Choose character ${value + 1}`} aria-pressed={avatar % 12 === value} onClick={() => setAvatar(value)}><AgentAvatar name={`Character ${value + 1}`} color={color} avatar={value} size={58} />{avatar % 12 === value && <span><Check size={12} /></span>}</button>)}</div>
            <div className="agent-role-label">Outfit color</div><div className="agent-palette">{colorOptions.map(value => <button key={value} type="button" style={{ background: value }} className={color === value ? 'selected' : ''} aria-label={`Choose ${value} outfit color`} aria-pressed={color === value} onClick={() => setColor(value)}>{color === value && <Check size={15} />}</button>)}</div>
          </section>
          <section id={`${id}-instructions`} role="tabpanel" aria-labelledby={`${id}-instructions-tab`} hidden={tab !== 'instructions'}>
            <div className="agent-instructions-heading"><div><h3>Custom instructions</h3><p>Define how this agent should work in this office.</p></div>{preset && <button type="button" className="button button-ghost" title="Replace this instruction draft with the selected role’s predefined instructions" onClick={() => setInstructions(preset.instructions)}><BookOpen size={14} /> Use predefined instructions</button>}</div>
            <Field label="Instructions" hint="This agent keeps its own conversation. Only explicitly shared office context is included."><textarea rows={13} maxLength={32000} value={instructions} onChange={event => setInstructions(event.target.value)} placeholder="Responsibilities, working style, required checks and when to ask for approval…" /></Field><span className={`agent-instruction-count ${instructionBytes > 32000 ? 'is-error' : ''}`}>{instructionBytes.toLocaleString()} / 32,000 bytes</span>
          </section>
          <section id={`${id}-model`} role="tabpanel" aria-labelledby={`${id}-model-tab`} hidden={tab !== 'model'}>
            {externalTestMode ? <><div className="agent-instructions-heading"><div><h3>ChatGPT-assisted test</h3><p>Execution comes from the connected ChatGPT conversation.</p></div></div><Field label="Execution source"><input readOnly value={assistedTestModelLabel} /></Field><Field label="Exact model ID"><input readOnly value="Not verified" /></Field><div className="agent-model-note external-test-notice"><Cpu size={16} /><p>{assistedTestNotice} {assistedTestModelNotice}</p></div></> : <>
            <div className="agent-instructions-heading"><div><h3>AI integration</h3><p>Choose this agent’s connection and model. Other agents can use a different choice.</p></div><button type="button" className="button button-ghost" onClick={onConnect}><PlusConnectionIcon /> Set up connections</button></div>
            <AgentModelSources />
            <Field label="Provider connection"><select aria-label="Provider connection" value={connectionId} onChange={event => changeConnection(event.target.value)}><option value="">Set up later</option>{connectionId && !selectedConnection && <option value={connectionId} disabled>Saved connection — unavailable</option>}{agentConnectionGroups(connections).map(group => <optgroup key={group.label} label={group.label}>{group.connections.map(connection => <option key={connection.id} value={connection.id} disabled={connectionNeedsAttention(connection)}>{connection.name} · {connection.desktopProvider ? connectionDescription(connection) : providerLabels[connection.provider]}{connection.desktopProvider === 'claude-code' ? ' — provider approval required' : connectionNeedsAttention(connection) ? ' — needs attention' : ''}</option>)}</optgroup>)}</select></Field>
            {selectedConnection ? <><div className="agent-form-grid"><Field label="Runtime"><select value={runtime} onChange={event => setRuntime(event.target.value as Runtime)}>{runtimeMismatch && <option value={runtime} disabled>Choose a compatible runtime</option>}{allowedRuntimes.map(value => <option key={value} value={value}>{runtimeLabels[value]}</option>)}</select></Field>{!isDesktopRuntime(runtime) && <Field label="Model"><input required={!!connectionId} list={`${id}-models`} value={model} maxLength={200} onChange={event => setModel(event.target.value)} placeholder="Choose or enter a model ID" /><datalist id={`${id}-models`}>{selectedConnection.models.map(value => <option value={value} key={value} />)}</datalist></Field>}</div>{isDesktopRuntime(runtime) && <AgentModelPicker key={selectedConnection.id} connection={selectedConnection} value={model} onChange={setModel} disabled={busy || activeTestClaim} {...(onRefreshModels ? { onRefresh: onRefreshModels } : {})} />}<div className="agent-model-note"><Sparkles size={16} /><p>{desktopRuntimeDescription(runtime) ?? <>{runtime === 'chat' ? 'Conversation requests use this agent’s own chat and your shared office context. This runtime generates text and code; it has no browser, terminal or repository tools. Review and test generated products before accepting them.' : `Managed coding runs in ${selectedConnection.provider === 'openai' ? 'OpenAI’s' : 'Anthropic’s'} hosted sandbox. Provider permissions and supported models apply. Sandbox networking is disabled.`}{runtime === 'claude-managed' && ' Managed Claude runs have a $1.25 per-run budget.'} API usage is billed separately by the provider.</>}</p></div></> : <><div className="agent-model-note"><Cpu size={18} /><p>You can save this agent without a model and connect one later. Choose a native desktop connection or a provider API connection in AI Integration.</p></div>{connectionId && model && <div className="agent-model-preserved"><strong>Saved model selection</strong><code>{model}</code><p>The saved connection is unavailable. Choose a connection explicitly to replace it.</p></div>}</>}
            {activeRun && <div className="inline-warning">This agent has an active run. Changes to its model or instructions may need to wait until it finishes.</div>}
            </>}
          </section>
        </fieldset></div>
        <footer className="agent-editor-footer"><div>{worker && <button type="button" className={`button ${worker.status === 'paused' ? 'button-ghost' : 'button-danger'}`} disabled={busy || draftStale || loadingLatest || activeTestClaim || (worker.status === 'paused' && activeRun)} onClick={() => { void toggleExisting(); }}>{worker.status === 'paused' ? <Play size={14} /> : <Pause size={14} />}{worker.status === 'paused' ? 'Reactivate' : 'Deactivate'}</button>}</div><div><button type="button" className="button button-ghost" onClick={onClose}>Cancel</button><button type="submit" className="button button-primary" disabled={busy || draftStale || loadingLatest || activeTestClaim || !name.trim() || !role.trim() || instructionBytes > 32000 || (!externalTestMode && (runtimeMismatch || (!!connectionId && !model.trim())))}>{worker ? 'Save changes' : 'Add agent'}</button></div></footer>
      </form>
    </div>
  </div>;
}

function PlusConnectionIcon() { return <Cpu size={14} />; }
