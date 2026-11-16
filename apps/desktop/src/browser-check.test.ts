import { Script } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { browserCheckDocument, browserCheckStepScript, runBrowserCheck, validateBrowserCheck } from './browser-check.js';
import type { BrowserCheckInput, BrowserCheckStep } from './workspace-tools.js';

const input = (checks: BrowserCheckStep[] = []): BrowserCheckInput => ({ html: '<!doctype html><html><body><h1>Ready</h1></body></html>', checks, signal: new AbortController().signal });

describe('isolated HTML browser checks', () => {
  it('places a restrictive policy and bounded check-only storage before untrusted source', () => {
    const source = '<!doctype html><html><head><script>localStorage.setItem("task", "one")</script></head><body>App</body></html>';
    const html = browserCheckDocument(source);
    expect(html.startsWith('<!doctype html><meta')).toBe(true);
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('localStorage.setItem'));
    expect(html.indexOf('Object.defineProperty(window')).toBeLessThan(html.indexOf('localStorage.setItem'));
    for (const boundary of ["connect-src 'none'", "frame-src 'none'", "worker-src 'none'", "object-src 'none'", "form-action 'none'", "base-uri 'none'"]) expect(html).toContain(boundary);
    expect(html.match(/<!doctype/gi)).toHaveLength(1);
    expect(html).not.toContain('allow-same-origin');
  });

  it('keeps a hostile selector as inert data and reports its actual lookup result', () => {
    const hostile = 'x"); globalThis.escaped = true; //';
    let queried = '';
    const code = browserCheckStepScript({ action: 'assert_text', selector: hostile, text: 'ready' });
    const context = { document: { querySelector: (selector: string) => { queried = selector; return { textContent: 'ready' }; } }, escaped: false };
    const result = new Script(code).runInNewContext(context);
    expect(result.passed).toBe(true);
    expect(queried).toBe(hostile);
    expect(context.escaped).toBe(false);
  });

  it('reports missing elements and invalid selectors without running alternate actions', () => {
    const code = browserCheckStepScript({ action: 'click', selector: '#missing' });
    expect(new Script(code).runInNewContext({ document: { querySelector: () => null } }).passed).toBe(false);
    const invalid = new Script(code).runInNewContext({ document: { querySelector: () => { throw new Error('invalid'); } } });
    expect(invalid).toMatchObject({ passed: false, message: 'The CSS selector is invalid.' });
  });

  it('requires the actual expected text/value rather than a truthy result', () => {
    const text = new Script(browserCheckStepScript({ action: 'assert_text', selector: '#status', text: 'success' }));
    expect(text.runInNewContext({ document: { querySelector: () => ({ textContent: 'still running' }) } }).passed).toBe(false);
    const value = new Script(browserCheckStepScript({ action: 'assert_value', selector: '#count', value: '2' }));
    expect(value.runInNewContext({ document: { querySelector: () => ({ value: '1' }) } }).passed).toBe(false);
  });

  it('rejects executable or unknown action fields', () => {
    const invalid = { ...input(), checks: [{ action: 'evaluate', selector: 'body', script: 'process.exit()' }] } as unknown as BrowserCheckInput;
    expect(() => validateBrowserCheck(invalid)).toThrow('supported');
    expect(() => validateBrowserCheck({ ...input(), checks: [{ action: 'click', selector: 'body', script: 'ignored()' } as unknown as BrowserCheckStep] })).toThrow('declarative');
  });

  it('rejects unbounded HTML, selectors, expected values and step counts', () => {
    expect(() => validateBrowserCheck({ ...input(), html: 'a'.repeat(250 * 1024 + 1) })).toThrow('invalid');
    expect(() => validateBrowserCheck(input(Array.from({ length: 21 }, () => ({ action: 'click', selector: 'button' }))))).toThrow('20');
    expect(() => validateBrowserCheck(input([{ action: 'assert_text', selector: 'a'.repeat(501), text: 'ok' }]))).toThrow('bounded');
    expect(() => validateBrowserCheck(input([{ action: 'fill', selector: 'input', value: 'x'.repeat(4001) }]))).toThrow('bounded');
    expect(() => validateBrowserCheck(input([{ action: 'assert_text', selector: 'body', text: '' }]))).toThrow('nonempty');
    expect(() => validateBrowserCheck(input([{ action: 'assert_text', selector: 'body', text: '   ' }]))).toThrow('nonempty');
  });

  it('returns a cancelled check before importing or creating an Electron renderer', async () => {
    const controller = new AbortController(); controller.abort();
    const result = await runBrowserCheck({ ...input(), signal: controller.signal });
    expect(result.passed).toBe(false);
    expect(result.checks[0]?.message).toContain('cancelled before rendering');
  });
});
