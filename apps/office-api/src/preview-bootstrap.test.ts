import { Script } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { buildPreviewDocument, type PreviewBootstrapConfiguration } from './preview-bootstrap.js';

const seed: PreviewBootstrapConfiguration = { resultId: 'result-a', revision: 0, sourceHash: 'a'.repeat(64), nonce: 'preview-nonce-123456', parentOrigin: 'https://office.test', data: {} };
describe('isolated preview bootstrap document', () => {
  it('runs its bootstrap before generated code while retaining standards mode and all original source', () => {
    const source = '<!doctype html><html lang="he"><head><script>window.generated=true;</script></head><body>Original</body></html>';
    const document = buildPreviewDocument(source, seed);
    expect(document.startsWith('<!doctype html><script data-office-preview-runtime>')).toBe(true);
    expect(document.indexOf('data-office-preview-runtime')).toBeLessThan(document.indexOf('window.generated'));
    expect(document.replace(/<script data-office-preview-runtime>[\s\S]*?<\/script>/, '')).toBe(source);
    const script = document.match(/<script data-office-preview-runtime>([\s\S]*?)<\/script>/)![1]!;
    expect(() => new Script(script)).not.toThrow();
  });
  it('does not terminate its bootstrap when saved data contains HTML or Unicode line separators', () => {
    const data = Object.fromEntries([['__proto__', '</script><script>unsafe()</script>\u2028\u2029'], ['עברית', '<&>']]);
    const document = buildPreviewDocument('<html><body>App</body></html>', { ...seed, data });
    expect(document.match(/<script data-office-preview-runtime>/g)).toHaveLength(1);
    expect(document).not.toContain('<script>unsafe()');
    expect(document).toContain('\\u003c/script\\u003e');
    expect(document).toContain('\\u2028\\u2029');
    expect(() => new Script(document.match(/<script data-office-preview-runtime>([\s\S]*?)<\/script>/)![1]!)).not.toThrow();
  });
  it('retains a quoted > inside a doctype identifier instead of inserting script inside it', () => {
    const doctype = '<!DOCTYPE html PUBLIC "quoted>identifier">';
    expect(buildPreviewDocument(doctype + '<html><body>App</body></html>', seed).startsWith(doctype + '<script data-office-preview-runtime>')).toBe(true);
  });
});
