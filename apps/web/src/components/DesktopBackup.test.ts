import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { backupPassphraseError, DesktopBackupView, performPortableBackup } from './DesktopBackup';

const secret = 'private backup phrase 1234';
const view = (overrides: Partial<Parameters<typeof DesktopBackupView>[0]> = {}) => renderToStaticMarkup(createElement(DesktopBackupView, { passphrase: '', restoreConfirmed: false, busy: false, action: null, outcome: null, error: '', onPassphrase: () => {}, onRestoreConfirmed: () => {}, onAction: () => {}, ...overrides }));

describe('portable backup action privacy and concrete outcomes', () => {
  it('clears the password before native dialogs and sends it only to the selected protected route', async () => {
    const clearPassphrase = vi.fn();
    const request = vi.fn(async (path: string, init: RequestInit) => {
      expect(clearPassphrase).toHaveBeenCalledOnce();
      expect(path).toBe('/api/desktop/backups/export');
      expect(JSON.parse(String(init.body))).toEqual({ passphrase: secret });
      expect(init.method).toBe('POST');
      return { path: '/chosen/office-backup.aob' };
    });
    await expect(performPortableBackup({ action: 'export', passphrase: secret, restoreConfirmed: false, clearPassphrase, request })).resolves.toEqual({ action: 'export', cancelled: false, path: '/chosen/office-backup.aob' });
    expect(request).toHaveBeenCalledOnce();
  });
  it.each([['short', 'at least 12'], ['a'.repeat(1025), 'too long']])('clears invalid passphrases without opening a dialog', async (passphrase, message) => {
    const clearPassphrase = vi.fn(), request = vi.fn(async () => ({ path: '/unused' }));
    await expect(performPortableBackup({ action: 'export', passphrase, restoreConfirmed: false, clearPassphrase, request })).rejects.toThrow(message);
    expect(clearPassphrase).toHaveBeenCalledOnce(); expect(request).not.toHaveBeenCalled();
  });
  it.each([
    ['spaces only', ' '.repeat(12)],
    ['six emoji counted as twelve UTF-16 units', '😀'.repeat(6)],
    ['only eleven trimmed characters', '   abcdefghijk   '],
    ['multibyte phrase over the portable byte limit', 'ש'.repeat(513)],
    ['emoji phrase over the portable byte limit', '😀'.repeat(257)],
  ])('clears and rejects %s before opening native dialogs', async (_description, passphrase) => {
    const clearPassphrase = vi.fn();
    const request = vi.fn(async () => ({ path: '/must-not-open' }));
    const promise = performPortableBackup({ action: 'export', passphrase, restoreConfirmed: false, clearPassphrase, request });
    expect(clearPassphrase).toHaveBeenCalledOnce();
    await expect(promise).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    expect(view({ passphrase })).toMatch(/<button type="button" class="button button-primary" disabled="">/);
  });

  it.each([
    ['twelve emoji', '😀'.repeat(12)],
    ['exact multibyte byte limit', 'ש'.repeat(512)],
    ['exact emoji byte limit', '😀'.repeat(256)],
    ['preserved surrounding whitespace', '   abcdefghijkl   '],
  ])('accepts %s and sends the original exact encryption phrase', async (_description, passphrase) => {
    const clearPassphrase = vi.fn();
    const request = vi.fn(async (path: string, init: RequestInit) => {
      expect(clearPassphrase).toHaveBeenCalledOnce();
      expect(path).toBe('/api/desktop/backups/export');
      expect(JSON.parse(String(init.body))).toEqual({ passphrase });
      return { path: '/chosen/unicode.aob' };
    });
    expect(backupPassphraseError(passphrase)).toBeNull();
    await expect(performPortableBackup({ action: 'export', passphrase, restoreConfirmed: false, clearPassphrase, request })).resolves.toMatchObject({ cancelled: false });
    expect(view({ passphrase })).toMatch(/<button type="button" class="button button-primary">/);
  });

  it('requires explicit restoration intent before calling the native restore route', async () => {
    const request = vi.fn(async (path: string, init: RequestInit) => { expect(path).toBe('/api/desktop/backups/restore'); expect(init.method).toBe('POST'); return { path: '/fresh/restored' }; }), clearPassphrase = vi.fn();
    await expect(performPortableBackup({ action: 'restore', passphrase: secret, restoreConfirmed: false, clearPassphrase, request })).rejects.toThrow('Confirm restoration');
    expect(request).not.toHaveBeenCalled(); expect(clearPassphrase).toHaveBeenCalledOnce();
    await expect(performPortableBackup({ action: 'restore', passphrase: secret, restoreConfirmed: true, clearPassphrase, request })).resolves.toEqual({ action: 'restore', cancelled: false, path: '/fresh/restored' });
    expect(request.mock.calls[0]?.[0]).toBe('/api/desktop/backups/restore');
  });
  it('treats native cancellation separately and never reports a successful backup from it', async () => {
    const clearPassphrase = vi.fn();
    await expect(performPortableBackup({ action: 'export', passphrase: secret, restoreConfirmed: false, clearPassphrase, request: async () => ({ cancelled: true, path: '/not-confirmed' }) })).resolves.toEqual({ action: 'export', cancelled: true });
    expect(clearPassphrase).toHaveBeenCalledOnce();
    const html = view({ outcome: { action: 'export', cancelled: true } });
    expect(html).toContain('Backup export cancelled'); expect(html).not.toContain('Encrypted backup saved');
  });
  it('clears failures and redacts a passphrase if any unexpected error echoes it', async () => {
    const clearPassphrase = vi.fn();
    await expect(performPortableBackup({ action: 'export', passphrase: secret, restoreConfirmed: false, clearPassphrase, request: async () => { throw new Error(`Unexpected failure ${secret}`); } })).rejects.toThrow('Unexpected failure [backup passphrase removed]');
    expect(clearPassphrase).toHaveBeenCalledOnce();
  });
  it('requires an actual confirmed saved path before claiming completion', async () => {
    await expect(performPortableBackup({ action: 'export', passphrase: secret, restoreConfirmed: false, clearPassphrase: () => {}, request: async () => ({}) })).rejects.toThrow('did not confirm a saved location');
  });
});

describe('portable backup controls', () => {
  it('uses a separate password field and makes exclusions/reconnection explicit', () => {
    const action = vi.fn(); const html = view({ onAction: action });
    expect(html).toContain('type="password"'); expect(html).toContain('autoComplete="new-password"');
    expect(html).toContain('minLength="12"'); expect(html).toContain('maxLength="1024"');
    expect(html).toContain('Model weights, provider credentials and native sign-in sessions are excluded.');
    expect(html).toContain('Finish or cancel active work'); expect(html).toContain('separate from your model account password');
    expect(html).toContain('Reconnect your models'); expect(html).toContain('keeps my current workspace intact');
    expect(action).not.toHaveBeenCalled();
  });
  it('disables export without a passphrase and restore without intent or while busy', () => {
    const empty = view(); expect(empty).toMatch(/disabled=""[^>]*>[\s\S]*?Choose where to save encrypted backup<\/button>/);
    const valid = view({ passphrase: secret });
    expect(valid).toMatch(/<button type="button" class="button button-primary">/);
    expect(valid).toMatch(/<button type="button" class="button button-ghost" disabled="">/);
    const busy = view({ passphrase: secret, restoreConfirmed: true, busy: true, action: 'restore' });
    expect(busy).toContain('Complete the native restore dialogs');
    expect(busy).toMatch(/<button type="button" class="button button-primary" disabled="">/);
    expect(busy).toMatch(/<button type="button" class="button button-ghost" disabled="">/);
  });
  it('shows restored destination as escaped text and retains the original workspace boundary', () => {
    const html = view({ outcome: { action: 'restore', cancelled: false, path: '/fresh/<img onerror=bad()>' }, error: '<script>bad()</script>' });
    expect(html).toContain('Separate workspace restored');
    expect(html).toContain('Your original workspace remains intact.');
    expect(html).toContain('&lt;img onerror=bad()&gt;'); expect(html).toContain('&lt;script&gt;bad()&lt;/script&gt;');
    expect(html).not.toContain('<script>'); expect(html).not.toContain('<img');
  });
});
