/** Preserve the palettes already offered by either organization settings surface. */
export const officePalettes = [
  { value: 'sage', label: 'Sage & oak' },
  { value: 'lavender', label: 'Lavender & birch' },
  { value: 'sand', label: 'Sand & walnut' },
  { value: 'sky', label: 'Sky & ash' },
  { value: 'ocean', label: 'Ocean blue' },
  { value: 'warm', label: 'Warm amber' },
  { value: 'rose', label: 'Rose' },
];

export function officePaletteOptions(current?: string): { value: string; label: string }[] {
  return current && !officePalettes.some(palette => palette.value === current)
    ? [...officePalettes, { value: current, label: `Saved palette: ${current}` }]
    : officePalettes;
}
