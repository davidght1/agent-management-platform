import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderRunInput } from '../../office-api/src/providers/index.js';
import { createDesktopRuntimes, type DesktopRuntimes, type DesktopRuntimeOptions } from './runtimes.js';
import { ollamaMetadata, ollamaPullProgress, ollamaThinking } from './runtimes/ollama.js';

const services: DesktopRuntimes[] = [], directories: string[] = [];
afterEach(async () => { for (const service of services.splice(0)) await service.dispose(); for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); vi.restoreAllMocks(); });
const json = (value: unknown) => new Response(JSON.stringify(value));
const encoder = new TextEncoder();
const lines = (value: unknown[]) => new Response(value.map(event => JSON.stringify(event)).join('\n') + '\n');
const completion = { capabilities: ['completion'], details: { family: 'ordinary-fixture' } };
function setup(fetcher: typeof fetch, options: Partial<DesktopRuntimeOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ollama-runtime-fixture-')); directories.push(root);
  const service = createDesktopRuntimes({ stateDirectory: join(root, 'runtime'), openExternal: async () => {}, commands: { codex: null, 'claude-code': null }, fetcher, ...options }); services.push(service);
  return { service, root };
}
function run(model: string): ProviderRunInput { return { provider: 'ollama', runtime: 'ollama', model, apiKey: 'desktop:local-fixture-handle', instructions: 'Protocol fixture only.', messages: [{ role: 'user', content: 'Fixture request.' }], requestId: randomUUID() }; }
async function startAndFinish(service: DesktopRuntimes, root: string, input: ProviderRunInput) {
  const projectId = randomUUID(), workerId = randomUUID(); await service.start(input, { projectId, workerId, workDirectory: join(root, projectId, workerId) });
  let result; await vi.waitFor(async () => { result = await service.poll({ ...input, providerSessionId: `desktop_${input.requestId}` }); expect(result.status).not.toBe('running'); }); return result!;
}
function controlledPulls() {
  const calls: Array<{ model: string; push: (event: unknown) => void; finish: () => void }> = [];
  const urls: string[] = [];
  const fetcher: typeof fetch = async (url, options) => {
    const path = new URL(String(url)).pathname; urls.push(path);
    if (path === '/api/tags') return json({ models: [] });
    if (path === '/api/show') return json(completion);
    if (path !== '/api/pull') throw new Error('Unexpected fixture route.');
    const body = JSON.parse(String(options?.body)) as { model: string };
    return new Response(new ReadableStream({ start(controller) {
      calls.push({ model: body.model, push: event => controller.enqueue(encoder.encode(JSON.stringify(event) + '\n')), finish: () => { controller.enqueue(encoder.encode('{"status":"success"}\n')); controller.close(); } });
      options?.signal?.addEventListener('abort', () => { try { controller.error(new Error('Fixture aborted.')); } catch { /* Already closed. */ } }, { once: true });
    } }));
  };
  return { fetcher, calls, urls };
}

describe('Ollama model capability and efficiency boundaries (protocol fixtures)', () => {
  it('uses only injected private loopback endpoints and invalidates catalog caches when the owned endpoint changes', async () => {
    let port = 45_001;
    const { service } = setup(async url => {
      const address = new URL(String(url)); expect(address.hostname).toBe('127.0.0.1');
      if (address.pathname === '/api/tags') return json({ models: [{ name: 'chat', digest: 'same-digest' }] });
      return json(address.port === '45001' ? completion : { capabilities: ['embedding'] });
    }, { getOllamaBaseUrl: () => `http://127.0.0.1:${port}` });
    expect((await service.status()).find(provider => provider.provider === 'ollama')?.models).toEqual(['chat']); port = 45_002;
    expect((await service.status()).find(provider => provider.provider === 'ollama')?.models).toEqual([]);
  });
  it('keeps inference and model-download maintenance guards separate and reports local active work', async () => {
    const fixture = controlledPulls(), beforeStart = vi.fn(async () => { throw new Error('Fixture inference maintenance lock'); }), beforeDownload = vi.fn(async () => {});
    const { service, root } = setup(fixture.fetcher, { beforeOllamaStart: beforeStart, beforeOllamaDownload: beforeDownload });
    expect(service.hasActiveWork()).toBe(false); await service.pullModel('fixture-local'); expect(beforeDownload).toHaveBeenCalledTimes(1); expect(beforeStart).not.toHaveBeenCalled(); expect(service.hasActiveWork()).toBe(true);
    const input = run('fixture-local'), projectId = randomUUID(), workerId = randomUUID(); await expect(service.start(input, { projectId, workerId, workDirectory: join(root, workerId) })).rejects.toThrow('maintenance lock');
    await service.cancelDownload(service.downloads()[0]!.id); await vi.waitFor(() => expect(service.hasActiveWork()).toBe(false)); expect(service.jobInfo(`desktop_${input.requestId}`)).toBeUndefined();
  });
  it('advertises only actual local text completion models and labels unknown old metadata honestly', async () => {
    const capabilities: Record<string, unknown> = { chat: { capabilities: ['completion', 'vision'] }, embeddings: { capabilities: ['embedding'] }, images: { capabilities: ['vision'] }, old: {}, aliasremote: { capabilities: ['completion'], remote_host: 'https://remote.example.test' } };
    const queried: string[] = [];
    const { service } = setup(async (url, options) => {
      if (String(url).endsWith('/api/tags')) return json({ models: [...Object.keys(capabilities).map(name => ({ name })), { name: 'renamed-remote', remote_model: 'cloud-fixture' }] });
      const name = (JSON.parse(String(options?.body)) as { model: string }).model; queried.push(name); return json(capabilities[name]);
    });
    const provider = (await service.status()).find(value => value.provider === 'ollama');
    expect(provider).toMatchObject({ status: 'ready', installed: true, models: ['chat'], installedModels: ['chat', 'embeddings', 'images', 'old'] }); expect(provider?.message).toContain('excluded');
    expect(queried).not.toContain('renamed-remote');
  });
  it('reuses digest metadata and invalidates the cache when the installed digest changes', async () => {
    let digest = 'fixture-a', reads = 0;
    const { service } = setup(async url => {
      if (String(url).endsWith('/api/tags')) return json({ models: [{ name: 'chat', digest }] });
      reads++; return json(completion);
    });
    const timestamp = Date.now(), now = vi.spyOn(Date, 'now').mockReturnValue(timestamp);
    await service.status(); expect(reads).toBe(1);
    now.mockReturnValue(timestamp + 5_000); await service.status(); expect(reads).toBe(1);
    digest = 'fixture-b'; now.mockReturnValue(timestamp + 10_000); await service.status(); expect(reads).toBe(2);
  });
  it('bounds all metadata probes to three concurrent requests and coalesces simultaneous discoveries', async () => {
    let active = 0, maximum = 0, reads = 0;
    const { service } = setup(async url => {
      if (String(url).endsWith('/api/tags')) return json({ models: Array.from({ length: 10 }, (_value, index) => ({ name: `chat-${index}`, digest: `fixture-${index}` })) });
      active++; reads++; maximum = Math.max(maximum, active); await new Promise(done => setTimeout(done, 5)); active--; return json(completion);
    });
    await Promise.all([service.status(), service.status()]); expect(reads).toBe(10); expect(maximum).toBe(3);
  });
  it.each([
    { metadata: completion, expected: undefined },
    { metadata: { capabilities: ['completion', 'thinking'], details: { family: 'qwen3' } }, expected: false },
    { metadata: { capabilities: ['completion', 'thinking'], details: { family: 'gptoss' } }, expected: 'low' },
    { metadata: { capabilities: ['completion', 'thinking'], details: { family: 'unknown-reasoner' } }, expected: undefined },
    { metadata: { capabilities: ['completion', 'thinking'], details: { family: 'qwen3' }, thinking: { values: ['high'] } }, expected: undefined },
  ])('chooses only metadata-supported thinking controls: %j', async ({ metadata, expected }) => {
    let chat: Record<string, unknown> | undefined;
    const { service, root } = setup(async (url, options) => {
      if (String(url).endsWith('/api/tags')) return json({ models: [{ name: 'fixture-chat' }] });
      if (String(url).endsWith('/api/show')) return json(metadata);
      chat = JSON.parse(String(options?.body)) as Record<string, unknown>; return lines([{ message: { content: 'Visible fixture.' }, done: true }]);
    });
    expect(await startAndFinish(service, root, run('fixture-chat'))).toMatchObject({ status: 'completed' });
    expect(chat?.think).toBe(expected);
    expect(chat).not.toHaveProperty('tools'); expect(chat).not.toHaveProperty('images');
  });
  it('fails a completed reasoning-only response that contains no visible answer', async () => {
    const { service, root } = setup(async url => {
      if (String(url).endsWith('/api/tags')) return json({ models: [{ name: 'fixture-chat' }] });
      if (String(url).endsWith('/api/show')) return json(completion);
      return lines([{ message: { thinking: 'Unshown fixture thought.' }, done: true }]);
    });
    expect(await startAndFinish(service, root, run('fixture-chat'))).toMatchObject({ status: 'failed', output: '', error: expect.stringContaining('without a visible answer') });
  });
  it('retains a long document prefix and marks saved-output/token exhaustion without inventing product verification', async () => {
    const source = '<!doctype html>' + 'ש🙂'.repeat(30_000);
    const { service, root } = setup(async url => {
      if (String(url).endsWith('/api/tags')) return json({ models: [{ name: 'fixture-chat' }] });
      if (String(url).endsWith('/api/show')) return json(completion);
      return lines([{ message: { content: source } }, { done: true, done_reason: 'length' }]);
    });
    const result = await startAndFinish(service, root, run('fixture-chat'));
    expect(result.status).toBe('completed'); expect(result.error).toMatch(/^Output incomplete:.*token limit/);
    expect(result.output.startsWith('<!doctype html>')).toBe(true);
    expect(result.output).toContain('[Output incomplete:');
    expect(new TextEncoder().encode(result.output).length).toBeLessThanOrEqual(80_000);
  });
  it('requests a bounded explicit context and refuses an oversized request without sending chat', async () => {
    let context = 0, chats = 0;
    const { service, root } = setup(async (url, options) => {
      if (String(url).endsWith('/api/tags')) return json({ models: [{ name: 'fixture-chat' }] });
      if (String(url).endsWith('/api/show')) return json({ ...completion, model_info: { 'fixture.context_length': 8_192 } });
      chats++; context = JSON.parse(String(options?.body)).options.num_ctx;
      return lines([{ message: { content: 'READY' }, done: true, done_reason: 'stop' }]);
    });
    expect(await startAndFinish(service, root, run('fixture-chat'))).toMatchObject({ status: 'completed', error: null });
    expect(context).toBe(8_192);
    const input = { ...run('fixture-chat'), instructions: 'required'.repeat(5_000) };
    expect(await startAndFinish(service, root, input)).toMatchObject({ status: 'failed', error: expect.stringContaining('No prompt was sent') });
    expect(chats).toBe(1);
  });
  it('marks a short token-limited answer incomplete even when it fits the saved-output bound', async () => {
    const { service, root } = setup(async url => {
      if (String(url).endsWith('/api/tags')) return json({ models: [{ name: 'fixture-chat' }] });
      if (String(url).endsWith('/api/show')) return json(completion);
      return lines([{ message: { content: '<!doctype html><html><body>Partial' }, done: true, done_reason: 'length' }]);
    });
    expect(await startAndFinish(service, root, run('fixture-chat'))).toMatchObject({ status: 'completed', output: '<!doctype html><html><body>Partial', error: expect.stringContaining('output token limit') });
  });
  it('rechecks the selected metadata before chat even when a cached catalog previously allowed it', async () => {
    let shows = 0, chats = 0;
    const { service, root } = setup(async url => {
      if (String(url).endsWith('/api/tags')) return json({ models: [{ name: 'fixture-chat', digest: 'fixture-a' }] });
      if (String(url).endsWith('/api/show')) { shows++; return json(shows === 1 ? completion : { ...completion, remote_host: 'https://remote.example.test' }); }
      chats++; return lines([]);
    });
    await service.status(); expect(await startAndFinish(service, root, run('fixture-chat'))).toMatchObject({ status: 'failed', output: '' }); expect(chats).toBe(0);
  });
  it('projects only supported thinking values and keeps per-digest byte totals without double counting', () => {
    expect(ollamaThinking(ollamaMetadata({ capabilities: ['completion'], details: { family: 'qwen3' } }))).toEqual({});
    const progress = ollamaPullProgress();
    progress({ digest: 'a', completed: 20, total: 100 });
    expect(progress({ digest: 'a', completed: 40, total: 100 })).toEqual({ completed: 40, total: 100 });
    expect(progress({ digest: 'b', completed: 10, total: 50 })).toEqual({ completed: 50, total: 150 });
    expect(progress({ status: 'verifying' })).toEqual({ completed: 50, total: 150 });
    expect(progress({ digest: 'b', completed: -1, total: Number.NaN })).toEqual({ completed: 50, total: 150 });
  });
});

describe('Ollama bounded sequential downloads (protocol fixtures, no weights downloaded)', () => {
  it('keeps maintenance non-idle until a cancelled abort-insensitive pull actually tears down', async () => {
    let release: (() => void) | undefined, aborted = false;
    const { service } = setup(async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path === '/api/tags') return json({ models: [] });
      if (path !== '/api/pull') throw new Error('This controlled cancelled-pull fixture does not perform other operations.');
      return new Response(new ReadableStream({ start(controller) {
        let closed = false;
        controller.enqueue(encoder.encode('{"status":"pulling controlled layer","digest":"fixture","completed":12,"total":100}\n'));
        // Deliberately retain the body after abort to expose the actual teardown
        // boundary; no provider, registry or model weights are involved.
        options?.signal?.addEventListener('abort', () => { aborted = true; }, { once: true });
        release = () => { if (!closed) { closed = true; controller.close(); } };
      } }));
    });
    try {
      const download = await service.pullModel('fixture-held-pull');
      await vi.waitFor(() => { expect(release).toBeTypeOf('function'); expect(service.downloads()[0]?.completed).toBe(12); });
      await service.cancelDownload(download.id);
      expect(aborted).toBe(true); expect(service.downloads()[0]).toMatchObject({ status: 'cancelled', completed: 12, total: 100 });
      expect(service.hasActiveWork()).toBe(true);
      release!(); await vi.waitFor(() => expect(service.hasActiveWork()).toBe(false));
      expect(service.downloads()[0]).toMatchObject({ status: 'cancelled', completed: 12, total: 100 });
    } finally { release?.(); }
  });
  it('finishes known byte progress only after native success and verified local metadata despite an omitted final layer count', async () => {
    const fixture = controlledPulls();
    let showRequested = false, releaseShow: (response: Response) => void = () => {};
    const verified = new Promise<Response>(resolve => { releaseShow = resolve; });
    const { service } = setup(async (input, options) => {
      if (new URL(String(input)).pathname === '/api/show') { showRequested = true; return verified; }
      return fixture.fetcher(input, options);
    });
    await service.pullModel('fixture-local:small'); await vi.waitFor(() => expect(fixture.calls).toHaveLength(1));
    fixture.calls[0]!.push({ digest: 'weights', completed: 3_321_714_797, total: 3_324_173_934 });
    fixture.calls[0]!.finish(); await vi.waitFor(() => expect(showRequested).toBe(true));
    expect(service.downloads()[0]).toMatchObject({ status: 'downloading', completed: 3_321_714_797, total: 3_324_173_934 });
    releaseShow(json(completion));
    await vi.waitFor(() => expect(service.downloads()[0]).toMatchObject({ status: 'completed', completed: 3_324_173_934, total: 3_324_173_934 }));
  });
  it('preserves unknown zero totals instead of inventing a byte count after success', async () => {
    const fixture = controlledPulls(), { service } = setup(fixture.fetcher);
    await service.pullModel('fixture-local:small'); await vi.waitFor(() => expect(fixture.calls).toHaveLength(1));
    fixture.calls[0]!.push({ digest: 'unknown-total', completed: 17 }); fixture.calls[0]!.finish();
    await vi.waitFor(() => expect(service.downloads()[0]).toMatchObject({ status: 'completed', completed: 17, total: 0 }));
  });
  it('keeps partial counters when native success is followed by rejected remote metadata', async () => {
    const fixture = controlledPulls(), { service } = setup(async (input, options) => new URL(String(input)).pathname === '/api/show' ? json({ ...completion, remote_host: 'https://remote.example.test' }) : fixture.fetcher(input, options));
    await service.pullModel('fixture-local:small'); await vi.waitFor(() => expect(fixture.calls).toHaveLength(1));
    fixture.calls[0]!.push({ digest: 'weights', completed: 12, total: 100 }); fixture.calls[0]!.finish();
    await vi.waitFor(() => expect(service.downloads()[0]).toMatchObject({ status: 'failed', completed: 12, total: 100 }));
  });
  it('preserves actual partial progress on cancellation', async () => {
    const fixture = controlledPulls(), { service } = setup(fixture.fetcher);
    await service.pullModel('fixture-local:small'); await vi.waitFor(() => expect(fixture.calls).toHaveLength(1));
    fixture.calls[0]!.push({ digest: 'weights', completed: 12, total: 100 });
    await vi.waitFor(() => expect(service.downloads()[0]?.completed).toBe(12));
    await service.cancelDownload(service.downloads()[0]!.id);
    expect(service.downloads()[0]).toMatchObject({ status: 'cancelled', completed: 12, total: 100 });
  });
  it('downloads a batch one at a time, aggregates actual layer counters and preserves model storage', async () => {
    const fixture = controlledPulls(), { service } = setup(fixture.fetcher);
    const batch = await service.pullModels(['first', 'second']);
    expect(batch).toMatchObject([{ status: 'downloading' }, { status: 'queued' }]);
    await vi.waitFor(() => expect(fixture.calls).toHaveLength(1));
    fixture.calls[0]!.push({ digest: 'a', completed: 20, total: 100 }); fixture.calls[0]!.push({ digest: 'a', completed: 40, total: 100 }); fixture.calls[0]!.push({ digest: 'b', completed: 10, total: 50 });
    await vi.waitFor(() => expect(service.downloads()[0]).toMatchObject({ completed: 50, total: 150 }));
    expect(fixture.calls).toHaveLength(1); fixture.calls[0]!.finish();
    await vi.waitFor(() => expect(fixture.calls).toHaveLength(2)); expect(service.downloads()[0]?.status).toBe('completed');
    fixture.calls[1]!.finish(); await vi.waitFor(() => expect(service.downloads()[1]?.status).toBe('completed'));
    expect(fixture.urls.every(url => ['/api/tags', '/api/show', '/api/pull'].includes(url))).toBe(true);
  });
  it('deduplicates active pulls, validates batches atomically and enforces the global queue bound', async () => {
    const fixture = controlledPulls(), { service } = setup(fixture.fetcher);
    for (const batch of [['valid', 'bad-cloud'], ['same', 'same'], Array.from({ length: 9 }, (_value, index) => `model-${index}`)]) await expect(service.pullModels(batch)).rejects.toThrow();
    expect(service.downloads()).toEqual([]);
    const original = await service.pullModel('first'); expect((await service.pullModel('first')).id).toBe(original.id);
    await service.pullModels(Array.from({ length: 7 }, (_value, index) => `extra-${index}`));
    await expect(service.pullModel('ninth')).rejects.toThrow('Eight model downloads'); expect(service.downloads()).toHaveLength(8);
  });
  it('cancels queued and active downloads, starts the next entry and never deletes installed or partial weights', async () => {
    const fixture = controlledPulls(), { service } = setup(fixture.fetcher);
    const batch = await service.pullModels(['first', 'second', 'third']); await vi.waitFor(() => expect(fixture.calls).toHaveLength(1));
    await service.cancelDownload(batch[1]!.id); await service.cancelDownload(batch[0]!.id); await service.cancelDownload(batch[0]!.id);
    await vi.waitFor(() => expect(fixture.calls).toHaveLength(2)); expect(fixture.calls.map(call => call.model)).toEqual(['first', 'third']);
    fixture.calls[1]!.finish(); await vi.waitFor(() => expect(service.downloads()[2]?.status).toBe('completed'));
    expect(service.downloads().map(download => download.status)).toEqual(['cancelled', 'cancelled', 'completed']);
    await expect(service.cancelDownload(batch[2]!.id)).rejects.toThrow('finished download');
    expect(fixture.urls).not.toContain('/api/delete');
  });
  it('does not block the queue behind a failed or remote-backed model pull', async () => {
    const fixture = controlledPulls(), { service } = setup(fixture.fetcher);
    await service.pullModels(['first', 'second']); await vi.waitFor(() => expect(fixture.calls).toHaveLength(1));
    fixture.calls[0]!.push({ error: 'private raw fixture error' });
    await vi.waitFor(() => expect(fixture.calls).toHaveLength(2));
    expect(service.downloads()[0]).toMatchObject({ status: 'failed', message: expect.not.stringContaining('private raw fixture error') });
    fixture.calls[1]!.push({ remote_host: 'https://remote.example.test' });
    await vi.waitFor(() => expect(service.downloads()[1]?.status).toBe('failed'));
  });
  it('marks queued and active downloads cancelled when the desktop closes', async () => {
    const fixture = controlledPulls(), { service } = setup(fixture.fetcher);
    await service.pullModels(['first', 'second']); await vi.waitFor(() => expect(fixture.calls).toHaveLength(1)); await service.dispose();
    expect(service.downloads().every(download => download.status === 'cancelled')).toBe(true); expect(fixture.calls).toHaveLength(1);
    await expect(service.pullModel('after-close')).rejects.toThrow('shutting down');
  });
});
