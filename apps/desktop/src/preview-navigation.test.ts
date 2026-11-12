import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { installDesktopNavigationPolicy, isSavedPreviewUrl, SavedPreviewNavigationPolicy, trustedMainExternalLinksScript, type FrameNavigation, type NavigationFrame } from './preview-navigation.js';

const origin = 'http://127.0.0.1:45123';
const preview = `${origin}/api/projects/office-id/results/result-id/preview?sourceHash=example&previewNonce=example`;
interface TestFrame { frameTreeNodeId: number; url: string; parent: TestFrame | null; }
const frame = (id: number, url: string, parent: TestFrame | null = null): TestFrame => ({ frameTreeNodeId: id, url, parent });
const nav = (target: NavigationFrame | null, url: string, initiator?: NavigationFrame | null, isMainFrame = false): FrameNavigation => ({ frame: target, url, ...(initiator !== undefined ? { initiator } : {}), isMainFrame });

describe('saved preview native navigation boundaries', () => {
  it('classifies only the actual local saved-preview path, independent of nonce/query text', () => {
    expect(isSavedPreviewUrl(preview, origin)).toBe(true);
    expect(isSavedPreviewUrl(preview.replace('/preview?', '/%70review?'), origin)).toBe(true);
    for (const url of [`https://outside.invalid/api/projects/office-id/results/result-id/preview`, `${origin}/?next=/api/projects/office-id/results/result-id/preview`, preview.replace(':45123', ':45124'), `${origin}/api/projects/office-id/results/result-id/preview-state`, 'bad-url']) expect(isSavedPreviewUrl(url, origin)).toBe(false);
  });

  it('allows the trusted Office to initialize an authenticated preview, then denies all preview self-navigation', () => {
    const main = frame(1, `${origin}/#/office/office-id/results`), child = frame(2, 'about:blank', main), policy = new SavedPreviewNavigationPolicy(origin, 1);
    expect(policy.blocks(nav(child, preview, main))).toBe(false); child.url = preview;
    for (const target of ['https://outside.invalid/?test_data=QA_ONLY', `${origin}/api/projects/another/results/another/preview`, `${origin}/`, 'data:text/html,QA_ONLY', 'about:blank', preview]) expect(policy.blocks(nav(child, target, child))).toBe(true);
    expect(policy.blocks({ ...nav(child, `${preview}#tab`, child), isSameDocument: true })).toBe(false);
  });

  it('allows initial blank child loading with an omitted Chromium initiator but not later anonymous self-navigation', () => {
    const main = frame(1, origin), child = frame(2, 'about:blank', main), policy = new SavedPreviewNavigationPolicy(origin, 1);
    expect(policy.blocks(nav(child, preview, null))).toBe(false); child.url = preview;
    expect(policy.blocks(nav(child, preview, null))).toBe(true);
    expect(policy.blocks(nav(child, 'https://outside.invalid/', null))).toBe(true);
  });

  it('tracks an initial target before commit and keeps it protected through URL/process replacement', () => {
    const main = frame(1, origin), child = frame(2, 'about:blank', main), policy = new SavedPreviewNavigationPolicy(origin, 1);
    policy.observe(nav(child, preview, main));
    expect(policy.blocks(nav(child, 'https://outside.invalid/', main), true)).toBe(true);
    const replacedObject = frame(2, 'https://outside.invalid/', main);
    expect(policy.blocks(nav(replacedObject, 'https://outside.invalid/next', null))).toBe(true);
    expect(policy.blocks(nav(frame(3, 'about:blank', main), 'https://website.invalid/', main))).toBe(false);
  });

  it('blocks descendants and preview-originated main navigation, including an initially blank nested frame', () => {
    const main = frame(1, origin), parent = frame(2, preview, main), nested = frame(3, 'about:blank', parent), policy = new SavedPreviewNavigationPolicy(origin, 1);
    expect(policy.blocks(nav(nested, 'https://outside.invalid/?test_data=QA_ONLY', nested))).toBe(true);
    expect(policy.blocks(nav(main, 'https://outside.invalid/?test_data=QA_ONLY', nested, true))).toBe(true);
    expect(policy.blocks(nav(frame(4, 'about:srcdoc', nested), 'data:text/html,QA_ONLY', null))).toBe(true);
  });

  it('does not let an external website frame bootstrap a saved preview and preserves its ordinary external navigation', () => {
    const main = frame(1, origin), website = frame(2, 'https://website.invalid/', main), policy = new SavedPreviewNavigationPolicy(origin, 1);
    expect(policy.blocks(nav(website, 'https://website.invalid/account', website))).toBe(false);
    expect(policy.blocks(nav(website, 'https://website.invalid/redirected', website), true)).toBe(false);
    expect(policy.blocks(nav(website, preview, website))).toBe(true);
    expect(policy.blocks(nav(website, preview, null))).toBe(true);
  });

  it('protects a saved preview opened as a main document too', () => {
    const main = frame(1, origin), policy = new SavedPreviewNavigationPolicy(origin, 1);
    expect(policy.blocks(nav(main, preview, main, true))).toBe(false); main.url = preview;
    expect(policy.blocks(nav(main, 'https://outside.invalid/?test_data=QA_ONLY', main, true))).toBe(true);
    expect(policy.isTrustedMain(main)).toBe(false);
  });

  it('fails closed for unavailable/detached, cyclic and unknown subframe sources', () => {
    const cyclic = frame(2, 'about:blank'); cyclic.parent = cyclic;
    const gone = frame(3, 'about:blank'); Object.defineProperty(gone, 'url', { get() { throw new Error('Frame destroyed'); } });
    const policy = new SavedPreviewNavigationPolicy(origin, 1);
    expect(policy.isProtected(cyclic)).toBe(true); expect(policy.isProtected(gone)).toBe(true);
    expect(policy.blocks(nav(null, 'https://outside.invalid/', null))).toBe(true);
  });
});

describe('native host wiring and explicit external links', () => {
  function host() {
    const main = frame(1, origin), emitter = new EventEmitter();
    let popup: ((value: { url: string }) => { action: string }) | undefined;
    const execute = vi.fn(async () => {}), open = vi.fn(async () => {});
    const contents = Object.assign(emitter, { mainFrame: main, setWindowOpenHandler(handler: typeof popup) { popup = handler; }, executeJavaScriptInIsolatedWorld: execute });
    const policy = installDesktopNavigationPolicy(contents as unknown as WebContents, origin, open);
    return { main, emitter, execute, open, policy, popup: () => popup! };
  }

  it('forwards only verified main navigation to the validated OS URL and never a preview navigation', () => {
    const h = host(), prevented = vi.fn();
    h.emitter.emit('will-navigate', { ...nav(h.main, 'https://website.invalid/', h.main, true), preventDefault: prevented });
    expect(prevented).toHaveBeenCalledTimes(1); expect(h.open).toHaveBeenCalledExactlyOnceWith('https://website.invalid/');
    const code = frame(2, preview, h.main);
    h.emitter.emit('will-navigate', { ...nav(h.main, 'https://outside.invalid/?test_data=QA_ONLY', code, true), preventDefault: prevented });
    h.emitter.emit('will-navigate', { ...nav(h.main, 'https://outside.invalid/?unknown=QA_ONLY', null, true), preventDefault: prevented });
    h.emitter.emit('will-navigate', { ...nav(h.main, 'file:///tmp/QA_ONLY', h.main, true), preventDefault: prevented });
    expect(h.open).toHaveBeenCalledTimes(1);
  });

  it('cancels preview navigation and redirects without ever opening their destination in the OS', () => {
    const h = host(), code = frame(2, 'about:blank', h.main), preventDefault = vi.fn();
    h.emitter.emit('did-start-navigation', nav(code, preview, h.main));
    h.emitter.emit('will-redirect', { ...nav(code, 'https://outside.invalid/?redirect=QA_ONLY', h.main), preventDefault });
    code.url = preview;
    h.emitter.emit('will-frame-navigate', { ...nav(code, 'https://outside.invalid/?navigation=QA_ONLY', code), preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(2); expect(h.open).not.toHaveBeenCalled();
  });

  it('denies unidentifiable popups and injects only a trusted-main isolated-world click listener', async () => {
    const h = host();
    expect(h.popup()({ url: 'https://outside.invalid/?popup=QA_ONLY' })).toEqual({ action: 'deny' });
    h.emitter.emit('dom-ready'); await Promise.resolve();
    expect(h.execute).toHaveBeenCalledWith(1001, [{ code: trustedMainExternalLinksScript(origin) }]);
    expect(h.open).not.toHaveBeenCalled();
    h.main.url = preview; h.emitter.emit('dom-ready'); expect(h.execute).toHaveBeenCalledTimes(1);
    const script = trustedMainExternalLinksScript(origin);
    expect(() => new Function(script)).not.toThrow();
    expect(script).toContain('event.isTrusted'); expect(script).toContain('window !== window.top');
    expect(script).not.toMatch(/ipcRenderer|postMessage|require\(|shell\./);
  });
});
