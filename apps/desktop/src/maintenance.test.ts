import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localModelCatalog, type DesktopModelDownload, type DesktopOllamaEngineStatus } from '@amp/office-contracts';
import type { ProviderRunInput } from '../../office-api/src/providers/index.js';
import { createDesktopMaintenance, type DesktopMaintenance } from './maintenance.js';
import { createDesktopRuntimes, type DesktopRuntimes } from './runtimes.js';

const directories: string[] = [], controllers: DesktopMaintenance[] = [], runtimeServices: DesktopRuntimes[] = [];
afterEach(async () => {
  for (const controller of controllers.splice(0)) await controller.dispose();
  for (const runtime of runtimeServices.splice(0)) await runtime.dispose();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
  vi.useRealTimers(); vi.restoreAllMocks();
});
const tags = localModelCatalog.slice(0, 10).map(model => model.tag);
const first = tags[0]!;
const sha256 = (value: string) => 'sha256:' + createHash('sha256').update(value).digest('hex');
const oldDigest = 'sha256:' + 'a'.repeat(64);
const json = (value: unknown) => new Response(JSON.stringify(value));
const localBaseUrl = 'http://127.0.0.1:11434';
const registryHost = 'https://registry.ollama.ai';
const metadata = { capabilities: ['completion'], details: { family: 'fixture-only' } };
const hour = 60 * 60_000;

function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), 'office-maintenance-fixture-'));
  directories.push(directory); return directory;
}
function engineFixture(initial: Partial<DesktopOllamaEngineStatus> = {}) {
  const state: DesktopOllamaEngineStatus = { supported: true, mode: 'external', status: 'ready', installedVersion: '0.40.16', message: 'Protocol fixture only.', ...initial };
  let applying = false;
  return {
    state,
    status: () => structuredClone(state), baseUrl: () => localBaseUrl,
    check: vi.fn(async () => {}), install: vi.fn(async () => {}), start: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
    applying: () => applying, setApplying: (value: boolean) => { applying = value; },
  };
}
function registryFixture(installedTags: string[] = [first]) {
  const state = {
    installed: new Map(installedTags.map(model => [model, { name: model, digest: oldDigest }])),
    loaded: false, offline: false, manifestChecksumMismatch: false, corruptConfig: false,
    remoteManifest: false, remoteConfig: false, changedLicense: false,
    configRedirect: false, invalidRedirect: false, installedRemote: false,
  };
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const config = () => JSON.stringify(state.remoteConfig ? { remote_host: 'https://remote.example.test', remote_model: 'fixture' } : { model_format: 'gguf', model_family: 'fixture' });
  function manifest(model: string) {
    const licenseDigests = localModelCatalog.find(entry => entry.tag === model)?.licenseDigests ?? [];
    return JSON.stringify({
      schemaVersion: 2,
      config: { mediaType: 'application/vnd.docker.container.image.v1+json', digest: sha256(config()), size: Buffer.byteLength(config()) },
      layers: [
        { mediaType: 'application/vnd.ollama.image.model', digest: 'sha256:' + 'b'.repeat(64), size: 1024 },
        ...licenseDigests.map(digest => ({ mediaType: 'application/vnd.ollama.image.license', digest: state.changedLicense ? 'sha256:' + 'c'.repeat(64) : digest, size: 123 })),
      ],
      ...(state.remoteManifest ? { remote_host: 'https://remote.example.test' } : {}),
    });
  }
  function configRedirectUrl() {
    const digest = sha256(config()).slice('sha256:'.length);
    return `https://dd20bb891979d25aebc8bec07b2b3bbc.r2.cloudflarestorage.com/ollama/docker/registry/v2/blobs/sha256/${digest.slice(0, 2)}/${digest}/data`;
  }
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input)); requests.push({ url: url.href, ...(init ? { init } : {}) });
    if (url.origin === localBaseUrl) {
      if (url.pathname === '/api/tags') return json({ models: [...state.installed.values()] });
      if (url.pathname === '/api/show') return json({ ...metadata, ...(state.installedRemote ? { remote_host: 'https://remote.example.test' } : {}) });
      if (url.pathname === '/api/ps') return json({ models: state.loaded ? [{ name: first }] : [] });
      throw new Error('Unexpected local fixture request.');
    }
    if (state.offline) throw new Error('Offline protocol fixture; no model weights requested.');
    if (url.origin === registryHost) {
      const match = /^\/v2\/library\/([^/]+)\/manifests\/([^/]+)$/.exec(url.pathname);
      if (match) {
        const body = manifest(`${decodeURIComponent(match[1]!)}:${decodeURIComponent(match[2]!)}`);
        return new Response(body, { headers: { 'docker-content-digest': state.manifestChecksumMismatch ? oldDigest : sha256(body) } });
      }
      if (url.pathname.includes('/blobs/')) {
        if (state.configRedirect) return new Response(null, { status: 307, headers: { location: state.invalidRedirect ? 'https://untrusted.example.test/blob' : configRedirectUrl() } });
        return new Response(state.corruptConfig ? 'tampered-config' : config());
      }
    }
    if (url.href === configRedirectUrl()) return new Response(state.corruptConfig ? 'tampered-config' : config());
    throw new Error('Unexpected public fixture request.');
  };
  return { state, requests, fetcher, manifest, configRedirectUrl };
}
function setup(options: { registry?: ReturnType<typeof registryFixture>; engine?: ReturnType<typeof engineFixture>; directory?: string; now?: () => number; idle?: boolean } = {}) {
  const registry = options.registry ?? registryFixture(), engine = options.engine ?? engineFixture();
  const directory = options.directory ?? temporaryDirectory(), state = { idle: options.idle ?? false };
  const downloads: DesktopModelDownload[] = [];
  const runtimes = {
    downloads: () => structuredClone(downloads),
    pullModels: vi.fn(async (models: string[]) => {
      const added: DesktopModelDownload[] = models.map(model => ({ id: randomUUID(), model, status: 'queued', completed: 0, total: 0, message: 'Fixture queue, no weights downloaded.' }));
      downloads.push(...added); return structuredClone(added);
    }),
  };
  const maintenance = createDesktopMaintenance({ directory, engine, runtimes, isIdle: () => state.idle, fetcher: registry.fetcher, ...(options.now ? { now: options.now } : {}) });
  controllers.push(maintenance);
  return { maintenance, directory, registry, engine, runtimes, downloads, state };
}

describe('desktop selected-model maintenance (metadata protocol fixtures, no weights)', () => {
  it('checks the engine without contacting a missing model service on a fresh untracked profile', async () => {
    const engine = engineFixture({ mode: 'external', status: 'not-installed', installedVersion: undefined });
    const fetcher = vi.fn(async () => { throw new Error('Ollama is not installed in this fresh-profile fixture.'); });
    const runtimes = { downloads: () => [], pullModels: vi.fn(async () => []) };
    const maintenance = createDesktopMaintenance({ directory: temporaryDirectory(), engine, runtimes, isIdle: () => true, fetcher });
    controllers.push(maintenance);
    const result = await maintenance.check();
    expect(engine.check).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
    expect(result.settings.trackedModels).toEqual([]);
    expect(result.models).toEqual([]);
    expect(result.error).toBeUndefined();
    expect(result.checking).toBe(false);
    expect(engine.install).not.toHaveBeenCalled();
    expect(runtimes.pullModels).not.toHaveBeenCalled();
  });

  it('persists explicit policies and exact tracked tags atomically across restart without installing anything', async () => {
    const firstLaunch = setup();
    expect(firstLaunch.maintenance.status().settings).toEqual({ autoCheck: true, autoRuntimeUpdates: true, autoModelUpdates: true, trackedModels: [] });
    expect(firstLaunch.engine.install).not.toHaveBeenCalled(); expect(firstLaunch.runtimes.pullModels).not.toHaveBeenCalled();
    await firstLaunch.maintenance.trackModels([first], true);
    firstLaunch.maintenance.updateSettings({ autoCheck: false, autoRuntimeUpdates: false, autoModelUpdates: false });
    const saved = readFileSync(join(firstLaunch.directory, 'maintenance.json'), 'utf8');
    expect(readdirSync(firstLaunch.directory)).toEqual(['maintenance.json']);
    await firstLaunch.maintenance.dispose();
    const reopened = setup({ directory: firstLaunch.directory });
    expect(reopened.maintenance.status().settings).toEqual({ autoCheck: false, autoRuntimeUpdates: false, autoModelUpdates: false, trackedModels: [first] });
    expect(readFileSync(join(firstLaunch.directory, 'maintenance.json'), 'utf8')).toBe(saved);
    expect(reopened.runtimes.pullModels).not.toHaveBeenCalled();
    await reopened.maintenance.trackModels([first], false);
    expect(setup({ directory: firstLaunch.directory }).maintenance.status().settings.trackedModels).toEqual([]);
  });

  it('preserves malformed settings and rejects unsupported policy fields without overwriting valid preferences', () => {
    const directory = temporaryDirectory(), path = join(directory, 'maintenance.json');
    writeFileSync(path, '{"version":1,"settings":{"invalid":true}}');
    expect(() => setup({ directory })).toThrow('Existing settings have not been replaced');
    expect(readFileSync(path, 'utf8')).toBe('{"version":1,"settings":{"invalid":true}}');
    const fixture = setup();
    const before = readFileSync(join(fixture.directory, 'maintenance.json'), 'utf8');
    expect(() => fixture.maintenance.updateSettings({ trackedModels: [first] } as Parameters<DesktopMaintenance['updateSettings']>[0])).toThrow();
    expect(readFileSync(join(fixture.directory, 'maintenance.json'), 'utf8')).toBe(before);
  });

  it('tracks only exact curated installed local tags and supports stopping tracking after removal', async () => {
    const { maintenance, registry } = setup();
    for (const selection of [['unreviewed:latest'], [tags[1]!], [first, first], []]) await expect(maintenance.trackModels(selection, true)).rejects.toThrow();
    registry.state.installedRemote = true;
    await expect(maintenance.trackModels([first], true)).rejects.toThrow('remote');
    registry.state.installedRemote = false;
    await maintenance.trackModels([first], true); registry.state.installed.clear();
    await maintenance.trackModels([first], false);
    expect(maintenance.status().settings.trackedModels).toEqual([]);
    expect(maintenance.status().models).toEqual([]);
  });

  it('does not install missing tracked tags or a managed engine for the first time', async () => {
    const registry = registryFixture([]), engine = engineFixture({ mode: 'managed', status: 'not-installed', installedVersion: undefined, latestVersion: '1.2.3' });
    const missingEngine = setup({ registry, engine, idle: true });
    await missingEngine.maintenance.check(); expect(engine.install).not.toHaveBeenCalled();
    const missingModel = setup({ registry, idle: true });
    await missingModel.maintenance.trackModels([first], true, 'download');
    expect((await missingModel.maintenance.check()).models).toMatchObject([{ model: first, state: 'not-installed' }]);
    expect(missingModel.runtimes.pullModels).not.toHaveBeenCalled();
    expect(registry.requests.some(request => request.url.includes('/manifests/'))).toBe(false);
  });

  it('compares actual manifest bytes with the installed digest and never infers latest from catalog membership', async () => {
    const fixture = setup();
    await fixture.maintenance.trackModels([first], true);
    expect((await fixture.maintenance.check()).models).toMatchObject([{ model: first, state: 'available', installedDigest: oldDigest, latestDigest: sha256(fixture.registry.manifest(first)) }]);
    fixture.registry.state.installed.set(first, { name: first, digest: sha256(fixture.registry.manifest(first)) });
    expect((await fixture.maintenance.check()).models).toMatchObject([{ model: first, state: 'current' }]);
    expect(fixture.runtimes.pullModels).not.toHaveBeenCalled();
    fixture.registry.state.offline = true;
    expect((await fixture.maintenance.check()).models).toMatchObject([{ model: first, state: 'unknown' }]);
    expect(fixture.maintenance.status().error).toBeDefined();
  });

  it.each(['manifestChecksumMismatch', 'remoteManifest'] as const)('rejects invalid manifest metadata (%s) without pulling weights', async fault => {
    const fixture = setup({ idle: true }); await fixture.maintenance.trackModels([first], true);
    fixture.registry.state[fault] = true;
    expect((await fixture.maintenance.check()).models).toMatchObject([{ state: 'unknown' }]);
    expect(fixture.runtimes.pullModels).not.toHaveBeenCalled();
  });

  it.each(['corruptConfig', 'remoteConfig', 'changedLicense'] as const)('blocks updates when config or reviewed terms cannot be verified (%s)', async fault => {
    const fixture = setup({ idle: true }); await fixture.maintenance.trackModels([first], true);
    fixture.registry.state[fault] = true;
    const status = await fixture.maintenance.check();
    expect(status.models).toMatchObject([{ model: first, state: 'failed' }]);
    expect(fixture.runtimes.pullModels).not.toHaveBeenCalled();
  });

  it('accepts the exact known 307 metadata redirect only after hashing the config response', async () => {
    const fixture = setup({ idle: true }); fixture.registry.state.configRedirect = true;
    await fixture.maintenance.trackModels([first], true); await fixture.maintenance.check();
    expect(fixture.runtimes.pullModels).toHaveBeenCalledWith([first]);
    const blob = fixture.registry.requests.find(request => request.url.includes('/blobs/sha256:'));
    expect(blob?.init?.redirect).toBe('manual');
    const redirected = fixture.registry.requests.find(request => request.url === fixture.registry.configRedirectUrl());
    expect(redirected?.init?.redirect).toBe('error');
    expect(fixture.maintenance.status().models).toMatchObject([{ state: 'queued' }]);
  });

  it('rejects an unrecognized config redirect without contacting the destination or pulling', async () => {
    const fixture = setup({ idle: true }); fixture.registry.state.configRedirect = true; fixture.registry.state.invalidRedirect = true;
    await fixture.maintenance.trackModels([first], true);
    expect((await fixture.maintenance.check()).models).toMatchObject([{ state: 'failed' }]);
    expect(fixture.registry.requests.some(request => request.url.includes('untrusted.example.test'))).toBe(false);
    expect(fixture.runtimes.pullModels).not.toHaveBeenCalled();
  });

  it('waits for native work and loaded models before an exact-tag update, then preserves tracking after cancellation', async () => {
    const fixture = setup(); await fixture.maintenance.trackModels([first], true);
    await fixture.maintenance.check(); expect(fixture.runtimes.pullModels).not.toHaveBeenCalled();
    fixture.state.idle = true; fixture.registry.state.loaded = true;
    expect((await fixture.maintenance.updateModels([first])).models[0]?.message).toContain('no loaded models');
    expect(fixture.runtimes.pullModels).not.toHaveBeenCalled();
    fixture.registry.state.loaded = false; await fixture.maintenance.updateModels([first]);
    expect(fixture.runtimes.pullModels).toHaveBeenCalledExactlyOnceWith([first]);
    expect(fixture.maintenance.applying()).toBe(true);
    fixture.downloads[0]!.status = 'cancelled';
    expect(fixture.maintenance.status().models).toMatchObject([{ state: 'available', message: expect.stringContaining('cancelled') }]);
    expect(fixture.maintenance.applying()).toBe(false);
    expect(setup({ directory: fixture.directory }).maintenance.status().settings.trackedModels).toEqual([first]);
  });

  it('caps automatic batches at eight and does not queue untracked tags', async () => {
    const selected = tags.slice(0, 9), fixture = setup({ registry: registryFixture(tags), idle: true });
    await fixture.maintenance.trackModels(selected, true); await fixture.maintenance.check();
    expect(fixture.runtimes.pullModels).toHaveBeenCalledExactlyOnceWith(selected.slice(0, 8));
    expect(fixture.downloads).toHaveLength(8);
    expect(fixture.downloads.some(download => download.model === tags[9])).toBe(false);
    await expect(fixture.maintenance.updateModels(selected)).rejects.toThrow();
    await expect(fixture.maintenance.updateModels([tags[9]!])).rejects.toThrow('Track an installed model');
  });
});

describe('automatic maintenance scheduling and opt-out', () => {
  it('checks at startup and hourly while retrying idle application once a minute', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-11T00:00:00Z'));
    const fixture = setup(); await fixture.maintenance.trackModels([first], true);
    fixture.maintenance.start(); await vi.advanceTimersByTimeAsync(0);
    expect(fixture.engine.check).toHaveBeenCalledTimes(1); expect(fixture.runtimes.pullModels).not.toHaveBeenCalled();
    fixture.state.idle = true; await vi.advanceTimersByTimeAsync(60_000);
    expect(fixture.runtimes.pullModels).toHaveBeenCalledTimes(1);
    fixture.downloads[0]!.status = 'completed'; fixture.registry.state.installed.set(first, { name: first, digest: sha256(fixture.registry.manifest(first)) });
    await vi.advanceTimersByTimeAsync(60_000);
    const checked = fixture.engine.check.mock.calls.length;
    await vi.advanceTimersByTimeAsync(hour - 60_000);
    expect(fixture.engine.check).toHaveBeenCalledTimes(checked);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fixture.engine.check).toHaveBeenCalledTimes(checked + 1);
  });

  it('backs off failed metadata checks from 15 minutes to six hours without marking offline models current', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-11T00:00:00Z'));
    const fixture = setup(); await fixture.maintenance.trackModels([first], true); fixture.registry.state.offline = true;
    fixture.maintenance.start(); await vi.advanceTimersByTimeAsync(0);
    expect(fixture.engine.check).toHaveBeenCalledTimes(1);
    let checks = 1;
    for (const minutes of [15, 30, 60, 120, 240, 360, 360]) {
      await vi.advanceTimersByTimeAsync((minutes - 1) * 60_000);
      expect(fixture.engine.check).toHaveBeenCalledTimes(checks);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fixture.engine.check).toHaveBeenCalledTimes(++checks);
    }
    expect(fixture.maintenance.status().models).toMatchObject([{ state: 'unknown' }]);
  });

  it.each([
    { mode: 'managed' as const, installedVersion: '0.9.9', latestVersion: '0.10.0', installs: 1 },
    { mode: 'managed' as const, installedVersion: '0.10.0', latestVersion: '0.9.9', installs: 0 },
    { mode: 'managed' as const, installedVersion: '0.10.0', latestVersion: '0.10.0', installs: 0 },
    { mode: 'managed' as const, installedVersion: '0.10.0', latestVersion: '0.11.0-rc1', installs: 0 },
    { mode: 'external' as const, installedVersion: '0.9.9', latestVersion: '0.10.0', installs: 0 },
  ])('only upgrades a newer installed managed engine: %j', async ({ installs, ...versions }) => {
    const fixture = setup({ engine: engineFixture(versions), idle: true }); await fixture.maintenance.check();
    expect(fixture.engine.install).toHaveBeenCalledTimes(installs);
  });

  it('does not retry a failed managed update on each idle minute before the engine retry date', async () => {
    vi.useFakeTimers();
    const startedAt = Date.parse('2026-11-11T12:00:00.000Z'); vi.setSystemTime(startedAt);
    const fixture = setup({ engine: engineFixture({ mode: 'managed', status: 'ready', installedVersion: '1.0.0', latestVersion: '1.1.0', updateRetryAt: new Date(startedAt + 15 * 60_000).toISOString(), updateError: 'Previous fixture download failed; the old engine is healthy.' }), idle: true });
    fixture.maintenance.start(); await vi.advanceTimersByTimeAsync(0);
    expect(fixture.engine.install).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(15 * 60_000 - 1);
    expect(fixture.engine.install).not.toHaveBeenCalled();
    expect(fixture.maintenance.status().engine.status).toBe('ready');
    await vi.advanceTimersByTimeAsync(1);
    expect(fixture.engine.install).toHaveBeenCalledOnce();
  });

  it('can update an installed stopped managed engine while local model status remains honestly unknown', async () => {
    const fixture = setup({ engine: engineFixture({ mode: 'managed', status: 'stopped', installedVersion: '1.0.0', latestVersion: '1.1.0' }), idle: true });
    await fixture.maintenance.trackModels([first], true, 'download');
    const status = await fixture.maintenance.check();
    expect(fixture.engine.install).toHaveBeenCalledTimes(1);
    expect(status.models).toMatchObject([{ model: first, state: 'unknown' }]);
    expect(status.error).toContain('unavailable');
    expect(fixture.runtimes.pullModels).not.toHaveBeenCalled();
  });

  it('honors disabled checks and disabled update policies while retaining explicit check/start/cancel actions', async () => {
    vi.useFakeTimers();
    const fixture = setup({ engine: engineFixture({ mode: 'managed', installedVersion: '1.0.0', latestVersion: '1.1.0' }), idle: true });
    await fixture.maintenance.trackModels([first], true);
    fixture.maintenance.updateSettings({ autoCheck: false, autoRuntimeUpdates: false, autoModelUpdates: false });
    fixture.maintenance.start(); await vi.advanceTimersByTimeAsync(2 * hour);
    expect(fixture.engine.check).not.toHaveBeenCalled();
    await fixture.maintenance.check(); expect(fixture.engine.check).toHaveBeenCalledTimes(1);
    expect(fixture.engine.install).not.toHaveBeenCalled(); expect(fixture.runtimes.pullModels).not.toHaveBeenCalled();
    await fixture.maintenance.startRuntime(); await fixture.maintenance.cancelRuntime();
    expect(fixture.engine.start).toHaveBeenCalledTimes(1); expect(fixture.engine.cancel).toHaveBeenCalledTimes(1);
    expect(setup({ directory: fixture.directory }).maintenance.status().settings).toMatchObject({ autoCheck: false, autoRuntimeUpdates: false, autoModelUpdates: false, trackedModels: [first] });
  });
});

describe('maintenance with the real desktop download queue and production-style guards', () => {
  it('allows its authorized pull while applying, blocks manual inference, and releases the guard after cancellation', async () => {
    const root = temporaryDirectory(), fixture = registryFixture(), engine = engineFixture();
    const downloadGuardStates: boolean[] = [], requests: string[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(String(input)); requests.push(url.pathname);
      if (url.origin === localBaseUrl && url.pathname === '/api/pull') return new Response(new ReadableStream({
        start(controller) { init?.signal?.addEventListener('abort', () => { try { controller.error(new Error('Fixture download cancelled.')); } catch { /* Already settled. */ } }, { once: true }); },
      }));
      return fixture.fetcher(input, init);
    };
    const runtimes = createDesktopRuntimes({
      stateDirectory: join(root, 'runtime'), commands: { codex: null, 'claude-code': null }, openExternal: async () => {}, fetcher,
      getOllamaBaseUrl: () => localBaseUrl,
      beforeOllamaStart: () => { if (maintenance?.applying()) throw new Error('Maintenance is applying an update.'); },
      beforeOllamaDownload: () => { downloadGuardStates.push(maintenance?.applying() ?? false); if (engine.applying()) throw new Error('The engine is restarting.'); },
    });
    runtimeServices.push(runtimes);
    const maintenance = createDesktopMaintenance({ directory: join(root, 'maintenance'), runtimes, engine, fetcher, isIdle: () => !runtimes.hasActiveWork() }); controllers.push(maintenance);
    await maintenance.trackModels([first], true); await maintenance.check();
    await vi.waitFor(() => expect(requests).toContain('/api/pull'));
    expect(downloadGuardStates).toEqual([true]); expect(maintenance.applying()).toBe(true);
    expect(runtimes.downloads()).toMatchObject([{ model: first, status: 'downloading' }]);
    const input: ProviderRunInput = { provider: 'ollama', runtime: 'ollama', model: first, apiKey: 'desktop:fixture', instructions: 'Protocol fixture only.', messages: [{ role: 'user', content: 'Do not execute.' }], requestId: randomUUID() };
    await expect(runtimes.start(input, { projectId: randomUUID(), workerId: randomUUID(), workDirectory: join(root, 'work') })).rejects.toThrow('Maintenance is applying');
    expect(requests).not.toContain('/api/chat');
    await runtimes.cancelDownload(runtimes.downloads()[0]!.id);
    expect(maintenance.applying()).toBe(false);
    expect(maintenance.status().settings.trackedModels).toEqual([first]);
    engine.setApplying(true);
    await expect(runtimes.pullModels([first])).rejects.toThrow('engine is restarting');
    expect(requests.filter(path => path === '/api/pull')).toHaveLength(1);
  });
});
