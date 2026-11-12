import { describe, expect, it } from 'vitest';
import { boundSavedOutput, isIncompleteOutputWarning, MAX_SAVED_OUTPUT_BYTES, OUTPUT_SIZE_MARKER, OUTPUT_SIZE_WARNING } from './output-integrity.js';

describe('saved response integrity', () => {
  it('keeps a complete artifact larger than the former display limit unchanged', () => {
    const html = '<!doctype html><html><body>' + 'x'.repeat(20_000) + '</body></html>';
    expect(boundSavedOutput(html)).toEqual({ output: html, truncated: false });
  });
  it('bounds UTF-8 without losing the document prefix or splitting an emoji', () => {
    const result = boundSavedOutput('<!doctype html>' + 'ש🙂'.repeat(30_000));
    expect(result.truncated).toBe(true);
    expect(result.output.startsWith('<!doctype html>')).toBe(true);
    expect(result.output.endsWith(OUTPUT_SIZE_MARKER)).toBe(true);
    expect(new TextEncoder().encode(result.output).length).toBeLessThanOrEqual(MAX_SAVED_OUTPUT_BYTES);
    expect(new TextDecoder('utf-8', { fatal: true }).decode(new TextEncoder().encode(result.output))).toBe(result.output);
    expect(result.output).not.toContain('\uFFFD');
  });
  it('classifies trusted warning metadata without treating arbitrary response text as verification', () => {
    expect(isIncompleteOutputWarning(OUTPUT_SIZE_WARNING)).toBe(true);
    expect(isIncompleteOutputWarning(null)).toBe(false);
    expect(isIncompleteOutputWarning('The provider rejected access.')).toBe(false);
  });
});
