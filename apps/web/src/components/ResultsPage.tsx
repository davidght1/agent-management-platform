import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUpRight, Check, CheckCheck, Clipboard, Code2, Download, ExternalLink, FileCode2, FileText, FolderOpen, Globe2, ListTodo, LoaderCircle, MessageSquare, Pencil, Plus, RefreshCw, Send, ShieldCheck } from 'lucide-react';
import type { ExternalTestRunView, ProjectDetail, ProjectFile, ProjectResult, ResultFeedback, ResultKind, ResultsResponse, ResultStatus, Run } from '@amp/office-contracts';
import { isIncompleteOutputWarning } from '@amp/office-contracts';
import { api, json, relativeTime, RequestError, type Mutate } from '../api';
import { assistedTestModelLabel, assistedTestModelNotice } from '../external-test';
import { AgentAvatar } from './AgentAvatar';
import { detectScriptResult, ReadableResult, ScriptDeliveryPanel, StaticSvgPreview, staticSvgDataUrl } from './ResultDelivery';
import { Empty, Field, Modal, Spinner } from './ui';
import { ResultRevisionDialog } from './ResultRevisionDialog';
import { ResultPreview } from './ResultPreview';
import { confirmLeavePreview } from '../preview-unsaved';

export interface ResultsPageProps {
  detail: ProjectDetail;
  mutate: Mutate;
  busy: boolean;
  onOpenWorker: (workerId: string) => void;
  onOpenTasks: (taskId?: string) => void;
  onOpenKnowledge: () => void;
}

const kinds: { value: ResultKind; label: string; icon: typeof Globe2 }[] = [
  { value: 'website', label: 'Website', icon: Globe2 },
  { value: 'code', label: 'Code', icon: Code2 },
  { value: 'document', label: 'Document', icon: FileText },
  { value: 'report', label: 'Report', icon: ListTodo },
  { value: 'other', label: 'Other', icon: FolderOpen },
];
const statuses: { value: ResultStatus; label: string }[] = [
  { value: 'draft', label: 'Draft' },
  { value: 'ready_for_review', label: 'Ready for review' },
  { value: 'changes_requested', label: 'Changes requested' },
  { value: 'accepted', label: 'Accepted' },
];
const byteLength = (text: string) => new TextEncoder().encode(text).length;
const statusLabel = (value: ResultStatus) => statuses.find(status => status.value === value)?.label ?? value;

/** Only an external HTTPS document may receive same-origin iframe capabilities. */
export function resultWebsiteUrl(value: string | null, applicationOrigin: string): string | null {
  if (!value?.trim()) return null;
  try {
    const target = new URL(value.trim());
    const application = new URL(applicationOrigin);
    const host = (url: URL) => url.hostname.toLowerCase().replace(/\.$/, '');
    if (target.protocol !== 'https:' || target.username || target.password || !target.hostname || host(target) === host(application)) return null;
    return target.href;
  } catch { return null; }
}

function resultLinkUrl(value: string | null): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && !url.username && !url.password && url.hostname ? url.href : null;
  } catch { return null; }
}

function downloadResult(result: ProjectResult) {
  const name = result.title.replace(/[\\/:*?"<>|]/g, '-').replace(/\p{C}/gu, '').slice(0, 120).trim() || 'result';
  const html = result.kind === 'code' ? singleFileHtml(result.content) : null;
  const svg = result.kind === 'code' ? staticSvgDataUrl(result.content) : null;
  const extension = /\.[a-z0-9]{1,8}$/i.test(name) ? '' : html ? '.html' : svg ? '.svg' : result.kind === 'report' || result.kind === 'document' ? '.md' : '.txt';
  const content = html ?? (svg ? decodeURIComponent(svg.slice(svg.indexOf(',') + 1)) : result.content);
  const url = URL.createObjectURL(new Blob([content], { type: 'application/octet-stream' }));
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = name + extension; anchor.hidden = true; document.body.appendChild(anchor); anchor.click(); anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function singleFileHtml(content: string): string | null {
  const trimmed = content.trim();
  if (/^(?:<!doctype\s+html\b|<html\b)/i.test(trimmed)) return trimmed;
  const fenced = trimmed.match(/^```html\s*\n([\s\S]*?)\n```$/i)?.[1]?.trim();
  return fenced && /^(?:<!doctype\s+html\b|<html\b)/i.test(fenced) ? fenced : null;
}

function adoptedOutputKind(content: string): ResultKind {
  return singleFileHtml(content) || staticSvgDataUrl(content) ? 'code' : 'document';
}

/** Prefer a working surface on entry, without overriding a user's selection. */
export function selectResultForReview(results: ProjectResult[], selectedId: string | null, applicationOrigin: string): ProjectResult | null {
  const selected = selectedId ? results.find(result => result.id === selectedId) : null;
  if (selected) return selected;
  const recent = [...results].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const current = recent.filter(result => !result.supersededByResultId);
  return current.find(result => result.kind === 'website' ? !!resultWebsiteUrl(result.url, applicationOrigin) : result.kind === 'code' && !!(singleFileHtml(result.content) || staticSvgDataUrl(result.content))) ?? current[0] ?? recent[0] ?? null;
}

interface ResultDraft {
  title: string;
  kind: ResultKind;
  status: ResultStatus;
  summary: string;
  content: string;
  url: string;
  workerId: string;
  taskId: string;
  runId: string;
  fileId: string;
  supersedesResultId: string;
}
const emptyDraft = (): ResultDraft => ({ title: '', kind: 'document', status: 'draft', summary: '', content: '', url: '', workerId: '', taskId: '', runId: '', fileId: '', supersedesResultId: '' });
function draftFromResult(result: ProjectResult): ResultDraft {
  return { title: result.title, kind: result.kind, status: result.status, summary: result.summary, content: result.content, url: result.url ?? '', workerId: result.workerId ?? '', taskId: result.taskId ?? '', runId: result.runId ?? '', fileId: result.fileId ?? '', supersedesResultId: result.supersedesResultId ?? '' };
}

export type ResultOutput = { source: 'provider'; run: Run } | { source: 'chatgpt_assisted_test'; run: ExternalTestRunView };

/** Assisted records stay separate from provider runs, including when adopted. */
export function collectResultOutputs(detail: ProjectDetail): ResultOutput[] {
  const projectId = detail.project.id;
  const workers = new Set(detail.workers.filter(worker => worker.projectId === projectId).map(worker => worker.id));
  const provider: ResultOutput[] = detail.runs.filter(run => run.projectId === projectId && workers.has(run.workerId) && run.status === 'completed' && !!run.output.trim()).map(run => ({ source: 'provider', run }));
  const test = detail.externalTest;
  const assisted: ResultOutput[] = detail.project.isTestOffice && test?.office.projectId === projectId && test.office.executionSource === 'chatgpt_assisted_test'
    ? test.runs.filter(run => run.projectId === projectId && workers.has(run.workerId) && run.executionSource === 'chatgpt_assisted_test' && run.status === 'completed' && !!run.output.trim()).map(run => ({ source: 'chatgpt_assisted_test', run })) : [];
  return [...provider, ...assisted].sort((a, b) => Date.parse(b.run.finishedAt || b.run.createdAt) - Date.parse(a.run.finishedAt || a.run.createdAt));
}

/** Adopt the exact recorded response; choosing a preview kind does not accept its quality. */
export function providerOutputDraft(detail: ProjectDetail, runId: string): ResultDraft | null {
  const output = collectResultOutputs(detail).find(item => item.source === 'provider' && item.run.id === runId);
  if (!output || output.source !== 'provider') return null;
  const run = output.run;
  const worker = detail.workers.find(candidate => candidate.projectId === detail.project.id && candidate.id === run.workerId)!;
  const task = detail.tasks.find(candidate => candidate.projectId === detail.project.id && candidate.id === run.taskId);
  const incomplete = isIncompleteOutputWarning(run.error);
  return { ...emptyDraft(), title: (task?.title || `${worker.name} output`).slice(0, 160), kind: incomplete ? 'document' : adoptedOutputKind(run.output), summary: incomplete ? `${run.error} This copy requires a complete new response before product review.` : '', content: run.output, workerId: run.workerId, taskId: run.taskId ?? '', runId: run.id };
}

export function assistedOutputDraft(detail: ProjectDetail, recordId: string): ResultDraft | null {
  const output = collectResultOutputs(detail).find(item => item.source === 'chatgpt_assisted_test' && item.run.id === recordId);
  if (!output || output.source !== 'chatgpt_assisted_test') return null;
  const worker = detail.workers.find(candidate => candidate.projectId === detail.project.id && candidate.id === output.run.workerId)!;
  const task = detail.tasks.find(candidate => candidate.projectId === detail.project.id && candidate.id === output.run.taskId);
  return {
    ...emptyDraft(), title: (task?.title || `${worker.name} assisted-test output`).slice(0, 160), kind: adoptedOutputKind(output.run.output), content: output.run.output,
    summary: `Copied from ${assistedTestModelLabel} record ${output.run.id}. Exact model ID is not verified. This result is an owner-saved copy of the assisted-test output.`,
    workerId: output.run.workerId, taskId: output.run.taskId ?? '', runId: '',
  };
}

export function ResultOutputList({ detail, results, busy, onOpenWorker, onOpenTasks, onOpenKnowledge, onAdoptProvider, onAdoptAssisted, onOpenResult }: { detail: ProjectDetail; results: ProjectResult[]; busy: boolean; onOpenWorker: (workerId: string) => void; onOpenTasks: () => void; onOpenKnowledge: () => void; onAdoptProvider: (run: Run) => void; onAdoptAssisted: (recordId: string) => void; onOpenResult: (resultId: string) => void }) {
  const outputs = collectResultOutputs(detail);
  const workers = new Map(detail.workers.filter(worker => worker.projectId === detail.project.id).map(worker => [worker.id, worker]));
  return <div className="run-output-list"><div className="results-section-heading"><div><h2>Completed agent outputs</h2><p>A completed response is not a verified product. Save the artifact, use its preview and review the actual behavior.</p></div><button className="inline-link" onClick={onOpenKnowledge}>Project files <ArrowUpRight size={13} /></button></div>{outputs.length ? outputs.map(output => {
    const run = output.run;
    const worker = workers.get(run.workerId)!;
    const task = detail.tasks.find(candidate => candidate.projectId === detail.project.id && candidate.id === run.taskId);
    const incomplete = output.source === 'provider' && isIncompleteOutputWarning(output.run.error);
    const adopted = output.source === 'provider' && results.some(result => result.projectId === detail.project.id && result.runId === run.id);
    const savedResultId = output.source === 'chatgpt_assisted_test' ? output.run.resultId : null;
    return <article className="run-output-card" key={`${output.source}:${run.id}`} data-run-id={run.id} data-execution-source={output.source}><header><AgentAvatar name={worker.name} color={worker.color} avatar={worker.avatar} size={34} /><div><h3>{task?.title || `${worker.name}’s output`}</h3><span>{worker.name} · {output.source === 'provider' ? output.run.model : assistedTestModelLabel} · {relativeTime(run.finishedAt || run.createdAt)}</span>{output.source === 'chatgpt_assisted_test' && <small title={assistedTestModelNotice}>Exact model ID not verified</small>}</div><span className={`result-status ${incomplete ? 'result-status-changes_requested' : 'result-status-draft'}`}><Check size={12} />{incomplete ? 'Incomplete output' : 'Response ready'}</span></header>{incomplete && output.source === 'provider' && <p className="inline-warning">{output.run.error} Request a complete response before reviewing it as a product.</p>}<pre dir="auto">{run.output.slice(0, 1_200)}{run.output.length > 1_200 ? '\n…' : ''}</pre><footer><button className="button button-ghost" onClick={() => onOpenWorker(worker.id)}><MessageSquare size={13} /> Open conversation</button>{savedResultId && <button className="button button-ghost" onClick={() => onOpenResult(savedResultId)}><ArrowUpRight size={13} /> Open saved result</button>}<button className="button button-primary" disabled={busy || detail.project.archived} onClick={() => output.source === 'provider' ? onAdoptProvider(output.run) : onAdoptAssisted(output.run.id)}><Plus size={13} />{output.source === 'chatgpt_assisted_test' ? 'Save a copy as result' : adopted ? 'Save another version' : 'Save as result'}</button></footer></article>;
  }) : <Empty icon={<FileCode2 size={27} />} title="No completed outputs yet" action={<button className="button button-ghost" onClick={onOpenTasks}>View tasks</button>}>Completed provider responses and assisted-test replies appear here. You can also add a result or project file yourself.</Empty>}</div>;
}

export function ResultsPage({ detail, mutate, busy, onOpenWorker, onOpenTasks, onOpenKnowledge }: ResultsPageProps) {
  const projectId = detail.project.id;
  const projectRef = useRef(projectId); projectRef.current = projectId;
  const epoch = useRef(0);
  const mutationVersion = useRef(0);
  const operation = useRef(false);
  const selectionRequest = useRef(0);
  const reload = useRef<(() => Promise<void>) | null>(null);
  const [data, setData] = useState<ResultsResponse & { projectId: string }>({ projectId, results: [], feedback: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'deliverables' | 'outputs'>('deliverables');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ projectId: string; draft: ResultDraft; original?: ProjectResult } | null>(null);
  const [revisionSource, setRevisionSource] = useState<ProjectResult | null>(null);
  const results = data.projectId === projectId ? data.results : [];
  const feedback = data.projectId === projectId ? data.feedback : [];
  const selected = selectResultForReview(results, selectedId, window.location.origin);
  const selectedRecord = useRef<ProjectResult | null>(null); selectedRecord.current = selected;
  useEffect(() => { if (selected && selectedId === null) setSelectedId(selected.id); }, [selected, selectedId]);
  const workers = detail.workers.filter(worker => worker.projectId === projectId);
  const workersById = new Map(workers.map(worker => [worker.id, worker]));
  const outputs = collectResultOutputs(detail);
  const ready = results.filter(result => !result.supersededByResultId && result.status === 'ready_for_review').length;
  const changes = results.filter(result => !result.supersededByResultId && result.status === 'changes_requested').length;
  const accepted = results.filter(result => !result.supersededByResultId && result.status === 'accepted').length;
  const doneTasks = detail.tasks.filter(task => task.projectId === projectId && task.status === 'done').length;
  const taskCount = detail.tasks.filter(task => task.projectId === projectId).length;

  useEffect(() => {
    const lifetime = ++epoch.current;
    ++selectionRequest.current;
    const controller = new AbortController();
    let active = true;
    let pending: Promise<void> | null = null;
    let forceQueued = false;
    setLoading(true); setError(''); setSelectedId(null); setEditor(null); setRevisionSource(null); setTab('deliverables');
    const current = () => active && epoch.current === lifetime && projectRef.current === projectId;
    async function load(force = false): Promise<void> {
      if (!current() || (!force && document.hidden)) return;
      if (pending) { forceQueued ||= force; return pending; }
      const version = mutationVersion.current;
      const selectionVersion = selectionRequest.current;
      const request = (async () => {
        try {
          const response = await api<ResultsResponse>(`/api/projects/${projectId}/results`, { signal: controller.signal });
          if (!current() || version !== mutationVersion.current || selectionVersion !== selectionRequest.current) return;
          const scoped = response.results.filter(result => result.projectId === projectId);
          const pinned = selectedRecord.current;
          if (pinned?.projectId === projectId && !scoped.some(result => result.id === pinned.id)) {
            const retained = await api<{ result: ProjectResult }>(`/api/projects/${projectId}/results/${encodeURIComponent(pinned.id)}`, { signal: controller.signal });
            if (!current() || version !== mutationVersion.current || selectionVersion !== selectionRequest.current) return;
            if (retained.result.projectId !== projectId || retained.result.id !== pinned.id) throw new Error('The selected result could not be confirmed in this office.');
            scoped.push(retained.result);
          }
          const ids = new Set(scoped.map(result => result.id));
          setData({ projectId, results: scoped, feedback: response.feedback.filter(item => item.projectId === projectId && ids.has(item.resultId)) });
          setError('');
        } catch (caught) {
          if (!current() || controller.signal.aborted || version !== mutationVersion.current || selectionVersion !== selectionRequest.current) return;
          if (caught instanceof RequestError && [401, 403, 404].includes(caught.status)) { setData({ projectId, results: [], feedback: [] }); setEditor(null); setSelectedId(null); }
          setError(caught instanceof Error ? caught.message : 'Results could not be loaded.');
        } finally { if (current()) setLoading(false); }
      })();
      pending = request;
      try { await request; }
      finally {
        pending = null;
        if (forceQueued && current()) { forceQueued = false; void load(true); }
      }
    }
    const forceLoad = () => load(true);
    reload.current = forceLoad;
    void load(true);
    const timer = window.setInterval(() => { void load(); }, 10_000);
    const visible = () => { if (!document.hidden) void load(true); };
    document.addEventListener('visibilitychange', visible);
    return () => {
      active = false; ++epoch.current; controller.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', visible);
      if (reload.current === forceLoad) reload.current = null;
    };
  }, [projectId]);

  async function change(work: (current: () => boolean) => Promise<void>, message: string) {
    if (operation.current || busy || detail.project.archived) return false;
    operation.current = true;
    const lifetime = epoch.current, id = projectId;
    const current = () => epoch.current === lifetime && projectRef.current === id;
    ++mutationVersion.current;
    try {
      return await mutate(async () => { await work(current); }, message);
    } finally { operation.current = false; if (current()) void reload.current?.(); }
  }
  function adopt(run: Run) {
    const draft = providerOutputDraft(detail, run.id);
    if (draft) setEditor({ projectId, draft });
  }
  function adoptAssisted(recordId: string) {
    const draft = assistedOutputDraft(detail, recordId);
    if (draft) setEditor({ projectId, draft });
  }
  async function openSavedResult(resultId: string) {
    const request = ++selectionRequest.current;
    if (results.some(result => result.projectId === projectId && result.id === resultId)) {
      if (selected?.id !== resultId && !confirmLeavePreview()) return;
      setSelectedId(resultId); setTab('deliverables');
    }
    else {
      const lifetime = epoch.current;
      try {
        const response = await api<{ result: ProjectResult }>(`/api/projects/${projectId}/results/${encodeURIComponent(resultId)}`);
        if (epoch.current !== lifetime || projectRef.current !== projectId || selectionRequest.current !== request) return;
        if (response.result.id !== resultId || response.result.projectId !== projectId) throw new Error('The result does not belong to this office.');
        if (selectedRecord.current?.id !== resultId && !confirmLeavePreview()) return;
        setData(previous => ({ ...previous, results: [response.result, ...previous.results.filter(item => item.id !== resultId)] })); setSelectedId(resultId); setTab('deliverables');
      } catch (caught) { if (epoch.current === lifetime && selectionRequest.current === request) setError(caught instanceof Error ? caught.message : 'The saved result could not be opened.'); }
    }
  }
  function chooseResult(resultId: string) {
    if (selected?.id !== resultId && !confirmLeavePreview()) return;
    ++selectionRequest.current;
    setSelectedId(resultId);
  }
  function switchResultTab(next: 'deliverables' | 'outputs') {
    if (tab !== next && !confirmLeavePreview()) return;
    ++selectionRequest.current;
    setTab(next);
  }
  async function saveResult(draft: ResultDraft, original?: ProjectResult) {
    if ((!original || original.id !== selected?.id || original.content !== draft.content || original.kind !== draft.kind) && !confirmLeavePreview()) return false;
    ++selectionRequest.current;
    return change(async current => {
      const payload = { ...draft, title: draft.title.trim(), summary: draft.summary.trim(), url: draft.url.trim() || null, workerId: draft.workerId || null, taskId: draft.taskId || null, runId: draft.runId || null, fileId: draft.fileId || null, supersedesResultId: draft.supersedesResultId || null, ...(original ? { expectedUpdatedAt: original.updatedAt } : {}) };
      const response = await api<{ result: ProjectResult }>(`/api/projects/${projectId}/results${original ? `/${original.id}` : ''}`, json(original ? 'PATCH' : 'POST', payload));
      if (response.result.projectId !== projectId || (original && response.result.id !== original.id)) throw new Error('The saved result does not belong to this office.');
      if (!current()) return;
      setData(previous => ({ ...previous, projectId, results: previous.projectId === projectId ? [response.result, ...previous.results.filter(item => item.id !== response.result.id)] : [response.result], feedback: previous.projectId === projectId ? previous.feedback : [] }));
      setSelectedId(response.result.id); setTab('deliverables'); setEditor(null);
    }, original ? 'Result changes saved' : 'Result saved to this office');
  }
  async function setStatus(result: ProjectResult, status: ResultStatus) {
    await change(async current => {
      const response = await api<{ result: ProjectResult }>(`/api/projects/${projectId}/results/${result.id}`, json('PATCH', { status, expectedUpdatedAt: result.updatedAt }));
      if (response.result.projectId !== projectId || response.result.id !== result.id) throw new Error('The saved result does not belong to this office.');
      if (current()) setData(previous => ({ ...previous, results: previous.results.map(item => item.id === response.result.id ? response.result : item) }));
    }, `Result marked ${statusLabel(status).toLowerCase()}`);
  }
  async function sendFeedback(result: ProjectResult, content: string, expectedUpdatedAt: string, status?: 'changes_requested' | 'accepted') {
    return change(async current => {
      const response = await api<{ feedback: ResultFeedback; result: ProjectResult }>(`/api/projects/${projectId}/results/${result.id}/feedback`, json('POST', { content: content.trim(), expectedUpdatedAt, ...(status ? { status } : {}) }));
      if (response.result.projectId !== projectId || response.result.id !== result.id || response.feedback.projectId !== projectId || response.feedback.resultId !== result.id) throw new Error('The saved feedback does not belong to this result.');
      if (current()) setData(previous => ({ ...previous, results: previous.results.map(item => item.id === response.result.id ? response.result : item), feedback: [response.feedback, ...previous.feedback] }));
    }, status === 'changes_requested' ? 'Feedback saved and changes requested' : status === 'accepted' ? 'Feedback saved and result accepted' : 'Feedback saved to this result');
  }
  async function requestRevision(workerId: string, content: string, requestId: string) {
    const source = revisionSource;
    if (!source) return false;
    return change(async current => {
      const latest = await api<{ result: ProjectResult }>(`/api/projects/${projectId}/results/${source.id}`);
      if (latest.result.projectId !== projectId || latest.result.id !== source.id || latest.result.updatedAt !== source.updatedAt || latest.result.supersededByResultId) throw new Error('This result changed. Close the request and review the current result before asking for a revision.');
      await api(`/api/projects/${projectId}/workers/${workerId}/messages`, json('POST', { content, requestId }));
      if (current()) { setRevisionSource(null); onOpenWorker(workerId); }
    }, 'Revision request sent to the agent. Review its new output before accepting a replacement.');
  }

  return <section className="results-page">
    <header className="results-heading"><div><h1>Results</h1><p>Review what this office has delivered and tell your team what to improve.</p></div><div className="results-heading-actions"><button className="button button-ghost" onClick={() => { void reload.current?.(); }} disabled={loading}><RefreshCw size={14} /> Refresh</button><button className="button button-primary" disabled={busy || detail.project.archived} onClick={() => setEditor({ projectId, draft: emptyDraft() })}><Plus size={15} /> Add result</button></div></header>
    {detail.project.goal && <div className="results-goal"><span>Project goal</span><p dir="auto">{detail.project.goal}</p></div>}
    <div className="results-summary"><button onClick={() => onOpenTasks()}><ListTodo size={17} /><strong>{doneTasks}<span> / {taskCount}</span></strong><span>Agent responses completed</span></button><div><ShieldCheck size={17} /><strong>{ready}</strong><span>Ready for review</span></div><div><MessageSquare size={17} /><strong>{changes}</strong><span>Changes requested</span></div><div><CheckCheck size={17} /><strong>{accepted}</strong><span>Accepted results</span></div></div>
    {detail.project.archived && <div className="inline-warning">This office is archived. Results and feedback remain available to read.</div>}
    {error && <div className="inline-warning results-load-error" role="status"><span>{error}</span><button className="inline-link" onClick={() => { void reload.current?.(); }}>Try again <RefreshCw size={12} /></button></div>}
    <div className="results-tabs" role="group" aria-label="Result views"><button className={tab === 'deliverables' ? 'active' : ''} onClick={() => switchResultTab('deliverables')}>Deliverables <span>{results.length}</span></button><button className={tab === 'outputs' ? 'active' : ''} onClick={() => switchResultTab('outputs')}>Agent outputs <span>{outputs.length}</span></button>{results.length === 200 && <small>Showing the latest 200 results</small>}</div>
    {loading && data.projectId !== projectId || loading && !results.length ? <div className="results-loading"><Spinner label="Loading results" /></div> : tab === 'outputs' ? <ResultOutputList detail={detail} results={results} busy={busy} onOpenWorker={onOpenWorker} onOpenTasks={() => onOpenTasks()} onOpenKnowledge={onOpenKnowledge} onAdoptProvider={adopt} onAdoptAssisted={adoptAssisted} onOpenResult={openSavedResult} /> : !results.length ? <div className="results-empty"><Empty icon={<FolderOpen size={30} />} title="Your results will live here" action={<div className="results-empty-actions"><button className="button button-primary" disabled={busy || detail.project.archived} onClick={() => setEditor({ projectId, draft: emptyDraft() })}><Plus size={14} /> Add a result</button><button className="button button-ghost" onClick={() => switchResultTab('outputs')}>View agent outputs</button></div>}>Keep working websites, source code, documents and reports in one place, with your review and feedback.</Empty></div> : <div className="results-layout"><div className="results-grid" aria-label="Saved results">{results.map(result => {
      const kind = kinds.find(value => value.value === result.kind)!;
      const worker = workersById.get(result.workerId ?? '');
      return <button className={`result-card ${selected?.id === result.id ? 'is-selected' : ''}`} key={result.id} onClick={() => chooseResult(result.id)} aria-pressed={selected?.id === result.id}><div><span className={`result-kind result-kind-${result.kind}`}><kind.icon size={17} /></span><span className={`result-status result-status-${result.supersededByResultId ? 'historical' : result.status}`}>{result.supersededByResultId ? 'Historical version' : statusLabel(result.status)}</span></div><h3>{result.title}</h3><p>{result.summary || (result.kind === 'website' ? result.url : result.kind === 'code' && singleFileHtml(result.content) ? 'Interactive app · open to use and review' : result.content.slice(0, 120)) || `${kind.label} result`}</p><footer><span>{worker?.name || kind.label}</span><time>{relativeTime(result.updatedAt)}</time></footer></button>;
    })}</div>{selected && <article className="result-workspace" key={selected.id}><header className="result-workspace-heading"><div><span className="result-section-label">{kinds.find(kind => kind.value === selected.kind)?.label} result</span><h2>{selected.title}</h2></div><button className="button button-ghost" disabled={busy || detail.project.archived || !!selected.supersededByResultId} onClick={() => setEditor({ projectId, draft: draftFromResult(selected), original: selected })}><Pencil size={13} /> Edit</button></header><div className="result-meta"><label>{selected.supersededByResultId ? 'Historical review status' : 'Review status'}<select value={selected.status} disabled={busy || detail.project.archived || !!selected.supersededByResultId} onChange={event => { void setStatus(selected, event.target.value as ResultStatus); }}>{statuses.map(status => <option value={status.value} key={status.value}>{status.label}</option>)}</select></label>{selected.workerId && workersById.has(selected.workerId) && <button onClick={() => onOpenWorker(selected.workerId!)}><AgentAvatar name={workersById.get(selected.workerId)!.name} avatar={workersById.get(selected.workerId)!.avatar} color={workersById.get(selected.workerId)!.color} size={22} />{workersById.get(selected.workerId)!.name}<ArrowUpRight size={12} /></button>}{selected.taskId && <button onClick={() => onOpenTasks(selected.taskId!)}><ListTodo size={13} /> Source task <ArrowUpRight size={12} /></button>}{selected.fileId && <button onClick={onOpenKnowledge}><FileText size={13} /> Source file <ArrowUpRight size={12} /></button>}<time>Updated {relativeTime(selected.updatedAt)}</time></div>{selected.summary && <p className="result-summary-text" dir="auto">{selected.summary}</p>}{selected.supersededByResultId && <div className="result-next-step"><CheckCheck size={15} /><span>This is a historical version. An explicitly linked replacement was accepted; its original feedback is retained.</span><button className="inline-link" onClick={() => { void openSavedResult(selected.supersededByResultId!); }}>Open accepted replacement <ArrowUpRight size={13} /></button></div>}{selected.supersedesResultId && <button className="inline-link" onClick={() => { void openSavedResult(selected.supersedesResultId!); }}>View previous version</button>}<ResultDeliveryMaterial result={selected} detail={detail} />{!selected.supersededByResultId && selected.status === 'changes_requested' && <div className="result-next-step"><MessageSquare size={15} /><span>Changes are requested. Send the artifact and saved feedback to an agent for a new version.</span><button className="inline-link" disabled={busy || detail.project.archived || detail.project.isTestOffice} onClick={() => setRevisionSource(selected)}>Request a revision <ArrowUpRight size={13} /></button></div>}<ResultFeedbackPanel result={selected} feedback={feedback.filter(item => item.resultId === selected.id)} busy={busy || detail.project.archived} onSubmit={sendFeedback} /></article>}</div>}
    {editor?.projectId === projectId && <ResultEditor key={editor.original?.id ?? 'new-result'} detail={detail} results={results} initial={editor.draft} {...(editor.original ? { original: editor.original } : {})} {...(editor.original && results.find(result => result.id === editor.original!.id) ? { latest: results.find(result => result.id === editor.original!.id)! } : {})} busy={busy || detail.project.archived} onClose={() => setEditor(null)} onSave={saveResult} />}
    {revisionSource?.projectId === projectId && <ResultRevisionDialog key={revisionSource.id} result={revisionSource} feedback={feedback.filter(item => item.resultId === revisionSource.id)} workers={workers} busy={busy || detail.project.archived} onClose={() => setRevisionSource(null)} onSubmit={requestRevision} />}
  </section>;
}

export function ResultDeliveryMaterial({ result, detail, applicationOrigin }: { result: ProjectResult; detail: ProjectDetail; applicationOrigin?: string }) {
  const script = !!detectScriptResult(result, detail);
  return <><ScriptDeliveryPanel result={result} detail={detail} /><ResultMaterial result={result} actionsOnly={script} {...(applicationOrigin ? { applicationOrigin } : {})} /></>;
}

export function ResultMaterial({ result, applicationOrigin = typeof window === 'undefined' ? 'https://localhost.invalid' : window.location.origin, actionsOnly = false }: { result: ProjectResult; applicationOrigin?: string; actionsOnly?: boolean }) {
  const [notice, setNotice] = useState('');
  const html = result.kind === 'code' ? singleFileHtml(result.content) : null;
  const svg = result.kind === 'code' ? staticSvgDataUrl(result.content) : null;
  const lastHtml = useRef<{ id: string; key: string } | null>(null);
  const [dismissedHtml, setDismissedHtml] = useState<string | null>(null);
  useEffect(() => { if (html) setDismissedHtml(null); }, [result.id, html]);
  if (html) lastHtml.current = { id: result.id, key: `${result.id}\u0000${html}` };
  const retainedHtml = !html && lastHtml.current?.id === result.id && dismissedHtml !== lastHtml.current.key;
  const bridgePreview = !!html || retainedHtml;
  const preview = html || svg;
  const viewKey = [result.id, result.kind, preview ?? ''].join('\u0000');
  const [view, setView] = useState<{ key: string; mode: 'preview' | 'code' } | null>(null);
  const showPreview = !!preview && (view?.key === viewKey ? view.mode === 'preview' : true);
  const external = result.kind === 'website' ? resultWebsiteUrl(result.url, applicationOrigin) : resultLinkUrl(result.url);
  async function copy() {
    try { await navigator.clipboard.writeText(result.content); setNotice('Content copied'); }
    catch { setNotice('Copy is unavailable. You can select the content or download it.'); }
  }
  if (actionsOnly && !retainedHtml) return <div className="result-material"><div className="result-toolbar"><strong>Script file</strong><div><button className="button button-ghost" onClick={() => { void copy(); }}><Clipboard size={13} /> Copy</button><button className="button button-ghost" onClick={() => downloadResult(result)}><Download size={13} /> Download</button></div></div>{notice && <span className="result-copy-notice" role="status">{notice}</span>}</div>;
  return <div className={`result-material${showPreview ? ' is-interactive-preview' : ''}`}>
    <div className="result-toolbar"><strong>{result.kind === 'website' ? 'Website preview' : showPreview ? html ? 'Interactive preview' : 'Image preview' : 'Deliverable content'}</strong><div>{external && <a className="button button-primary" href={external} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} />{result.kind === 'website' ? 'Open full website' : 'Open link'}</a>}{preview && <div className="result-view-switch" role="group" aria-label="Deliverable view"><button className={`button button-ghost${showPreview ? ' is-active' : ''}`} aria-pressed={showPreview} onClick={() => setView({ key: viewKey, mode: 'preview' })}><Globe2 size={13} /> Preview</button><button className={`button button-ghost${!showPreview ? ' is-active' : ''}`} aria-pressed={!showPreview} onClick={() => setView({ key: viewKey, mode: 'code' })}><Code2 size={13} /> Code</button></div>}{result.content && <><button className="button button-ghost" onClick={() => { void copy(); }}><Clipboard size={13} /> Copy</button><button className="button button-ghost" onClick={() => downloadResult(result)}><Download size={13} /> Download</button></>}</div></div>
    {bridgePreview && <div hidden={!!html && !showPreview}><ResultPreview result={result} sourceAvailable={!!html} onDiscardUnavailable={() => setDismissedHtml(lastHtml.current?.key ?? null)} /></div>}
    {result.kind === 'website' ? external ? <><div className="result-preview"><iframe key={external} src={external} title={`${result.title} website preview`} sandbox="allow-scripts allow-forms allow-popups allow-same-origin" referrerPolicy="no-referrer" loading="lazy" /></div><p className="result-preview-note">If this website blocks embedded previews or needs you to sign in, use Open full website.</p><a className="result-link" href={external} target="_blank" rel="noopener noreferrer">{external}<ArrowUpRight size={12} /></a></> : <div className="inline-warning">This result needs an external HTTPS website link. Edit the result to add one.</div> : html ? !showPreview && <pre className="result-content result-content-code" dir="auto">{result.content}</pre> : showPreview && svg ? <StaticSvgPreview content={result.content} title={result.title} /> : result.content ? result.kind === 'report' || result.kind === 'document' ? <ReadableResult content={result.content} className={`result-content result-content-${result.kind}`} /> : <pre className={`result-content result-content-${result.kind}`} dir="auto">{result.content}</pre> : <div className="result-no-content"><FileText size={23} /><p>{external ? 'Open the linked deliverable to review its contents.' : 'No content has been saved for this result yet.'}</p></div>}
    {result.kind === 'website' && result.content && <details className="result-source-details"><summary>Saved notes &amp; source</summary><pre className="result-content" dir="auto">{result.content}</pre></details>}
    {notice && <span className="result-copy-notice" role="status">{notice}</span>}
  </div>;
}

function ResultFeedbackPanel({ result, feedback, busy, onSubmit }: { result: ProjectResult; feedback: ResultFeedback[]; busy: boolean; onSubmit: (result: ProjectResult, content: string, expectedUpdatedAt: string, status?: 'changes_requested' | 'accepted') => Promise<boolean> }) {
  const [draft, setDraft] = useState('');
  const [decision, setDecision] = useState<'comment' | 'changes_requested' | 'accepted'>('comment');
  const [basis, setBasis] = useState(result.updatedAt);
  const [error, setError] = useState('');
  const stale = !!draft.trim() && basis !== result.updatedAt;
  const bytes = byteLength(draft);
  useEffect(() => { if (!draft.trim()) setBasis(result.updatedAt); }, [draft, result.updatedAt]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft.trim() || busy || stale || bytes > 8_000) return;
    const saved = await onSubmit(result, draft, basis, result.supersededByResultId || decision === 'comment' ? undefined : decision);
    if (saved) { setDraft(''); setDecision('comment'); setError(''); }
    else setError('Feedback was not saved. Your draft is still here; review the current result before trying again.');
  }
  return <section className="result-feedback"><div className="results-section-heading"><div><h3>Your feedback</h3><p>Saved with this result and available to the office Manager. Feedback does not change the website automatically. Use Request a revision to send it to an agent.</p></div><span>{feedback.length}</span></div><form onSubmit={event => { void submit(event); }}><textarea rows={4} aria-label={`Feedback on ${result.title}`} placeholder="What works well? What should change? Describe the outcome you want…" maxLength={8000} value={draft} disabled={busy} dir="auto" onChange={event => { if (!draft.trim()) setBasis(result.updatedAt); setDraft(event.target.value); }} />{stale && <div className="inline-warning">This result changed while you were writing. Review the current version, then <button type="button" className="inline-link" onClick={() => setBasis(result.updatedAt)}>use this version for your feedback</button>.</div>}{error && <div className="inline-warning" role="status">{error}</div>}<div className="result-feedback-actions"><span className={bytes > 8000 ? 'is-error' : ''}>{bytes.toLocaleString()} / 8,000 bytes</span><select aria-label="Feedback decision" value={result.supersededByResultId ? 'comment' : decision} disabled={busy || !!result.supersededByResultId} onChange={event => setDecision(event.target.value as typeof decision)}><option value="comment">Add feedback</option><option value="changes_requested">Request changes</option><option value="accepted">Accept with feedback</option></select><button className="button button-primary" disabled={busy || !draft.trim() || stale || bytes > 8000}><Send size={13} />{!result.supersededByResultId && decision === 'changes_requested' ? 'Save & request changes' : !result.supersededByResultId && decision === 'accepted' ? 'Save & accept' : 'Save feedback'}</button></div></form><div className="result-feedback-list">{feedback.length ? [...feedback].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).map(item => <article className="result-feedback-item" key={item.id}><header><strong>You</strong><time>{relativeTime(item.createdAt)}</time></header><p dir="auto">{item.content}</p></article>) : <p className="result-feedback-empty">No feedback yet.</p>}</div></section>;
}

function ResultEditor({ detail, results, initial, original, latest, busy, onClose, onSave }: { detail: ProjectDetail; results: ProjectResult[]; initial: ResultDraft; original?: ProjectResult; latest?: ProjectResult; busy: boolean; onClose: () => void; onSave: (draft: ResultDraft, original?: ProjectResult) => Promise<boolean> }) {
  const [draft, setDraft] = useState(initial);
  const [basis, setBasis] = useState(original);
  const [error, setError] = useState('');
  const [fileLoading, setFileLoading] = useState(false);
  const [previewResetAccepted, setPreviewResetAccepted] = useState(false);
  const fileRequest = useRef<AbortController | null>(null);
  const chosenFile = useRef(draft.fileId); chosenFile.current = draft.fileId;
  const lifetime = useRef(true);
  useEffect(() => { lifetime.current = true; return () => { lifetime.current = false; fileRequest.current?.abort(); }; }, []);
  const stale = !!basis && !!latest && basis.updatedAt !== latest.updatedAt;
  const resetsPreview = !!basis && (basis.kind === 'code' || draft.kind === 'code') && (basis.content !== draft.content || basis.kind !== draft.kind);
  const contentBytes = byteLength(draft.content), summaryBytes = byteLength(draft.summary);
  const validLink = !draft.url.trim() || !!(draft.kind === 'website' ? resultWebsiteUrl(draft.url, window.location.origin) : resultLinkUrl(draft.url));
  const canSave = !!draft.title.trim() && contentBytes <= 80_000 && summaryBytes <= 8_000 && validLink && (draft.kind !== 'website' || !!draft.url.trim()) && !stale && !fileLoading && (!resetsPreview || previewResetAccepted);
  const workers = detail.workers.filter(worker => worker.projectId === detail.project.id);
  const tasks = detail.tasks.filter(task => task.projectId === detail.project.id && (!draft.workerId || !task.workerId || task.workerId === draft.workerId));
  const files = detail.files.filter(file => file.projectId === detail.project.id);
  const predecessors = results.filter(result => result.projectId === detail.project.id && result.id !== basis?.id && (!result.replacementResultId || result.replacementResultId === basis?.id || result.id === draft.supersedesResultId));
  const update = <K extends keyof ResultDraft>(key: K, value: ResultDraft[K]) => setDraft(current => ({ ...current, [key]: value }));
  async function loadFile() {
    const id = draft.fileId;
    if (!id) return;
    fileRequest.current?.abort();
    const controller = new AbortController(); fileRequest.current = controller;
    setFileLoading(true); setError('');
    try {
      const response = await api<{ file: ProjectFile; content: string }>(`/api/projects/${detail.project.id}/files/${id}`, { signal: controller.signal });
      if (!lifetime.current || controller.signal.aborted || chosenFile.current !== id) return;
      if (response.file.projectId !== detail.project.id || response.file.id !== id) throw new Error('This source file does not belong to the selected office.');
      update('content', response.content);
    } catch (caught) { if (lifetime.current && !controller.signal.aborted) setError(caught instanceof Error ? caught.message : 'The source file could not be loaded.'); }
    finally { if (lifetime.current && fileRequest.current === controller) setFileLoading(false); }
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (!canSave || busy) return;
    if (!await onSave(draft, basis)) setError('This result was not saved. Your draft is preserved; check the current result and try again.');
  }
  return <Modal title={basis ? 'Edit result' : 'Add result'} subtitle="Save an actual deliverable, its source and your review status." onClose={onClose} wide><form className="result-form" onSubmit={event => { void submit(event); }}>
    <div className="result-form-body"><Field label="Title"><input required maxLength={160} value={draft.title} onChange={event => update('title', event.target.value)} placeholder="e.g. Inventory website · first review" /></Field><div className="result-form-grid"><Field label="Kind"><select value={draft.kind} onChange={event => update('kind', event.target.value as ResultKind)}>{kinds.map(kind => <option value={kind.value} key={kind.value}>{kind.label}</option>)}</select></Field><Field label="Review status"><select value={draft.status} onChange={event => update('status', event.target.value as ResultStatus)}>{statuses.map(status => <option value={status.value} key={status.value}>{status.label}</option>)}</select></Field></div><Field label={draft.kind === 'website' ? 'Website URL' : 'Deliverable URL (optional)'} hint="Use an external HTTPS link. The office dashboard itself cannot be embedded as a result."><input type="url" required={draft.kind === 'website'} maxLength={2048} value={draft.url} placeholder="https://your-project.example.com" onChange={event => update('url', event.target.value)} /></Field>{!validLink && <div className="inline-warning">Choose an external HTTPS URL without a username or password.</div>}<Field label="Replaces result" hint="Choose explicitly. The prior version becomes historical only after this replacement is accepted."><select aria-label="Replaces result" value={draft.supersedesResultId} onChange={event => update('supersedesResultId', event.target.value)}><option value="">No previous result</option>{draft.supersedesResultId && !predecessors.some(item => item.id === draft.supersedesResultId) && <option value={draft.supersedesResultId}>Saved previous result</option>}{predecessors.map(item => <option key={item.id} value={item.id}>{item.title} · {statusLabel(item.status)}</option>)}</select></Field><Field label="Summary (optional)"><textarea rows={3} maxLength={8000} value={draft.summary} dir="auto" placeholder="What is ready, what is included, and what should be reviewed?" onChange={event => update('summary', event.target.value)} /><small className={summaryBytes > 8000 ? 'is-error' : ''}>{summaryBytes.toLocaleString()} / 8,000 bytes</small></Field><div className="result-form-grid"><Field label="Agent (optional)"><select value={draft.workerId} disabled={!!draft.runId} onChange={event => { const id = event.target.value; setDraft(current => ({ ...current, workerId: id, taskId: current.taskId && detail.tasks.find(task => task.id === current.taskId)?.workerId && detail.tasks.find(task => task.id === current.taskId)?.workerId !== id ? '' : current.taskId })); }}><option value="">Unassigned</option>{workers.map(worker => <option value={worker.id} key={worker.id}>{worker.name}</option>)}</select></Field><Field label="Task (optional)"><select value={draft.taskId} disabled={!!draft.runId} onChange={event => { const task = detail.tasks.find(candidate => candidate.projectId === detail.project.id && candidate.id === event.target.value); setDraft(current => ({ ...current, taskId: task?.id ?? '', workerId: task?.workerId || current.workerId })); }}><option value="">No task</option>{tasks.map(task => <option value={task.id} key={task.id}>{task.title}</option>)}</select></Field></div>{draft.runId && <p className="result-source-note"><CheckCheck size={13} /> This result keeps a link to the selected agent output.</p>}<div className="result-form-grid result-source-file"><Field label="Source file (optional)"><select value={draft.fileId} onChange={event => { fileRequest.current?.abort(); setFileLoading(false); chosenFile.current = event.target.value; update('fileId', event.target.value); }}><option value="">No source file</option>{files.map(file => <option value={file.id} key={file.id}>{file.name}</option>)}</select></Field><button type="button" className="button button-ghost" disabled={busy || !draft.fileId || fileLoading} onClick={() => { void loadFile(); }}>{fileLoading ? <LoaderCircle size={14} className="spin" /> : <FileText size={14} />}{draft.content ? 'Replace content with file' : 'Load file content'}</button></div><Field label="Content / source" hint="HTML results open as an interactive preview. Other source is shown as text. Changing the artifact requires a fresh review."><textarea rows={10} value={draft.content} maxLength={80000} dir="auto" onChange={event => update('content', event.target.value)} placeholder="Save source code, a document, a report, or review notes…" /><small className={contentBytes > 80000 ? 'is-error' : ''}>{contentBytes.toLocaleString()} / 80,000 bytes{contentBytes > 80000 ? ' · Shorten this copy before saving; the original source is preserved.' : ''}</small></Field>{resetsPreview && <div className="inline-warning"><p>Changing HTML inside this saved result starts new preview storage. Export its preview data first. Saving a separate result with Replaces result keeps the previous app and its data available.</p><label><input type="checkbox" checked={previewResetAccepted} onChange={event => setPreviewResetAccepted(event.target.checked)} /> I understand this edit resets the preview storage for the changed source.</label></div>}{stale && <div className="inline-warning">This result changed while you were editing. Your draft is preserved. <button type="button" className="inline-link" onClick={() => { if (latest) { fileRequest.current?.abort(); setFileLoading(false); setDraft(draftFromResult(latest)); setBasis(latest); setError(''); } }}>Load latest result and replace this draft</button></div>}{error && <div className="inline-warning" role="status">{error}</div>}</div><div className="modal-actions"><button type="button" className="button button-ghost" onClick={onClose}>Cancel</button><button className="button button-primary" disabled={busy || !canSave}>{basis ? 'Save changes' : 'Save result'}</button></div>
  </form></Modal>;
}
