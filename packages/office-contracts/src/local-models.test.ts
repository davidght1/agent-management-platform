import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { localModelCatalog, localModelCatalogUpdatedAt, localModelPacks } from './local-models';

describe('bundled local model catalog integrity', () => {
  it('has distinct offline text model choices with reviewable provenance and resource estimates', () => {
    expect(localModelCatalog.length).toBeGreaterThanOrEqual(30);
    expect(new Set(localModelCatalog.map(model => model.id)).size).toBe(localModelCatalog.length);
    expect(new Set(localModelCatalog.map(model => model.tag)).size).toBe(localModelCatalog.length);
    expect(localModelCatalogUpdatedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    for (const model of localModelCatalog) {
      expect(model.tag).toMatch(/^[a-z0-9._-]+:[a-zA-Z0-9._-]+$/);
      expect(model.tag).not.toMatch(/cloud|embed|audio|mlx/i);
      expect(model.textOnly).toBe(true);
      expect(Number.isSafeInteger(model.downloadBytes)).toBe(true);
      expect(model.downloadBytes).toBeGreaterThan(0);
      expect(model.recommendedRamGb).toBeGreaterThanOrEqual(4);
      expect(model.categories.length).toBeGreaterThan(0);
      expect(model.manifestDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(model.licenseDigests?.length).toBeGreaterThan(0);
      for (const digest of model.licenseDigests ?? []) expect(digest).toMatch(/^sha256:[a-f0-9]{64}$/);
      for (const source of [model.sourceUrl, model.licenseUrl]) {
        const url = new URL(source);
        expect(url.protocol).toBe('https:');
        expect(url.hostname).toBe('ollama.com');
        expect(url.username + url.password).toBe('');
      }
      if (model.minimumOllamaVersion) expect(model.minimumOllamaVersion).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it('keeps starter packs resolvable, bounded and under permissive licenses', () => {
    expect(new Set(localModelPacks.map(pack => pack.id)).size).toBe(localModelPacks.length);
    for (const pack of localModelPacks) {
      expect(pack.modelIds.length).toBeGreaterThan(0);
      expect(pack.modelIds.length).toBeLessThanOrEqual(8);
      expect(new Set(pack.modelIds).size).toBe(pack.modelIds.length);
      for (const id of pack.modelIds) {
        const model = localModelCatalog.find(candidate => candidate.id === id);
        expect(model, `Unknown ${id} in ${pack.id}`).toBeDefined();
        expect(['Apache-2.0', 'MIT']).toContain(model!.license);
      }
    }
    // This family tag has research-only terms, unlike its other-size siblings.
    expect(localModelCatalog.some(model => model.tag === 'qwen2.5-coder:3b')).toBe(false);
  });

  it('keeps catalog downloads and license claims tied to the saved registry verification', () => {
    const evidence = JSON.parse(readFileSync(new URL('../../../docs/qa/local-model-catalog-2026-11-11.json', import.meta.url), 'utf8')) as { models: Array<{ tag: string; downloadBytes: number; manifestDigest: string; license: string; verification: { remoteHostPresent: boolean; remoteModelPresent: boolean; nonzeroLocalModelWeightLayerCount: number } }> };
    expect(evidence.models).toHaveLength(localModelCatalog.length);
    for (const model of localModelCatalog) {
      const record = evidence.models.find(entry => entry.tag === model.tag);
      expect(record, `Missing registry evidence for ${model.tag}`).toBeDefined();
      expect(record).toMatchObject({ downloadBytes: model.downloadBytes, manifestDigest: model.manifestDigest, license: model.license });
      expect(record!.verification.remoteHostPresent || record!.verification.remoteModelPresent).toBe(false);
      expect(record!.verification.nonzeroLocalModelWeightLayerCount).toBeGreaterThan(0);
    }
  });
});
