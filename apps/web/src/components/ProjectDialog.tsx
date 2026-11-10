import { useCallback, useState, type FormEvent } from 'react';
import { ArrowUpRight, Box, Code2, FileSearch, Layers3, Plus } from 'lucide-react';
import type { NewProject, OfficeTemplate, Project } from '@amp/office-contracts';
import { api, json, type Mutate } from '../api';
import { Field, Modal } from './ui';

export const templates = [
  { key: 'log-monitor' as const, title: 'Log Monitor', description: 'Analyze logs, trace errors, and see the bigger picture.', icon: FileSearch, color: 'sage', roles: ['Manager', 'Logs Computers', 'Server Logs', 'Error Analysis', 'Statistics', 'Testing'] },
  { key: 'deployment' as const, title: 'Deployment', description: 'A focused team for building and shipping software.', icon: Code2, color: 'lavender', roles: ['Manager', 'Backend Agent', 'Windows Agent', 'Testing Agent', 'Security Agent'] },
  { key: 'inventory' as const, title: 'Inventory', description: 'Bring your inventory systems and workflows together.', icon: Box, color: 'sand', roles: ['Manager', 'Barcode Agent', 'Stock Agent', 'Receiving Agent', 'Database Agent', 'Frontend Agent'] },
  { key: 'blank' as const, title: 'Start from scratch', description: 'Your own office. Your own way of working.', icon: Layers3, color: 'sky', roles: ['Manager'] },
];
export function MiniOffice({ color = 'sage' }: { color?: string }) {
  return <div className={`mini-office mini-${color}`} aria-hidden="true"><div className="mini-floor"><div className="mini-wall mini-wall-back" /><div className="mini-wall mini-wall-side" /><div className="mini-window" /><div className="mini-plant"><i /><i /><i /></div><div className="mini-desk d1"><b /><i /></div><div className="mini-desk d2"><b /><i /></div><div className="mini-desk d3"><b /><i /></div><div className="mini-rug" /><div className="mini-sofa" /></div></div>;
}
export function ProjectDialog({ initialTemplate = 'blank', project, onClose, onCreated, mutate, busy }: { initialTemplate?: OfficeTemplate; project?: Project; onClose: () => void; onCreated: (id: string) => void; mutate: Mutate; busy: boolean }) {
  const [template, setTemplate] = useState<OfficeTemplate>(initialTemplate);
  const selected = templates.find(t => t.key === template)!;
  const [name, setName] = useState(project?.name ?? (initialTemplate === 'blank' ? '' : selected.title));
  const [description, setDescription] = useState(project?.description ?? '');
  const [goal, setGoal] = useState(project?.goal ?? '');
  const [theme, setTheme] = useState(project?.theme ?? selected.color);
  const [repositoryUrl, setRepositoryUrl] = useState(project?.repositoryUrl ?? '');
  const [archiveConfirm, setArchiveConfirm] = useState(false);
  const close = useCallback(onClose, [onClose]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    await mutate(async () => {
      const body: NewProject = { name: name.trim(), description, goal, theme, repositoryUrl: repositoryUrl.trim(), ...(!project ? { template } : {}) };
      const result = await api<{ project: Project }>(project ? `/api/projects/${project.id}` : '/api/projects', json(project ? 'PATCH' : 'POST', body));
      onClose();
      if (!project) onCreated(result.project.id);
    }, project ? 'Office settings saved' : 'Your new office is ready');
  }
  return <Modal title={project ? 'Office settings' : 'Create a new office'} subtitle={project ? 'A dedicated workspace for this project and its team.' : 'Every project gets an office, a manager, and a fresh start.'} onClose={close} wide>
    <form onSubmit={event => { void submit(event); }} className="dialog-form">
      {!project && <div className="template-picker">{templates.map(t => <button key={t.key} type="button" className={`template-option ${template === t.key ? 'selected' : ''}`} onClick={() => { setTemplate(t.key); setTheme(t.color); if (!name || templates.some(item => item.title === name)) setName(t.key === 'blank' ? '' : t.title); }}><t.icon size={19} /><span>{t.title}</span><small>{t.roles.length} {t.roles.length === 1 ? 'worker' : 'workers'}</small></button>)}</div>}
      <div className="form-grid"><Field label="Office name"><input required maxLength={120} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Log Monitor" autoFocus /></Field><Field label="Office palette"><select value={theme} onChange={e => setTheme(e.target.value)}><option value="sage">Sage & oak</option><option value="lavender">Lavender & birch</option><option value="sand">Sand & walnut</option><option value="sky">Sky & ash</option></select></Field></div>
      <Field label="Description"><input value={description} maxLength={1000} onChange={e => setDescription(e.target.value)} placeholder="What is this office working on?" /></Field>
      <Field label="Project goal" hint="Shared with this project's manager and used as project context."><textarea rows={3} value={goal} maxLength={12000} onChange={e => setGoal(e.target.value)} placeholder="Describe what a successful outcome looks like…" /></Field>
      <Field label="Git repository · optional" hint="A project reference. Adding a link does not grant a model access to a private repository."><input type="url" value={repositoryUrl} maxLength={2048} onChange={e => setRepositoryUrl(e.target.value)} placeholder="https://github.com/your-account/project" /></Field>
      {!project && <div className="team-preview"><span>YOUR STARTING TEAM</span><div>{selected.roles.map(role => <span key={role}>{role === 'Manager' ? '✦' : '•'} {role}</span>)}</div><small>Workers start ready, with no model connected. You can change the team at any time.</small></div>}
      {project && <div className="archive-row"><div><strong>{project.archived ? 'Restore this office' : 'Archive this office'}</strong><small>{project.archived ? 'Return this office to your active workspaces.' : 'Keep its conversations and files, and hide it from active offices.'}</small></div><button type="button" className={`button ${archiveConfirm ? 'button-danger' : 'button-ghost'}`} disabled={busy} onClick={() => { if (!project.archived && !archiveConfirm) { setArchiveConfirm(true); return; } void mutate(async () => { await api(`/api/projects/${project.id}`, json('PATCH', { archived: !project.archived })); onClose(); onCreated(''); }, project.archived ? 'Office restored' : 'Office archived'); }}>{archiveConfirm ? 'Confirm archive' : project.archived ? 'Restore' : 'Archive'}</button></div>}
      <div className="modal-actions"><button type="button" className="button button-ghost" onClick={onClose}>Cancel</button><button className="button button-primary" disabled={busy || !name.trim()} type="submit">{project ? 'Save changes' : <><Plus size={16} /> Create office <ArrowUpRight size={15} /></>}</button></div>
    </form>
  </Modal>;
}
