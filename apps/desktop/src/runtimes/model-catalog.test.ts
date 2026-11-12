import { describe, expect, it, vi } from 'vitest';
import {
  NATIVE_MODEL_IDS_BYTES,
  NATIVE_MODEL_LIMIT,
  boundedNativeCatalog,
  collectNativeModels,
  isLocalModelIdentifier,
  isNativeModelIdentifier,
  listCodexModels,
} from './model-catalog.js';

describe('native model identifiers and bounded catalog projection', () => {
  it('accepts native identifiers and installed namespaces without treating them as URLs', () => {
    for (const id of ['gpt-fixture', 'namespace/model:small', 'hf.co/organization/model-GGUF:Q4_K_M', 'model+preview', 'a'.repeat(200)]) {
      expect(isNativeModelIdentifier(id), id).toBe(true);
      expect(isLocalModelIdentifier(id), id).toBe(true);
    }
    for (const id of ['', ' a-model', 'a model', 'שלום', 'a'.repeat(201), 'https://example.test/model', 'file:///tmp/model', '/absolute/model', 'namespace//model', 'namespace/./model', 'namespace/../model', 'namespace/model/', 'model?token=fixture', 'model#fixture', 'folder\\model', null, 42]) {
      expect(isNativeModelIdentifier(id), String(id)).toBe(false);
      expect(isLocalModelIdentifier(id), String(id)).toBe(false);
    }
    for (const id of ['model:cloud', 'namespace/cloud/model', 'model-cloud:latest']) {
      expect(isNativeModelIdentifier(id), id).toBe(true);
      expect(isLocalModelIdentifier(id), id).toBe(false);
    }
  });

  it('deduplicates visible IDs and carries only provider-supplied bounded labels', () => {
    const result = collectNativeModels([
      { id: 'protocol-id', model: 'native-model', displayName: 'Native display', description: 'Provider description.', isDefault: true, hidden: false, unrelated: 'not projected' },
      { model: 'native-model', displayName: 'Duplicate must not overwrite the first label' },
      { model: 'hidden-model', hidden: true, displayName: 'Not advertised' },
      'plain-model',
      { id: 'id-only', displayName: 'x'.repeat(500), description: 'y'.repeat(1500), isDefault: false },
      { model: 'metadata-types', displayName: 9, description: { private: true }, isDefault: 'yes' },
    ]);
    expect(result.models).toEqual(['native-model', 'plain-model', 'id-only', 'metadata-types']);
    expect(result.incomplete).toBe(false);
    expect(result.modelDescriptors.find(model => model.id === 'native-model')).toEqual({ id: 'native-model', displayName: 'Native display', description: 'Provider description.', isDefault: true });
    const bounded = result.modelDescriptors.find(model => model.id === 'id-only');
    expect(bounded?.displayName).toHaveLength(160);
    expect(bounded?.description).toHaveLength(600);
    expect(bounded?.isDefault).toBe(false);
    for (const descriptor of result.modelDescriptors) expect(Object.keys(descriptor).every(key => ['id', 'displayName', 'description', 'isDefault'].includes(key))).toBe(true);
    expect(result.modelDescriptors.find(model => model.id === 'plain-model') ?? {}).not.toHaveProperty('displayName');
    expect(result.modelDescriptors.find(model => model.id === 'metadata-types') ?? {}).not.toHaveProperty('isDefault');
  });

  it('marks rejected identifiers as incomplete while preserving valid provider choices', () => {
    const result = collectNativeModels(['valid-before', { model: 'https://example.test/model' }, { id: 'valid-after' }, null, { model: 'bad model' }]);
    expect(result.models).toEqual(['valid-before', 'valid-after']);
    expect(result.incomplete).toBe(true);
    expect(result.modelDescriptors.every(descriptor => result.models.includes(descriptor.id))).toBe(true);
  });

  it('retains all 1000 short IDs and signals the count bound instead of silently losing a 1001st model', () => {
    const values = Array.from({ length: NATIVE_MODEL_LIMIT + 1 }, (_value, index) => `model-${index}`);
    const exact = collectNativeModels(values.slice(0, NATIVE_MODEL_LIMIT));
    expect(exact.models).toEqual(values.slice(0, NATIVE_MODEL_LIMIT));
    expect(exact.incomplete).toBe(false);
    const bounded = collectNativeModels(values);
    expect(bounded.models).toEqual(values.slice(0, NATIVE_MODEL_LIMIT));
    expect(bounded.incomplete).toBe(true);
  });

  it('enforces the 60 KiB serialized-ID budget independently of the model count', () => {
    const values = Array.from({ length: NATIVE_MODEL_LIMIT }, (_value, index) => `model-${String(index).padStart(4, '0')}-${'a'.repeat(188)}`);
    const result = collectNativeModels(values);
    expect(result.models.length).toBeGreaterThan(200);
    expect(result.models.length).toBeLessThan(NATIVE_MODEL_LIMIT);
    expect(result.models).toEqual(values.slice(0, result.models.length));
    expect(Buffer.byteLength(JSON.stringify(result.models), 'utf8')).toBeLessThanOrEqual(NATIVE_MODEL_IDS_BYTES);
    expect(Buffer.byteLength(JSON.stringify([...result.models, values[result.models.length]]), 'utf8')).toBeGreaterThan(NATIVE_MODEL_IDS_BYTES);
    expect(result.incomplete).toBe(true);
  });

  it.each(['stale', 'unavailable'] as const)('retains %s discovery state when a persistence projection filters invalid identifiers', status => {
    const catalog = { status, checkedAt: '2026-11-12T10:00:00.000Z', incomplete: false, message: 'Provider metadata has not been refreshed.' };
    const result = boundedNativeCatalog(['valid-model', 'https://example.test/invalid'], [{ id: 'valid-model', displayName: 'Provider label', description: 'Provider\ntext.' }], catalog);
    expect(result.models).toEqual(['valid-model']);
    expect(result.incomplete).toBe(true);
    expect(result.modelCatalog).toEqual({ ...catalog, incomplete: true });
    expect(result.modelDescriptors).toEqual([{ id: 'valid-model', displayName: 'Provider label', description: 'Provider text.' }]);
  });
});

describe('Codex native model/list pagination (controlled protocol fixtures)', () => {
  it('loads more than the first page using exact nextCursor and native-visible parameters', async () => {
    const values = Array.from({ length: 237 }, (_value, index) => ({ model: `native-${index}`, displayName: `Native ${index}`, isDefault: index === 0 }));
    const request = vi.fn(async (params: { limit: 100; includeHidden: false; cursor?: string }) => {
      const start = params.cursor === undefined ? 0 : Number(params.cursor.slice('page-'.length));
      return { data: values.slice(start, start + 100), nextCursor: start + 100 < values.length ? `page-${start + 100}` : null };
    });
    const result = await listCodexModels(request);
    expect(result.models).toEqual(values.map(model => model.model));
    expect(result.incomplete).toBe(false);
    expect(request.mock.calls.map(([params]) => params)).toEqual([
      { limit: 100, includeHidden: false },
      { limit: 100, includeHidden: false, cursor: 'page-100' },
      { limit: 100, includeHidden: false, cursor: 'page-200' },
    ]);
    expect(result.modelDescriptors[0]).toMatchObject({ id: 'native-0', displayName: 'Native 0', isDefault: true });
  });

  it('stops repeated cursors with a visible incomplete result and retains valid models', async () => {
    let page = 0;
    const request = vi.fn(async () => ({ data: [{ model: `native-${page++}` }], nextCursor: 'same-cursor' }));
    const result = await listCodexModels(request);
    expect(request).toHaveBeenCalledTimes(2);
    expect(result.models).toEqual(['native-0', 'native-1']);
    expect(result.incomplete).toBe(true);
  });

  it.each([
    { name: 'number', response: { data: [{ model: 'first' }], nextCursor: 42 } },
    { name: 'object', response: { data: [{ model: 'first' }], nextCursor: {} } },
    { name: 'empty string', response: { data: [{ model: 'first' }], nextCursor: '' } },
    { name: 'oversized string', response: { data: [{ model: 'first' }], nextCursor: 'x'.repeat(20_000) } },
  ])('bounds an invalid $name cursor without issuing a follow-up request', async ({ response }) => {
    const request = vi.fn(async () => response);
    const result = await listCodexModels(request);
    expect(result.models).toEqual(['first']);
    expect(result.incomplete).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('preserves previous pages when a later response has an invalid data shape', async () => {
    const request = vi.fn().mockResolvedValueOnce({ data: [{ model: 'valid-first-page' }], nextCursor: 'second' }).mockResolvedValueOnce({ data: { invalid: true }, nextCursor: null });
    const result = await listCodexModels(request);
    expect(result.models).toEqual(['valid-first-page']);
    expect(result.incomplete).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('continues pagination after rejecting a malformed row and keeps later valid choices with incomplete status', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({ data: [{ model: 'valid-first-page' }, { model: 'invalid model identifier' }], nextCursor: 'second' })
      .mockResolvedValueOnce({ data: [{ model: 'valid-second-page' }], nextCursor: null });
    const result = await listCodexModels(request);
    expect(result.models).toEqual(['valid-first-page', 'valid-second-page']);
    expect(result.incomplete).toBe(true);
    expect(request.mock.calls.map(([params]) => params)).toEqual([
      { limit: 100, includeHidden: false },
      { limit: 100, includeHidden: false, cursor: 'second' },
    ]);
  });

  it('bounds a perpetually advancing empty cursor stream instead of looping indefinitely', async () => {
    let page = 0;
    const request = vi.fn(async () => ({ data: [], nextCursor: `cursor-${page++}` }));
    const result = await listCodexModels(request);
    expect(request).toHaveBeenCalledTimes(100);
    expect(result.models).toEqual([]);
    expect(result.incomplete).toBe(true);
  });

  it('stops at the aggregate model limit and surfaces additional native pages as incomplete', async () => {
    let page = 0;
    const request = vi.fn(async () => {
      const start = page++ * 100;
      return { data: Array.from({ length: 100 }, (_value, index) => ({ model: `model-${start + index}` })), nextCursor: `next-${page}` };
    });
    const result = await listCodexModels(request);
    expect(result.models).toHaveLength(NATIVE_MODEL_LIMIT);
    expect(result.models[0]).toBe('model-0');
    expect(result.models.at(-1)).toBe('model-999');
    expect(result.incomplete).toBe(true);
    expect(request.mock.calls.length).toBeLessThanOrEqual(11);
  });

  it('rejects a transient request failure for the account-aware caller to handle as stale', async () => {
    const failure = new Error('Controlled model/list transport failure');
    const request = vi.fn().mockResolvedValueOnce({ data: [{ model: 'first-page' }], nextCursor: 'second' }).mockRejectedValueOnce(failure);
    await expect(listCodexModels(request)).rejects.toBe(failure);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('times out the aggregate discovery without killing a pending request or continuing to another page', async () => {
    vi.useFakeTimers();
    try {
      let resolveSecond: (value: unknown) => void = () => {};
      const pendingSecond = new Promise<unknown>(resolve => { resolveSecond = resolve; });
      const request = vi.fn()
        .mockResolvedValueOnce({ data: [{ model: 'valid-first-page' }], nextCursor: 'second' })
        .mockImplementationOnce(() => pendingSecond);
      const discovery = listCodexModels(request, { timeoutMs: 20 });
      const timedOut = expect(discovery).rejects.toThrow(/timed out/i);
      await vi.advanceTimersByTimeAsync(20);
      await timedOut;
      expect(request).toHaveBeenCalledTimes(2);
      resolveSecond({ data: [{ model: 'late-second-page' }], nextCursor: 'third' });
      await vi.advanceTimersByTimeAsync(100);
      expect(request).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
});
