import { useCallback, useState, type FormEvent } from 'react';
import { Box, Building2, Check, Code2, FileSearch, Layers3, Plus, Users } from 'lucide-react';
import type { NewProject, OfficeTemplate, Project } from '@amp/office-contracts';
import { api, json, RequestError, type Mutate } from '../api';
import { officePaletteOptions } from '../office-palettes';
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
  const [basis, setBasis] = useState<Project | undefined>(project);
  const [conflict, setConflict] = useState(false);
  const [startingPoint, setStartingPoint] = useState<'empty' | 'sample'>(initialTemplate === 'blank' ? 'empty' : 'sample');
  const selected = templates.find(t => t.key === template)!;
  const [name, setName] = useState(project?.name ?? (initialTemplate === 'blank' ? '' : selected.title));
  const [description, setDescription] = useState(project?.description ?? '');
  const [goal, setGoal] = useState(project?.goal ?? '');
  const [theme, setTheme] = useState(project?.theme ?? selected.color);
  const [repositoryUrl, setRepositoryUrl] = useState(project?.repositoryUrl ?? '');
  const [categories, setCategories] = useState<string[]>(project?.categories ?? (project ? [] : ['Software & IT']));
  const [customCategory, setCustomCategory] = useState('');
  const [addingCategory, setAddingCategory] = useState(false);
  const [archiveConfirm, setArchiveConfirm] = useState(false);
  const close = useCallback(onClose, [onClose]);
  const standardCategories = ['Software & IT', 'QA & Testing Agency', 'Marketing Agency', 'Content Creation Agency', 'Sales Agency', 'Consulting', 'Finance', 'Legal', 'HR & Recruitment', 'Design & Creative', 'Operations', 'Customer Support', 'Other'];
  const categoryOptions = [...new Set([...standardCategories, ...categories])];
  const dirty = !basis || name.trim() !== basis.name || description !== basis.description || goal !== basis.goal || theme !== basis.theme || repositoryUrl.trim() !== (basis.repositoryUrl ?? '') || JSON.stringify(categories) !== JSON.stringify(basis.categories ?? []);
  async function loadLatest() {
    if (!project) return;
    await mutate(async () => {
      const latest = (await api<{ project: Project }>(`/api/projects/${project.id}`)).project;
      setBasis(latest); setName(latest.name); setDescription(latest.description); setGoal(latest.goal); setTheme(latest.theme); setRepositoryUrl(latest.repositoryUrl ?? ''); setCategories(latest.categories ?? []);
      setCustomCategory(''); setAddingCategory(false); setArchiveConfirm(false); setConflict(false);
    }, 'Latest organization settings loaded');
  }
  function toggleCategory(category: string) {
    setCategories(current => current.includes(category) ? current.filter(value => value !== category) : current.length < 8 ? [...current, category] : current);
  }
  function addCategory() {
    const candidate = customCategory.trim();
    if (!candidate || categories.length >= 8) return;
    const value = categoryOptions.find(option => option.toLocaleLowerCase() === candidate.toLocaleLowerCase()) ?? candidate;
    setCategories(current => current.includes(value) ? current : [...current, value]);
    setCustomCategory('');
    setAddingCategory(false);
  }
  function chooseTemplate(value: OfficeTemplate) {
    const next = templates.find(item => item.key === value)!;
    setTemplate(value);
    setTheme(next.color);
    if (!name || templates.some(item => item.title === name)) setName(value === 'blank' ? '' : next.title);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || conflict || !dirty) return;
    await mutate(async () => {
      const body: NewProject & { categories: string[]; expectedUpdatedAt?: string | null } = { name: name.trim(), description, goal, theme, repositoryUrl: repositoryUrl.trim(), categories, ...(project ? { expectedUpdatedAt: basis?.updatedAt ?? null } : { template }) };
      try {
        const result = await api<{ project: Project }>(project ? `/api/projects/${project.id}` : '/api/projects', json(project ? 'PATCH' : 'POST', body));
        onClose();
        if (!project) onCreated(result.project.id);
      } catch (error) {
        if (error instanceof RequestError && error.status === 409) setConflict(true);
        throw error;
      }
    }, project ? 'Organization settings saved' : 'Your new organization is ready');
  }
  return <Modal title={project ? 'Organization settings' : 'Create New Organization'} subtitle={project ? 'Manage this organization and its independent project office.' : 'A new, independent virtual company with its own employees, agents, office and settings.'} onClose={close}>
    <form onSubmit={event => { void submit(event); }} onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.currentTarget.requestSubmit(); } }} className="dialog-form organization-dialog-form">
      <div className="organization-dialog-body">
        {conflict && <div className="inline-warning" role="alert">These settings could not be saved. Your draft is preserved. Loading the latest organization replaces this draft.<button type="button" className="inline-link" aria-label="Load latest organization settings" disabled={busy} onClick={() => { void loadLatest(); }}>Load latest</button></div>}
        <Field label="Organization name"><input required maxLength={120} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Log Monitor" autoFocus /></Field>
        <div className="field"><span>Category</span><div className="organization-category-options" role="group" aria-label="Organization categories">{categoryOptions.map(category => <button key={category} type="button" className={categories.includes(category) ? 'is-selected' : ''} aria-pressed={categories.includes(category)} disabled={busy || (categories.length >= 8 && !categories.includes(category))} onClick={() => toggleCategory(category)}>{categories.includes(category) && <Check size={11} />}{category}</button>)}{!addingCategory && <button type="button" className="organization-add-category" disabled={busy || categories.length >= 8} onClick={() => setAddingCategory(true)}><Plus size={12} /> Add category</button>}</div>{addingCategory && <div className="organization-custom-category"><input aria-label="New category" maxLength={50} placeholder="Category name" value={customCategory} onChange={event => setCustomCategory(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addCategory(); } if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setAddingCategory(false); setCustomCategory(''); } }} /><button type="button" className="button button-soft" disabled={busy || !customCategory.trim() || categories.length >= 8} onClick={addCategory}>Add</button><button type="button" className="text-button" onClick={() => { setAddingCategory(false); setCustomCategory(''); }}>Cancel</button></div>}<small>Choose one or more, or add your own.{categories.length >= 8 ? ' Up to 8 categories are selected.' : ''}</small></div>
        <Field label="Short description (optional)"><textarea rows={3} value={description} maxLength={project ? 1000 : 280} onChange={e => setDescription(e.target.value)} placeholder="What the organization does, in a sentence or two." /><span className="organization-description-counter">{description.length}/{project ? 1000 : 280}</span></Field>
        {!project && <div className="field"><span>Starting point</span><div className="organization-start-options" role="group" aria-label="Organization starting point"><button type="button" className={startingPoint === 'empty' ? 'is-selected' : ''} aria-pressed={startingPoint === 'empty'} onClick={() => { setStartingPoint('empty'); chooseTemplate('blank'); }}><span className="organization-start-icon"><Building2 size={20} /></span><i aria-hidden="true" /><strong>Empty office</strong><small>An office with its own Manager, ready for your employees.</small></button><button type="button" className={startingPoint === 'sample' ? 'is-selected' : ''} aria-pressed={startingPoint === 'sample'} onClick={() => { setStartingPoint('sample'); if (template === 'blank') chooseTemplate('deployment'); }}><span className="organization-start-icon"><Users size={20} /></span><i aria-hidden="true" /><strong>Sample team</strong><small>A ready-made team of agents to configure for your project.</small></button></div>{startingPoint === 'sample' && <div className="organization-team-picker"><Field label="Starting team"><select aria-label="Choose a starting team" value={template} onChange={event => chooseTemplate(event.target.value as OfficeTemplate)}>{templates.filter(item => item.key !== 'blank').map(item => <option key={item.key} value={item.key}>{item.title} · {item.roles.length} employees</option>)}</select></Field><div className="organization-team-preview">{selected.roles.map(role => <span key={role}>{role}</span>)}</div><small>Agents start available. Choose their models before assigning work.</small></div>}</div>}
        <details className="organization-advanced"><summary>Project goals &amp; settings</summary><Field label="Project goal" hint="Shared with this organization's Manager and agents as project context."><textarea rows={3} value={goal} maxLength={12000} onChange={e => setGoal(e.target.value)} placeholder="Describe what a successful outcome looks like…" /></Field><Field label="Git repository (optional)" hint="A reference link. Repository access is connected separately."><input type="url" value={repositoryUrl} maxLength={2048} onChange={e => setRepositoryUrl(e.target.value)} placeholder="https://github.com/your-account/project" /></Field><Field label="Office palette"><select value={theme} onChange={e => setTheme(e.target.value)}>{officePaletteOptions(theme).map(palette => <option key={palette.value} value={palette.value}>{palette.label}</option>)}</select></Field></details>
        {basis && <div className="archive-row"><div><strong>{basis.archived ? 'Restore this organization' : 'Archive this organization'}</strong><small>{basis.archived ? 'Return this office to your active organizations.' : 'Keep its conversations and files, and hide it from active organizations.'}</small></div><button type="button" className={`button ${archiveConfirm ? 'button-danger' : 'button-ghost'}`} disabled={busy || conflict} onClick={() => { if (!basis.archived && !archiveConfirm) { setArchiveConfirm(true); return; } void mutate(async () => { try { await api(`/api/projects/${basis.id}`, json('PATCH', { archived: !basis.archived, expectedUpdatedAt: basis.updatedAt })); onClose(); onCreated(''); } catch (error) { if (error instanceof RequestError && error.status === 409) setConflict(true); throw error; } }, basis.archived ? 'Organization restored' : 'Organization archived'); }}>{archiveConfirm ? 'Confirm archive' : basis.archived ? 'Restore' : 'Archive'}</button></div>}
      </div>
      <div className="modal-actions organization-dialog-footer"><small>Ctrl + Enter to {project ? 'save' : 'create'}</small><button type="button" className="button button-ghost" onClick={onClose}>Cancel</button><button className="button button-primary" disabled={busy || conflict || !dirty || !name.trim()} type="submit">{project ? 'Save changes' : 'Create organization'}</button></div>
    </form>
  </Modal>;
}
