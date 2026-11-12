import { describe, expect, it } from 'vitest';
import { previewData, validPreviewState } from './ResultPreview';

describe('preview parent message data boundary', () => {
  it('accepts scoped string storage including prototype-named keys without changing prototypes', () => {
    const source = Object.fromEntries([['__proto__', 'own data'], ['עברית', 'ערך']]);
    const result = previewData(source)!;
    expect(result.__proto__).toBe('own data');
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(validPreviewState({ resultId: 'own-result', revision: 2, sourceHash: 'a'.repeat(64), data: source }, 'own-result')).toBe(true);
    expect(validPreviewState({ resultId: 'other-result', revision: 2, sourceHash: 'a'.repeat(64), data: source }, 'own-result')).toBe(false);
  });
  it('rejects non-records, values and malformed state identities', () => {
    for (const data of [null, [], new Date(), { number: 1 }, { nested: {} }]) expect(previewData(data)).toBeNull();
    for (const revision of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) expect(validPreviewState({ resultId: 'result', revision, sourceHash: 'a'.repeat(64), data: {} }, 'result')).toBe(false);
    expect(validPreviewState({ resultId: 'result', revision: 0, sourceHash: 'not-a-hash', data: {} }, 'result')).toBe(false);
  });
  it('bounds counts and UTF-8 bytes before making an authenticated write', () => {
    expect(previewData(Object.fromEntries(Array.from({ length: 257 }, (_, index) => [`key${index}`, 'value'])))).toBeNull();
    expect(previewData({ ['א'.repeat(257)]: 'value' })).toBeNull();
    expect(previewData({ value: 'א'.repeat(65537) })).toBeNull();
    expect(previewData({ one: 'a'.repeat(131000), two: 'b'.repeat(131000), three: 'c'.repeat(1000) })).toBeNull();
    expect(previewData({ value: 'א'.repeat(65536) })).not.toBeNull();
  });
});
