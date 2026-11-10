import { useState, type CSSProperties } from 'react';
import { CheckCheck, CircleUserRound, Crown, LocateFixed, Pencil, Plus, Search } from 'lucide-react';
import type { ProjectDetail, Worker, WorkerStatus } from '@amp/office-contracts';
import { AgentAvatar } from './AgentAvatar';
import { Empty } from './ui';

const stateLabels: Record<WorkerStatus, string> = { idle: 'Available', working: 'Working', waiting_approval: 'Needs approval', paused: 'Inactive', error: 'Needs attention' };
const teamColors = ['#7c3aed', '#0891b2', '#059669', '#d97706', '#db2777', '#4f46e5', '#2563eb'];
export function agentDepartmentColor(department: string) {
  let hash = 0;
  for (const letter of department) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
  return teamColors[hash % teamColors.length]!;
}

export interface AgentDirectoryProps {
  detail: ProjectDetail;
  onAdd: () => void;
  onEdit: (worker: Worker) => void;
  onLocate: (workerId: string) => void;
  onAssign: (workerId: string) => void;
  onOpen: (workerId: string) => void;
  onAvatars: () => void;
}

export function AgentDirectory({ detail, onAdd, onEdit, onLocate, onAssign, onOpen, onAvatars }: AgentDirectoryProps) {
  const [search, setSearch] = useState('');
  const [department, setDepartment] = useState('');
  const [status, setStatus] = useState('');
  const workers = detail.workers.filter(worker => worker.projectId === detail.project.id);
  const departments = [...new Set(workers.map(worker => worker.department).filter(Boolean))].sort();
  const filtered = workers.filter(worker => (!department || worker.department === department) && (!status || worker.status === status) && `${worker.name} ${worker.jobTitle} ${worker.role} ${worker.department}`.toLowerCase().includes(search.trim().toLowerCase()));
  const active = workers.filter(worker => worker.status !== 'paused').length;
  const working = workers.filter(worker => worker.status === 'working').length;
  return <section className="agent-directory">
    <div className="directory-heading">
      <div><h1>Agents</h1><p>{active} active {active === 1 ? 'employee' : 'employees'} · {working} working</p></div>
      <div className="directory-heading-actions"><button className="button button-ghost" onClick={onAvatars}><CircleUserRound size={15} /> Avatars</button><button className="button button-primary" onClick={onAdd}><Plus size={15} /> Add agent</button></div>
    </div>
    <div className="directory-toolbar">
      <label className="directory-search"><Search size={15} /><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search employees" aria-label="Search employees" /></label>
      <div className="directory-filters">
        <select aria-label="Filter agents by department" value={department} onChange={event => setDepartment(event.target.value)}><option value="">All departments</option>{departments.map(value => <option key={value} value={value}>{value}</option>)}</select>
        <select aria-label="Filter agents by status" value={status} onChange={event => setStatus(event.target.value)}><option value="">All statuses</option>{Object.entries(stateLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
      </div>
      <span className="directory-count">{filtered.length} of {workers.length}</span>
    </div>
    {filtered.length ? <div className="agent-card-grid">{filtered.map(worker => {
      const manager = workers.find(candidate => candidate.id === worker.reportingManagerId);
      const done = detail.tasks.filter(task => task.projectId === detail.project.id && task.workerId === worker.id && task.status === 'done').length;
      const color = agentDepartmentColor(worker.department || 'Unassigned');
      return <article className="agent-card" key={worker.id}>
        <div className="agent-card-header"><AgentAvatar name={worker.name} color={worker.color} avatar={worker.avatar} size={44} /><div className="agent-identity"><button className="agent-name-button" onClick={() => onOpen(worker.id)}>{worker.name}</button><span className="agent-role" style={{ '--department-color': color } as CSSProperties}>{worker.isManager && <Crown size={11} />}{worker.jobTitle || worker.role}</span></div><span className={`agent-state agent-state-${worker.status}`}><i />{stateLabels[worker.status]}</span></div>
        <div className={`agent-focus-strip ${worker.currentTask ? 'has-focus' : ''}`}>{worker.currentTask || 'No task in focus'}</div>
        <dl className="agent-profile-list"><div><dt>Team</dt><dd><i style={{ background: color }} />{worker.department || 'Unassigned'}</dd></div><div><dt>Manager</dt><dd>{manager?.name ?? '—'}</dd></div><div><dt>Desk</dt><dd>{worker.workspace || 'Unassigned'}</dd></div><div><dt>Done</dt><dd>{done} {done === 1 ? 'task' : 'tasks'}{done > 0 && <CheckCheck size={12} />}</dd></div></dl>
        <div className="agent-card-actions"><button onClick={() => onLocate(worker.id)}><LocateFixed size={13} /> Locate</button><button onClick={() => onAssign(worker.id)} disabled={worker.status === 'paused'}><Plus size={14} /> Assign</button><button onClick={() => onEdit(worker)}><Pencil size={13} /> Edit</button></div>
      </article>;
    })}</div> : workers.length ? <Empty icon={<Search size={25} />} title="No matching agents">Try a different name, department or status.</Empty> : <Empty icon={<CircleUserRound size={28} />} title="Add your first agent" action={<button className="button button-primary" onClick={onAdd}><Plus size={15} /> Add agent</button>}>Choose a role and a model to add a teammate to this office.</Empty>}
  </section>;
}

export function AgentAvatarGallery({ workers, onChoose }: { workers: Worker[]; onChoose: (worker: Worker) => void }) {
  return <div className="agent-avatar-gallery">{workers.map(worker => <button key={worker.id} onClick={() => onChoose(worker)}><AgentAvatar name={worker.name} color={worker.color} avatar={worker.avatar} size={72} /><strong>{worker.name}</strong><span>{worker.jobTitle || worker.role}</span><span className="agent-gallery-edit"><Pencil size={12} /> Customize avatar</span></button>)}</div>;
}
