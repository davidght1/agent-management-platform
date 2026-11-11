import { describe, expect, it } from 'vitest';
import { filterLocalModels, installedLocalModel, localModelSize, localPackSummary, modelMemoryFit, safeLocalModelSource, type LocalModelFilters, type LocalModelOption, type LocalModelPackOption } from './local-models';

const gib = 1024 ** 3;
const gb = 1_000_000_000;
const model = (overrides: Partial<LocalModelOption> = {}): LocalModelOption => ({
  id: 'small-code', tag: 'example-code:3b', name: 'Example Code 3B', family: 'Example',
  description: 'A compact assistant for code review and multilingual explanations.', categories: ['coding', 'multilingual'],
  downloadBytes: 1.9 * gb, recommendedRamGb: 8, license: 'Apache 2.0',
  licenseUrl: 'https://example.com/license', sourceUrl: 'https://example.com/model', textOnly: true, ...overrides,
});
const filters = (overrides: Partial<LocalModelFilters> = {}): LocalModelFilters => ({
  search: '', category: 'all', size: 'all', installedOnly: false, fitsMemoryOnly: false, sort: 'recommended', ...overrides,
});
const catalog = [
  model(),
  model({ id: 'balanced-general', tag: 'example-chat:8b', name: 'Example Chat 8B', description: 'Everyday planning and writing.', categories: ['general'], downloadBytes: 5 * gb, recommendedRamGb: 16 }),
  model({ id: 'large-reasoning', tag: 'example-think:14b', name: 'Example Think 14B', description: 'Detailed mathematics and reasoning.', categories: ['reasoning'], downloadBytes: 9 * gb, recommendedRamGb: 32 }),
];

describe('local catalog search and device selection', () => {
  it('combines search terms across descriptions, families and licences without matching a partial set', () => {
    const found = filterLocalModels(catalog, filters({ search: '  EXAMPLE multilingual apache  ' }), []);
    expect(found.map(item => item.id)).toEqual(['small-code']);
    expect(filterLocalModels(catalog, filters({ search: 'multilingual mathematics' }), [])).toEqual([]);
  });

  it('combines category and installed filters instead of displaying every family variant', () => {
    expect(filterLocalModels(catalog, filters({ category: 'coding', installedOnly: true }), ['example-code:3b']).map(item => item.id)).toEqual(['small-code']);
    expect(filterLocalModels(catalog, filters({ category: 'coding', installedOnly: true }), ['example-code:8b'])).toEqual([]);
    expect(filterLocalModels(catalog, filters({ category: 'reasoning' }), []).map(item => item.id)).toEqual(['large-reasoning']);
  });

  it('puts every download-size boundary in exactly one filter', () => {
    const sizes = [2 * gb, 2 * gb + 1, 6 * gb, 6 * gb + 1, 12 * gb, 12 * gb + 1].map((downloadBytes, index) => model({ id: String(index), downloadBytes }));
    expect(filterLocalModels(sizes, filters({ size: 'small', sort: 'size' }), []).map(item => item.id)).toEqual(['0']);
    expect(filterLocalModels(sizes, filters({ size: 'medium', sort: 'size' }), []).map(item => item.id)).toEqual(['1', '2']);
    expect(filterLocalModels(sizes, filters({ size: 'large', sort: 'size' }), []).map(item => item.id)).toEqual(['3', '4']);
    expect(filterLocalModels(sizes, filters({ size: 'very-large', sort: 'size' }), []).map(item => item.id)).toEqual(['5']);
  });

  it('does not claim hardware suitability when RAM information is missing', () => {
    expect(modelMemoryFit(catalog[0]!)).toBe('unknown');
    expect(modelMemoryFit(catalog[0]!, {})).toBe('unknown');
    expect(modelMemoryFit(catalog[0]!, { freeMemoryBytes: 8 * gib })).toBe('unknown');
    expect(modelMemoryFit(model({ recommendedRamGb: 0 }), { totalMemoryBytes: 64 * gib })).toBe('unknown');
    expect(filterLocalModels(catalog, filters({ fitsMemoryOnly: true }), [])).toEqual([]);
  });

  it('recommends only models within the reported RAM estimate', () => {
    const hardware = { totalMemoryBytes: 16 * gib, freeMemoryBytes: 5 * gib };
    expect(modelMemoryFit(catalog[1]!, hardware)).toBe('suggested');
    expect(modelMemoryFit(catalog[2]!, hardware)).toBe('limited');
    expect(filterLocalModels(catalog, filters({ fitsMemoryOnly: true }), [], hardware).map(item => item.id)).toEqual(['small-code', 'balanced-general']);
  });

  it('keeps already installed models first while retaining the catalog for later searches', () => {
    const before = catalog.map(item => item.id);
    expect(filterLocalModels(catalog, filters(), ['example-think:14b'], { totalMemoryBytes: 16 * gib }).map(item => item.id)).toEqual(['large-reasoning', 'small-code', 'balanced-general']);
    expect(catalog.map(item => item.id)).toEqual(before);
    expect(filterLocalModels(catalog, filters({ sort: 'size' }), ['example-think:14b']).map(item => item.id)).toEqual(before);
  });
});

describe('installed weights and explicit pack downloads', () => {
  const pack: LocalModelPackOption = { id: 'balanced', name: 'Balanced', description: 'General chat and coding.', modelIds: ['small-code', 'balanced-general'] };

  it('matches exact model tags and recognizes a default latest tag without conflating sizes', () => {
    expect(installedLocalModel('example-code:3b', ['example-code:3b'])).toBe(true);
    expect(installedLocalModel('example-code:3b', ['example-code:8b'])).toBe(false);
    expect(installedLocalModel('example-code:3b', ['example-code:3b-q8_0'])).toBe(false);
    expect(installedLocalModel('example-chat', ['example-chat:latest'])).toBe(true);
    expect(installedLocalModel('example-chat', ['example-chat:8b'])).toBe(false);
  });

  it('counts only missing weights in the proposed pack download and states its largest RAM estimate', () => {
    const summary = localPackSummary(pack, catalog, ['example-code:3b']);
    expect(summary.valid).toBe(true);
    expect(summary.complete).toBe(false);
    expect(summary.models.map(item => item.id)).toEqual(['small-code', 'balanced-general']);
    expect(summary.missing.map(item => item.id)).toEqual(['balanced-general']);
    expect(summary.downloadBytes).toBe(5 * gb);
    expect(summary.recommendedRamGb).toBe(16);
  });

  it('marks a fully installed pack complete without proposing another download', () => {
    const summary = localPackSummary(pack, catalog, ['example-code:3b', 'example-chat:8b']);
    expect(summary.valid).toBe(true);
    expect(summary.complete).toBe(true);
    expect(summary.downloadBytes).toBe(0);
    expect(summary.missing).toEqual([]);
  });

  it('refuses empty or stale pack definitions instead of silently downloading a partial pack', () => {
    for (const modelIds of [[], ['small-code', 'removed-model']]) {
      const summary = localPackSummary({ ...pack, modelIds }, catalog, ['example-code:3b']);
      expect(summary.valid).toBe(false);
      expect(summary.complete).toBe(false);
    }
  });

  it('refuses duplicate pack IDs and counts their weights once', () => {
    const summary = localPackSummary({ ...pack, modelIds: ['small-code', 'small-code'] }, catalog, []);
    expect(summary.valid).toBe(false);
    expect(summary.complete).toBe(false);
    expect(summary.downloadBytes).toBe(catalog[0]!.downloadBytes);
    expect(summary.models).toHaveLength(1);
    expect(summary.missing).toHaveLength(1);
  });
});

describe('catalog facts and source links', () => {
  it('formats estimates without presenting invalid byte counts as a free download', () => {
    expect(localModelSize(500_000_000)).toBe('500 MB');
    expect(localModelSize(1.9 * gb)).toBe('1.9 GB');
    expect(localModelSize(12 * gb)).toBe('12 GB');
    for (const bytes of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(localModelSize(bytes)).toBe('Size not reported');
  });

  it('permits ordinary HTTPS licence/source references and rejects credentials or executable links', () => {
    expect(safeLocalModelSource('https://example.com/models?tag=3b')).toBe('https://example.com/models?tag=3b');
    for (const source of ['javascript:alert(1)', 'data:text/html,<script></script>', 'file:///etc/passwd', 'http://example.com/model', '/relative/model', 'https://user:password@example.com/model', 'not a URL']) expect(safeLocalModelSource(source)).toBeNull();
  });
});
