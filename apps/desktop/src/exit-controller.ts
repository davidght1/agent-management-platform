import type { BrowserWindow } from 'electron';

export interface ExitControllerOptions {
  activeRunCount: () => number;
  confirmExit: () => Promise<boolean>;
  /** Close only after renderer unload guards accept; never stop a visible workspace. */
  closeWindow?: () => Promise<boolean>;
  shutdown: () => Promise<void>;
  quit: () => void;
}

/** Native close/quit events share one asynchronous decision and one shutdown. */
export function createExitController(options: ExitControllerOptions) {
  let confirmedExit = false, finished = false;
  let pending: Promise<boolean> | null = null;
  function request(): Promise<boolean> {
    if (finished) return Promise.resolve(true);
    if (pending) return pending;
    pending = Promise.resolve().then(async () => {
      // Do not auto-approve a second close event just because the model happened
      // to finish while the owner's first dialog was still awaiting a decision.
      if (!confirmedExit && options.activeRunCount() > 0 && !await options.confirmExit()) return false;
      if (options.closeWindow && !await options.closeWindow()) return false;
      confirmedExit = true;
      await options.shutdown();
      options.quit();
      finished = true;
      return true;
    }).catch(() => {
      // A failed dialog/unload/shutdown is not an owner decision to abandon work.
      confirmedExit = false;
      return false;
    }).finally(() => { pending = null; });
    return pending;
  }
  return { request, isConfirmed: () => confirmedExit, isFinished: () => finished };
}

export interface PreviewExitSnapshot {
  documentId: string;
  dirty: boolean;
  token: string;
  armed: boolean;
}
export interface GuardedWindowCloseOptions {
  inspect: (approved?: PreviewExitSnapshot) => Promise<PreviewExitSnapshot | null>;
  confirmDiscard: () => Promise<boolean>;
  /** Resolves true only on the actual native closed event; unload vetoes resolve false. */
  close: () => Promise<boolean>;
}

/** The UI's one-use permit is checked again inside the actual beforeunload event. */
export async function closeGuardedWindow(options: GuardedWindowCloseOptions): Promise<boolean> {
  const initial = await options.inspect();
  if (!initial || !initial.documentId || !initial.token) return false;
  if (initial.dirty && !await options.confirmDiscard()) return false;
  const final = await options.inspect(initial.dirty ? initial : undefined);
  if (!final || final.documentId !== initial.documentId || !final.token) return false;
  // A clean snapshot becoming dirty has not been approved. An approved snapshot
  // changing during the dialog needs a new owner decision, never a global bypass.
  if (final.dirty && (!initial.dirty || final.token !== initial.token || !final.armed)) return false;
  return options.close();
}

/** Runs only in the trusted Office main document, never a saved product frame. */
export function previewExitCheckScript(origin: string, approved?: PreviewExitSnapshot): string {
  return `(() => {
    if (window !== window.top || location.origin !== ${JSON.stringify(origin)} || /^\\/api\\/projects\\/[^/]+\\/results\\/[^/]+\\/preview\\/?$/.test(location.pathname)) return null;
    if (!Object.hasOwn(globalThis, '__agentOfficeExitDocumentId')) Object.defineProperty(globalThis, '__agentOfficeExitDocumentId', {value: crypto.randomUUID()});
    const documentId = globalThis.__agentOfficeExitDocumentId;
    const approved = ${JSON.stringify(approved ?? null)};
    if (approved && approved.documentId !== documentId) return null;
    const detail = approved ? {action: 'arm-close', expectedToken: approved.token} : {};
    const check = new CustomEvent('office-preview-exit-check', {cancelable: true, detail});
    window.dispatchEvent(check);
    if (typeof detail.dirty !== 'boolean' || typeof detail.token !== 'string' || !detail.token || typeof detail.armed !== 'boolean') return null;
    // Probe the browser guard as well. An unrecognized unload veto is honored.
    if (!approved) {
      const unload = new Event('beforeunload', {cancelable: true});
      window.dispatchEvent(unload);
      if (unload.defaultPrevented && !detail.dirty) return null;
    }
    return {documentId, dirty: detail.dirty, token: detail.token, armed: detail.armed};
  })();`;
}

/** An unload veto never grants permission to shut down a still-visible window. */
export function waitForNativeWindowClose(target: BrowserWindow, allowOneClose: () => void, clearClosePermission: () => void): Promise<boolean> {
  if (target.isDestroyed()) return Promise.resolve(true);
  return new Promise<boolean>(resolve => {
    const contents = target.webContents;
    const finish = (closed: boolean) => {
      clearTimeout(timer); target.removeListener('closed', accepted); contents.removeListener('will-prevent-unload', vetoed);
      clearClosePermission(); resolve(closed);
    };
    const accepted = () => finish(true), vetoed = () => finish(false);
    const timer = setTimeout(() => finish(false), 5000);
    target.once('closed', accepted); contents.once('will-prevent-unload', vetoed);
    allowOneClose();
    try { target.close(); } catch { finish(false); }
  });
}
