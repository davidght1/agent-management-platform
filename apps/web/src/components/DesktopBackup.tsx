import { useEffect, useRef, useState } from 'react';
import { Download, FolderOpen, LockKeyhole } from 'lucide-react';
import { api, json } from '../api';
import { Field, Spinner } from './ui';

type BackupAction = 'export' | 'restore';
export interface PortableBackupOutcome { action: BackupAction; cancelled: boolean; path?: string; }
interface BackupActionInput {
  action: BackupAction;
  passphrase: string;
  restoreConfirmed: boolean;
  clearPassphrase: () => void;
  signal?: AbortSignal;
  request?: (path: string, init: RequestInit) => Promise<{ cancelled?: boolean; path?: string }>;
}

/** Match portable backup validation without altering the exact encryption passphrase. */
export function backupPassphraseError(passphrase: string): string | null {
  if (Array.from(passphrase.trim()).length < 12) return 'Use at least 12 characters, excluding leading and trailing spaces.';
  if (new TextEncoder().encode(passphrase).byteLength > 1024) return 'This backup passphrase is too long. Shorten it before continuing.';
  return null;
}

/** Keep the passphrase only in the current request; native dialogs choose the paths. */
export async function performPortableBackup({ action, passphrase, restoreConfirmed, clearPassphrase, signal, request = api }: BackupActionInput): Promise<PortableBackupOutcome> {
  clearPassphrase();
  const issue = backupPassphraseError(passphrase);
  if (issue) throw new Error(issue);
  if (action === 'restore' && !restoreConfirmed) throw new Error('Confirm restoration into a separate workspace before choosing a backup.');
  try {
    const result = await request(`/api/desktop/backups/${action}`, { ...json('POST', { passphrase }), ...(signal ? { signal } : {}) });
    if (result.cancelled === true) return { action, cancelled: true };
    if (typeof result.path !== 'string' || !result.path.trim() || result.path.length > 8192 || result.path.includes('\0')) throw new Error('The desktop did not confirm a saved location. Check the native dialog, then refresh before retrying.');
    return { action, cancelled: false, path: result.path };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : 'The backup action could not be completed. Your current workspace remains unchanged.';
    throw new Error(message.replaceAll(passphrase, '[backup passphrase removed]'));
  }
}

interface DesktopBackupViewProps {
  passphrase: string;
  restoreConfirmed: boolean;
  busy: boolean;
  action: BackupAction | null;
  outcome: PortableBackupOutcome | null;
  error: string;
  onPassphrase: (value: string) => void;
  onRestoreConfirmed: (value: boolean) => void;
  onAction: (action: BackupAction) => void;
}

export function DesktopBackupView({ passphrase, restoreConfirmed, busy, action, outcome, error, onPassphrase, onRestoreConfirmed, onAction }: DesktopBackupViewProps) {
  const passphraseIssue = backupPassphraseError(passphrase);
  const valid = !passphraseIssue;
  return <section className="desktop-backup desktop-engine-card" aria-label="Encrypted workspace backup">
    <div className="desktop-engine-heading"><span><LockKeyhole size={22} /></span><div><h3>Backup &amp; move workspace</h3><p>Keep an encrypted copy you can restore on another computer.</p></div></div>
    <p className="field-note">The backup contains your offices, chats, tasks, project files, results and worker workspace files. Model weights, provider credentials and native sign-in sessions are excluded. Finish or cancel active work before exporting or restoring.</p>
    <Field label="Backup passphrase" hint="Use at least 12 characters. If the phrase is too long, shorten it. Keep it somewhere safe: it is required to restore this backup. This is separate from your model account password."><input type="password" name="backup-passphrase" autoComplete="new-password" minLength={12} maxLength={1024} value={passphrase} disabled={busy} onChange={event => onPassphrase(event.target.value)} aria-label="Backup passphrase" /></Field>
    {!!passphrase && passphraseIssue && <p className="field-note" role="status">{passphraseIssue}</p>}
    <p className="desktop-maintenance-note">The passphrase is cleared from this field whenever you choose an action. It is not saved with the workspace.</p>
    <div className="desktop-engine-actions"><button type="button" className="button button-primary" disabled={busy || !valid} onClick={() => onAction('export')}><Download size={14} />Choose where to save encrypted backup</button></div>
    <div className="field-note"><label><input type="checkbox" checked={restoreConfirmed} disabled={busy} onChange={event => onRestoreConfirmed(event.target.checked)} /> I understand restoration creates a separate workspace and keeps my current workspace intact.</label><p>You will choose a backup and a fresh destination using native file dialogs. Reconnect your models in the restored workspace before starting work.</p></div>
    <div className="desktop-engine-actions"><button type="button" className="button button-ghost" disabled={busy || !valid || !restoreConfirmed} onClick={() => onAction('restore')}><FolderOpen size={14} />Choose backup and restore separate workspace</button></div>
    {busy && <Spinner label={action === 'restore' ? 'Complete the native restore dialogs' : 'Complete the native backup dialog'} />}
    {error && <div className="inline-warning" role="alert"><strong>Backup action needs attention</strong><p>{error}</p><p>Enter the passphrase again for another attempt.</p></div>}
    {outcome && <div className="field-note" role="status"><strong>{outcome.cancelled ? outcome.action === 'export' ? 'Backup export cancelled' : 'Restore cancelled' : outcome.action === 'export' ? 'Encrypted backup saved' : 'Separate workspace restored'}</strong>{outcome.path && <p><code>{outcome.path}</code></p>}{!outcome.cancelled && outcome.action === 'restore' && <p>Your original workspace remains intact. Reconnect your models in the restored workspace.</p>}</div>}
  </section>;
}

export function DesktopBackup({ busy: externalBusy = false }: { busy?: boolean }) {
  const [passphrase, setPassphrase] = useState('');
  const [restoreConfirmed, setRestoreConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<BackupAction | null>(null);
  const [outcome, setOutcome] = useState<PortableBackupOutcome | null>(null);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => { const controller = new AbortController(); lifetime.current = controller; return () => { controller.abort(); }; }, []);
  async function run(next: BackupAction) {
    if (inFlight.current || externalBusy || lifetime.current?.signal.aborted) return;
    inFlight.current = true; setBusy(true); setAction(next); setOutcome(null); setError('');
    const controller = lifetime.current;
    try {
      const result = await performPortableBackup({ action: next, passphrase, restoreConfirmed, clearPassphrase: () => setPassphrase(''), ...(controller ? { signal: controller.signal } : {}) });
      if (!controller?.signal.aborted) setOutcome(result);
    } catch (cause) { if (!controller?.signal.aborted) setError(cause instanceof Error ? cause.message : 'The backup action could not be completed.'); }
    finally { inFlight.current = false; if (!controller?.signal.aborted) { setPassphrase(''); setRestoreConfirmed(false); setBusy(false); setAction(null); } }
  }
  return <DesktopBackupView passphrase={passphrase} restoreConfirmed={restoreConfirmed} busy={busy || externalBusy} action={action} outcome={outcome} error={error} onPassphrase={setPassphrase} onRestoreConfirmed={setRestoreConfirmed} onAction={next => { void run(next); }} />;
}
