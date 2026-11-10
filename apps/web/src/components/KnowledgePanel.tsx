import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Check, FileCode2, FileText, FolderOpen, Save, Trash2, Upload, X } from 'lucide-react';
import type { ProjectFile, ProjectMemory } from '@amp/office-contracts';
import { api, json, relativeTime, type Mutate } from '../api';
import { Badge, Empty, Modal } from './ui';
export function KnowledgePanel({ projectId, memory, files, mutate, busy }: { projectId: string; memory: ProjectMemory; files: ProjectFile[]; mutate: Mutate; busy: boolean }) {
  const [draft, setDraft] = useState(memory.content);
  const [savedDraft, setSavedDraft] = useState(memory.content);
  const [selectedFile, setSelectedFile] = useState<{ file: ProjectFile; content: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const dirty = draft !== savedDraft;
  useEffect(() => {
    // Reflect another session's saved memory without overwriting a local draft.
    if (draft === savedDraft) { setDraft(memory.content); setSavedDraft(memory.content); }
  }, [memory.content]);
  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0];
    if (!selected) return;
    event.target.value = '';
    await mutate(async () => {
      if (selected.size > 262_144) throw new Error('Choose a text file smaller than 256 KB.');
      const text = await selected.text();
      if (text.includes('\0')) throw new Error('This office accepts text and source files. Choose a text file to continue.');
      await api(`/api/projects/${projectId}/files`, json('POST', { name: selected.name, mimeType: selected.name.toLowerCase().endsWith('.json') ? 'application/json' : 'text/plain', content: text }));
    }, 'File added to this office');
  }
  return <section className="knowledge-panel"><div className="panel-toolbar"><div><h2>A shared understanding.</h2><p>Keep the context your team needs in this office, and nowhere else.</p></div><Badge tone="green"><FolderOpen size={12} /> Project scoped</Badge></div>
    <div className="knowledge-grid"><article className="memory-editor"><div className="editor-heading"><div><span className="small-icon"><FileText size={18} /></span><div><h3>Project memory</h3><p>Shared context for this office's workers</p></div></div><Badge tone={dirty ? 'amber' : 'neutral'}>{dirty ? 'Unsaved changes' : 'Saved'}</Badge></div><textarea dir="auto" aria-label="Project memory" value={draft} onChange={e => setDraft(e.target.value)} maxLength={64000} placeholder="Add project decisions, coding conventions, background information, or anything your team should remember…" /><div className="editor-footer"><span>{memory.updatedAt ? `Updated ${relativeTime(memory.updatedAt)}` : 'A clean page for your shared context'}</span><button className="button button-primary" disabled={busy || !dirty} onClick={() => { void mutate(async () => { await api(`/api/projects/${projectId}/memory`, json('PUT', { content: draft })); setSavedDraft(draft); }, 'Project memory saved'); }}><Save size={14} /> Save memory</button></div></article>
      <article className="files-panel"><div className="editor-heading"><div><span className="small-icon"><FolderOpen size={18} /></span><div><h3>Project files</h3><p>Notes, logs, and source files</p></div></div><button className="button button-small button-ghost" disabled={busy} onClick={() => fileInput.current?.click()}><Upload size={14} /> Add file</button><input ref={fileInput} type="file" hidden accept=".txt,.md,.log,.json,.yaml,.yml,.csv,.ts,.tsx,.js,.jsx,.py,.sh,.sql,.html,.css,.xml,.toml" onChange={e => { void upload(e); }} /></div>
        {!files.length ? <Empty icon={<FileCode2 size={26} />} title="Make room for context." action={<button className="button button-soft" disabled={busy} onClick={() => fileInput.current?.click()}><Upload size={14} /> Add a text file</button>}>Add a note, log, or source file up to 256 KB. Files stay private to this project.</Empty> : <div className="file-list">{files.map(file => <div className="file-row" key={file.id}><span className="file-icon"><FileText size={19} /></span><button className="file-name" onClick={() => { void mutate(async () => { setSelectedFile(await api<{ file: ProjectFile; content: string }>(`/api/projects/${projectId}/files/${file.id}`)); }); }}><strong>{file.name}</strong><span>{Math.max(1, Math.ceil(file.size / 1024))} KB · {relativeTime(file.createdAt)}</span></button><button className={`icon-button ${confirmDelete === file.id ? 'danger-icon' : ''}`} disabled={busy} aria-label={confirmDelete === file.id ? `Confirm deleting ${file.name}` : `Delete ${file.name}`} onClick={() => { if (confirmDelete !== file.id) { setConfirmDelete(file.id); return; } void mutate(async () => { await api(`/api/projects/${projectId}/files/${file.id}`, json('DELETE')); setConfirmDelete(null); }, 'File removed'); }}>{confirmDelete === file.id ? <Check size={16} /> : <Trash2 size={15} />}</button></div>)}</div>}
        <div className="files-note"><FolderOpen size={13} /> Other offices cannot access these files.</div>
      </article></div>
    {selectedFile && <Modal title={selectedFile.file.name} subtitle="Project file · text preview" onClose={() => setSelectedFile(null)} wide><pre className="file-preview">{selectedFile.content}</pre><div className="modal-actions"><button className="button button-primary" onClick={() => setSelectedFile(null)}><X size={14} /> Close preview</button></div></Modal>}
  </section>;
}
