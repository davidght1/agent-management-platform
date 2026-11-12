import { useEffect, useRef, useState } from 'react';
import type { ProjectResult } from '@amp/office-contracts';
import { api, json, RequestError } from '../api';
import { registerUnsavedPreview } from '../preview-unsaved';

interface PreviewState { resultId: string; revision: number; sourceHash: string; data: Record<string, string>; }
interface PendingState { sequence: number; documentId: string; data: Record<string, string>; }
interface PreviewSession {
  scope: string; nonce: string; documentId: string | null; sourceHash: string; revision: number; frameUrl: string; ready: boolean;
  saving: boolean; blocked: boolean; interacted: boolean; lastSequence: number;
  pending: PendingState | null; attempted: PendingState | null; savedData: Record<string, string>; latestData: Record<string, string>;
  recovery: Array<{ documentId: string | null; data: Record<string, string> }>;
}
const channel = 'office-result-preview-v1';
const dataBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
export function previewData(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return null;
  const entries = Object.entries(value);
  if (entries.length > 256 || entries.some(([key, item]) => typeof item !== 'string' || new TextEncoder().encode(key).length > 512 || new TextEncoder().encode(item).length > 131072) || dataBytes(value) > 262144) return null;
  return Object.fromEntries(entries) as Record<string, string>;
}
const sameData = (left: Record<string, string>, right: Record<string, string>) => Object.keys(left).length === Object.keys(right).length && Object.entries(left).every(([key, value]) => Object.hasOwn(right, key) && right[key] === value);
export function validPreviewState(value: unknown, resultId: string): value is PreviewState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<PreviewState>;
  return state.resultId === resultId && Number.isSafeInteger(state.revision) && Number(state.revision) >= 0 && typeof state.sourceHash === 'string' && /^[a-f0-9]{64}$/.test(state.sourceHash) && previewData(state.data) !== null;
}

/** The opaque child only edits its own data; all authenticated writes stay here. */
export function ResultPreview({ result, sourceAvailable = true, onDiscardUnavailable }: { result: ProjectResult; sourceAvailable?: boolean; onDiscardUnavailable?: () => void }) {
  const identity = `${result.projectId}/${result.id}`;
  const frame = useRef<HTMLIFrameElement>(null);
  const current = useRef<PreviewSession | null>(null);
  const mounted = useRef(true);
  const exitRevision = useRef(0);
  const observedSource = useRef({ identity, kind: result.kind, content: result.content, sourceAvailable });
  const checkedSourceHash = useRef<string | null>(null);
  if (observedSource.current.identity !== identity || observedSource.current.kind !== result.kind || observedSource.current.content !== result.content || observedSource.current.sourceAvailable !== sourceAvailable) {
    ++exitRevision.current;
    observedSource.current = { identity, kind: result.kind, content: result.content, sourceAvailable };
  }
  useEffect(() => registerUnsavedPreview(() => {
    const candidate = current.current;
    return !!candidate && (!!candidate.recovery.length || candidate.saving || !!candidate.pending || !!candidate.attempted || candidate.blocked && candidate.interacted);
  }, () => exitRevision.current), []);
  const identityRef = useRef(identity); identityRef.current = identity;
  const resultRef = useRef(result); resultRef.current = result;
  const requestEpoch = useRef(0);
  const handledReload = useRef(0);
  const [session, setSession] = useState<PreviewSession | null>(null);
  const [status, setStatus] = useState<'loading' | 'saved' | 'saving' | 'error'>('loading');
  const [message, setMessage] = useState('Opening saved preview data…');
  const [diagnostics, setDiagnostics] = useState<string[]>([]);
  const [reloadRequest, setReloadRequest] = useState(0);
  const statePath = `/api/projects/${encodeURIComponent(result.projectId)}/results/${encodeURIComponent(result.id)}/preview-state`;

  function touchExit(candidate?: PreviewSession) { if (!candidate || current.current === candidate) ++exitRevision.current; }
  function visible(candidate: PreviewSession) { return mounted.current && current.current === candidate && identityRef.current === identity; }
  function post(candidate: PreviewSession, type: string, detail: Record<string, unknown> = {}) {
    if (current.current !== candidate) return;
    frame.current?.contentWindow?.postMessage({ channel, type, nonce: candidate.nonce, documentId: candidate.documentId, sourceHash: candidate.sourceHash, ...detail }, '*');
  }
  function fail(candidate: PreviewSession, detail: string) {
    if (!candidate.blocked) touchExit(candidate);
    candidate.blocked = true;
    if (visible(candidate)) { setStatus('error'); setMessage(detail); }
    post(candidate, 'state-error', { message: detail });
  }
  async function flush(candidate: PreviewSession) {
    if (candidate.saving || candidate.blocked || !candidate.ready || !candidate.pending) return;
    const pending = candidate.pending; candidate.pending = null; candidate.attempted = pending; candidate.saving = true;
    touchExit(candidate);
    const expectedRevision = candidate.revision;
    if (visible(candidate)) { setStatus('saving'); setMessage('Saving preview data…'); }
    try {
      const response = await api<{ state: PreviewState }>(statePath, json('PUT', { expectedRevision, sourceHash: candidate.sourceHash, data: pending.data }));
      if (!validPreviewState(response.state, result.id) || response.state.sourceHash !== candidate.sourceHash || response.state.revision !== expectedRevision + 1 || !sameData(response.state.data, pending.data)) throw new Error('The preview save acknowledgement did not match these changes.');
      candidate.revision = response.state.revision; candidate.savedData = response.state.data; candidate.attempted = null;
      touchExit(candidate);
      post(candidate, 'state-ack', { sequence: pending.sequence, documentId: pending.documentId, revision: candidate.revision });
      if (visible(candidate) && !candidate.pending && !candidate.blocked) { setStatus('saved'); setMessage('Preview data saved on this workspace.'); }
    } catch (error) {
      const conflict = error instanceof RequestError && error.status === 409;
      fail(candidate, conflict ? 'This preview or its saved data changed in another view. Your current preview is preserved. Export its data before loading the saved version.' : 'Preview changes have not been confirmed as saved. Your current preview is preserved. Export its data before reloading.');
    } finally { candidate.saving = false; touchExit(candidate); if (candidate.pending && !candidate.blocked) void flush(candidate); }
  }

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; ++requestEpoch.current; };
  }, []);
  useEffect(() => {
    const lifetime = ++requestEpoch.current, controller = new AbortController();
    const opened = result;
    if (current.current && current.current.scope !== identity) { touchExit(); current.current.blocked = true; current.current.pending = null; current.current = null; setSession(null); setDiagnostics([]); }
    async function load() {
      if (!sourceAvailable) {
        const previous = current.current;
        if (previous) fail(previous, 'This result is no longer an HTML app. Its previous preview is preserved. Export any data you need before dismissing it.');
        else { setStatus('error'); setMessage('This result is no longer an HTML app. Dismiss the previous preview to review its current content.'); }
        return;
      }
      if (!current.current) { setStatus('loading'); setMessage('Opening saved preview data…'); }
      try {
        const response = await api<{ state: PreviewState }>(`${statePath}?version=${encodeURIComponent(opened.updatedAt)}`, { signal: controller.signal });
        if (!mounted.current || controller.signal.aborted || lifetime !== requestEpoch.current || identityRef.current !== identity) return;
        if (!validPreviewState(response.state, opened.id)) throw new Error('The saved preview data did not belong to this result.');
        if (checkedSourceHash.current !== response.state.sourceHash) { checkedSourceHash.current = response.state.sourceHash; touchExit(); }
        const previous = current.current;
        const forced = reloadRequest !== handledReload.current;
        if (previous && previous.sourceHash === response.state.sourceHash && !forced) return;
        if (previous && previous.sourceHash !== response.state.sourceHash && (previous.interacted || previous.saving || previous.pending || previous.attempted) && !forced) {
          fail(previous, 'This result’s code changed. Your current preview is preserved. Export any data you need, then load the current preview to replace it.'); return;
        }
        const nonce = crypto.randomUUID();
        const next: PreviewSession = {
          scope: identity, nonce, documentId: null, sourceHash: response.state.sourceHash, revision: response.state.revision, ready: false,
          frameUrl: `/api/projects/${encodeURIComponent(opened.projectId)}/results/${encodeURIComponent(opened.id)}/preview?sourceHash=${encodeURIComponent(response.state.sourceHash)}&previewNonce=${encodeURIComponent(nonce)}`,
          saving: false, blocked: false, interacted: false, lastSequence: 0, pending: null, attempted: null, savedData: response.state.data, latestData: response.state.data, recovery: [],
        };
        handledReload.current = reloadRequest; current.current = next; touchExit(next); setSession(next); setDiagnostics([]); setStatus('loading'); setMessage('Opening interactive preview…');
      } catch (error) {
        if (controller.signal.aborted || lifetime !== requestEpoch.current || !mounted.current) return;
        const previous = current.current;
        if (previous) fail(previous, 'The preview could not confirm its current saved version. Your current preview is preserved. Refresh Results or reload after exporting its data.');
        else { setStatus('error'); setMessage(error instanceof Error ? error.message : 'The saved preview could not be opened.'); }
      }
    }
    void load();
    return () => controller.abort();
    // Metadata updates recheck the source hash without reloading an unchanged frame.
  }, [identity, result.updatedAt, reloadRequest, sourceAvailable]);

  useEffect(() => {
    function receive(event: MessageEvent) {
      const candidate = current.current, value = event.data;
      if (!candidate || candidate.scope !== identityRef.current || event.source !== frame.current?.contentWindow || event.origin !== 'null' || !value || typeof value !== 'object' || value.channel !== channel || value.nonce !== candidate.nonce || value.sourceHash !== candidate.sourceHash || value.resultId !== resultRef.current.id) return;
      if (value.type === 'ready') {
        if (typeof value.documentId !== 'string' || !/^[a-zA-Z0-9_-]{16,128}$/.test(value.documentId) || candidate.documentId === value.documentId) return;
        const initialData = previewData(value.data);
        if (!initialData) return;
        touchExit(candidate);
        const outstanding = candidate.documentId !== null && (candidate.saving || !!candidate.pending || !!candidate.attempted);
        const mismatch = value.revision !== candidate.revision || !sameData(initialData, candidate.savedData);
        if ((outstanding || mismatch) && candidate.documentId && candidate.interacted) {
          if (candidate.recovery.length >= 8) { fail(candidate, 'Too many unconfirmed preview reloads. Export recovery data, then load the saved preview.'); setSession(null); return; }
          candidate.recovery.push({ documentId: candidate.documentId, data: candidate.latestData });
        }
        candidate.documentId = value.documentId; candidate.lastSequence = 0; candidate.latestData = initialData;
        if (outstanding) { fail(candidate, 'This preview reloaded before its changes were confirmed as saved. Review or export its current data, then load the saved preview.'); return; }
        if (mismatch) { fail(candidate, 'Saved preview data changed while it opened. Load the saved preview before making changes.'); return; }
        candidate.ready = true;
        if (!candidate.blocked) { setStatus('saved'); setMessage('Saved preview data loaded. Product behavior still needs review.'); void flush(candidate); }
      } else if (value.type === 'state') {
        const data = previewData(value.data);
        if (value.documentId !== candidate.documentId || !data || !Number.isSafeInteger(value.sequence) || value.sequence <= candidate.lastSequence) return;
        touchExit(candidate);
        candidate.interacted = true; candidate.lastSequence = value.sequence;
        candidate.latestData = data; candidate.pending = { sequence: value.sequence, documentId: value.documentId, data };
        // A conflicted preview remains editable locally. Retain its newest data
        // for export without acknowledging or writing over the server version.
        if (candidate.blocked) return;
        setStatus('saving'); setMessage('Saving preview data…'); void flush(candidate);
      } else if (value.documentId !== candidate.documentId) return;
      else if (value.type === 'interaction') { candidate.interacted = true; touchExit(candidate); }
      else if (value.type === 'diagnostic' && typeof value.message === 'string') {
        const text = value.message.slice(0, 1000);
        setDiagnostics(previous => previous.includes(text) ? previous : [...previous.slice(-19), text]);
      }
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [identity]);

  useEffect(() => {
    if (!session) return;
    const timer = window.setTimeout(() => { if (visible(session) && !session.ready) fail(session, 'The generated preview did not start. Reload it or inspect its source and runtime errors.'); }, 15000);
    return () => window.clearTimeout(timer);
  }, [session]);

  function exportData(recovery = false) {
    const candidate = current.current;
    if (!candidate) return;
    const data = recovery ? { previousUnconfirmedStates: candidate.recovery, currentData: candidate.latestData } : candidate.latestData;
    const href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = href; link.download = `${result.title.replace(/[\\/:*?"<>|\p{C}]/gu, '-').slice(0, 100) || 'result'}-preview-${recovery ? 'recovery-' : ''}data.json`; link.click();
    window.setTimeout(() => URL.revokeObjectURL(href), 1000);
  }
  return <>
    <div className="result-preview-state" data-preview-save-state={status} role="status" aria-live="polite"><p>{message}</p><div>{current.current?.scope === identity && <button type="button" className="button button-ghost" onClick={() => exportData()}>Export preview data</button>}{!!current.current?.recovery.length && <button type="button" className="button button-ghost" onClick={() => exportData(true)}>Export previous unsaved preview data</button>}<button type="button" className="button button-ghost" onClick={() => { const previous = current.current; touchExit(); if (previous) { previous.blocked = true; previous.pending = null; } current.current = null; setSession(null); if (!sourceAvailable) onDiscardUnavailable?.(); else setReloadRequest(value => value + 1); }}>{sourceAvailable ? 'Load saved preview and discard unsaved input' : 'Dismiss previous preview and discard unsaved input'}</button></div></div>
    {!!diagnostics.length && <div className="inline-warning" role="alert"><strong>The generated product reported runtime problems.</strong><ul>{diagnostics.map((item, index) => <li key={index}>{item}</li>)}</ul></div>}
    {session?.scope === identity && <div className="result-preview result-html-preview"><iframe ref={frame} key={session.nonce} src={session.frameUrl} title={`${result.title} interactive preview`} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" /></div>}
    <p className="result-preview-note">Preview data belongs only to this result. Saving data is not a product test or approval. Network requests are restricted and machine tools are unavailable.</p>
  </>;
}
