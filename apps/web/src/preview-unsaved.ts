interface PreviewGuard { id: number; check: () => boolean; version: () => number; }
interface PreviewExitDetail { action?: string; expectedToken?: string; dirty?: boolean; token?: string; armed?: boolean; }
const guards = new Map<symbol, PreviewGuard>();
let nextGuard = 0;
let lastSnapshot = '';
let snapshotToken = '';

/** Trusted Office UI only; the opaque product never receives this registry. */
export function registerUnsavedPreview(check: () => boolean, version: () => number = () => 0) {
  const key = Symbol('preview'); guards.set(key, { id: ++nextGuard, check, version });
  return () => { guards.delete(key); };
}
export function hasUnsavedPreview() {
  return [...guards.values()].some(guard => { try { return guard.check(); } catch { return true; } });
}

/** Counters identify a state, never its product data, paths, credentials or source. */
function exitSnapshot() {
  try {
    const samples = [...guards.values()].map(guard => {
      const revision = guard.version();
      if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('Invalid preview revision.');
      return [guard.id, guard.check(), revision] as const;
    });
    const next = JSON.stringify(samples);
    if (next !== lastSnapshot || !snapshotToken) { lastSnapshot = next; snapshotToken = crypto.randomUUID(); }
    return { dirty: samples.some(sample => sample[1]), token: snapshotToken };
  } catch { return { dirty: true, token: '' }; }
}
export function confirmLeavePreview() {
  return !hasUnsavedPreview() || typeof window !== 'undefined' && window.confirm('This preview has data that is not confirmed saved, or a recovery copy. Select Cancel to stay and export it. Select OK to leave and discard that unsaved copy.');
}
export function bindPreviewUnloadGuard(target: Window) {
  let approvedToken: string | null = null;
  const handler = (event: BeforeUnloadEvent) => {
    const snapshot = exitSnapshot();
    const permitted = event.isTrusted && !!approvedToken && approvedToken === snapshot.token;
    if (event.isTrusted) approvedToken = null; // Synthetic probes never consume the approval.
    if (snapshot.dirty && !permitted) { event.preventDefault(); event.returnValue = ''; }
  };
  const check: EventListener = event => {
    const detail = (event as CustomEvent<PreviewExitDetail>).detail;
    if (!detail || typeof detail !== 'object') return;
    const snapshot = exitSnapshot();
    approvedToken = detail.action === 'arm-close' && snapshot.dirty && !!snapshot.token && detail.expectedToken === snapshot.token ? snapshot.token : null;
    Object.assign(detail, snapshot, { armed: !!approvedToken && approvedToken === snapshot.token });
    if (snapshot.dirty) event.preventDefault();
  };
  target.addEventListener('beforeunload', handler);
  target.addEventListener('office-preview-exit-check', check);
  return () => { target.removeEventListener('beforeunload', handler); target.removeEventListener('office-preview-exit-check', check); approvedToken = null; };
}
