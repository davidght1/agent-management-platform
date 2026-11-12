import { describe, expect, it } from 'vitest';
import { officePaletteOptions, officePalettes } from './office-palettes';

describe('shared office palette choices', () => {
  it('includes every palette previously offered by either organization editor', () => {
    expect(officePaletteOptions().map(option => option.value)).toEqual(['sage', 'lavender', 'sand', 'sky', 'ocean', 'warm', 'rose']);
    for (const option of officePalettes) expect(officePaletteOptions(option.value).filter(candidate => candidate.value === option.value)).toHaveLength(1);
  });

  it('keeps an existing custom palette selected rather than displaying the first default', () => {
    expect(officePaletteOptions('#123456')).toContainEqual({ value: '#123456', label: 'Saved palette: #123456' });
    expect(officePaletteOptions().some(option => option.value === '#123456')).toBe(false);
  });
});
