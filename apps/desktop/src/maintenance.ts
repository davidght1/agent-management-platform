import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { localModelCatalog, type DesktopMaintenanceSettings, type DesktopMaintenanceStatus, type DesktopModelUpdate, type DesktopOllamaEngineStatus } from '@amp/office-contracts';
import type { DesktopRuntimes } from './runtimes.js';
import { compareOllamaVersions } from './official-ollama.js';

interface MaintenanceEngine {
  status(): DesktopOllamaEngineStatus;
  baseUrl(): string | undefined;
  check(): Promise<void>;
  install(): Promise<void>;
  start(): Promise<void>;
  cancel(): Promise<void>;
  applying(): boolean;
}
export interface DesktopMaintenanceOptions {
  directory: string;
  runtimes: Pick<DesktopRuntimes, 'pullModels' | 'downloads'>;
  engine: MaintenanceEngine;
  isIdle: () => boolean | Promise<boolean>;
  /** Host-owned address only. The renderer cannot provide endpoints. */
  ollamaBaseUrl?: () => string | undefined;
  fetcher?: typeof fetch;
  now?: () => number;
}
const curated = new Set(localModelCatalog.map(model => model.tag));
const settingsSchema = z.object({ autoCheck: z.boolean(), autoRuntimeUpdates: z.boolean(), autoModelUpdates: z.boolean(), trackedModels: z.array(z.string().refine(model => curated.has(model))).max(200) }).strict();
const modelRetrySchema = z.object({ model: z.string().refine(model => curated.has(model)), failures: z.number().int().min(0).max(32), retryAt: z.string().datetime(), error: z.string().min(1).max(1_000) }).strict();
type ModelRetry = Omit<z.infer<typeof modelRetrySchema>, 'model'>;
const defaultSettings: DesktopMaintenanceSettings = { autoCheck: true, autoRuntimeUpdates: true, autoModelUpdates: true, trackedModels: [] };
const digestPattern = /^(?:sha256:)?[a-f0-9]{64}$/i;
const digest = (value: unknown): string | undefined => typeof value === 'string' && digestPattern.test(value) ? 'sha256:' + value.replace(/^sha256:/i, '').toLowerCase() : undefined;
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const array = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.map(object) : [];
const clone = <T>(value: T): T => structuredClone(value);
const hour = 60 * 60_000;
const activeDownload = (status: string) => status === 'queued' || status === 'downloading';
export class MaintenanceError extends Error {}
function newerVersion(latest: string, installed: string) {
  try { return compareOllamaVersions(latest, installed) > 0; } catch { return false; }
}
function remote(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(remote);
  return Object.entries(value).some(([key, entry]) => ['remote_host', 'remote_model'].includes(key) && typeof entry === 'string' && !!entry || remote(entry));
}

/** Only already selected, physically installed curated tags may update automatically. */
export function createDesktopMaintenance(options: DesktopMaintenanceOptions) {
  const fetcher = options.fetcher ?? fetch, now = options.now ?? Date.now;
  mkdirSync(options.directory, { recursive: true, mode: 0o700 });
  const filename = join(options.directory, 'maintenance.json');
  const retryFilename = join(options.directory, 'model-update-retries.json');
  const modelRetries = new Map<string, ModelRetry>();
  let preferences: DesktopMaintenanceSettings = clone(defaultSettings);
  if (existsSync(filename)) {
    const stored = z.object({ version: z.literal(1), settings: settingsSchema }).strict().safeParse(JSON.parse(readFileSync(filename, 'utf8')));
    if (!stored.success) throw new Error('The maintenance settings are invalid. Existing settings have not been replaced.');
    preferences = stored.data.settings;
  }
  if (existsSync(retryFilename)) {
    let value: unknown;
    try { value = JSON.parse(readFileSync(retryFilename, 'utf8')); } catch { throw new Error('The model update retry state is invalid. Existing retry state has not been replaced.'); }
    const stored = z.object({ version: z.literal(1), models: z.array(modelRetrySchema).max(200) }).strict().safeParse(value);
    if (!stored.success || new Set(stored.data.models.map(entry => entry.model)).size !== stored.data.models.length) throw new Error('The model update retry state is invalid. Existing retry state has not been replaced.');
    for (const { model, ...retry } of stored.data.models) if (preferences.trackedModels.includes(model)) modelRetries.set(model, retry);
  }
  function saveRetries() {
    const temporary = join(options.directory, `model-update-retries.${randomUUID()}.tmp`);
    const descriptor = openSync(temporary, 'wx', 0o600);
    try { writeFileSync(descriptor, JSON.stringify({ version: 1, models: [...modelRetries].map(([model, retry]) => ({ model, ...retry })) }, null, 2) + '\n'); fsyncSync(descriptor); }
    finally { closeSync(descriptor); }
    renameSync(temporary, retryFilename);
  }
  function pauseModel(model: string, cancelled: boolean, message: string) {
    if (!preferences.trackedModels.includes(model)) return;
    const failures = Math.min(32, (modelRetries.get(model)?.failures ?? 0) + (cancelled ? 0 : 1));
    const delay = cancelled ? hour : Math.min(6 * hour, 15 * 60_000 * 2 ** Math.min(failures - 1, 5));
    modelRetries.set(model, { failures, retryAt: new Date(now() + delay).toISOString(), error: message.slice(0, 1_000) });
    saveRetries();
  }
  function clearModelRetry(model: string) { if (modelRetries.delete(model)) saveRetries(); }
  function save() {
    const temporary = join(options.directory, `maintenance.${randomUUID()}.tmp`);
    const descriptor = openSync(temporary, 'wx', 0o600);
    try { writeFileSync(descriptor, JSON.stringify({ version: 1, settings: preferences }, null, 2) + '\n'); fsyncSync(descriptor); }
    finally { closeSync(descriptor); }
    renameSync(temporary, filename);
  }
  if (!existsSync(filename)) save();
  const models = new Map<string, DesktopModelUpdate>();
  const ownedDownloads = new Map<string, string>();
  const manifests = new Map<string, { value: Record<string, unknown>; latestDigest: string }>();
  const controllers = new Set<AbortController>();
  let checking: Promise<DesktopMaintenanceStatus> | undefined, applyingModels = false, disposed = false;
  let timer: ReturnType<typeof setInterval> | undefined, ticking = false;
  let lastCheckedAt: string | undefined, error: string | undefined, failures = 0, nextCheckAt = 0;

  function baseUrl(): string {
    const engine = options.engine.status();
    const address = options.ollamaBaseUrl?.() ?? options.engine.baseUrl() ?? (engine.mode === 'external' ? 'http://127.0.0.1:11434' : undefined);
    if (!address || engine.mode === 'managed' && engine.status !== 'ready') throw new MaintenanceError('Start the managed Ollama engine before checking model updates.');
    const url = new URL(address);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new MaintenanceError('The local Ollama address is unavailable.');
    return url.origin;
  }
  async function bytes(url: string, limit: number, headers?: Record<string, string>, init: RequestInit = {}, blobDigest?: string): Promise<{ data: Uint8Array; response: Response }> {
    const controller = new AbortController(); controllers.add(controller);
    const timeout = setTimeout(() => controller.abort(), 10_000); timeout.unref();
    try {
      let response = await fetcher(url, { ...init, redirect: blobDigest ? 'manual' : 'error', signal: controller.signal, ...(headers ? { headers } : {}) });
      if (blobDigest && [301, 302, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        const target = location ? new URL(location, url) : undefined;
        const hash = blobDigest.slice('sha256:'.length);
        if (!target || target.protocol !== 'https:' || target.hostname !== 'dd20bb891979d25aebc8bec07b2b3bbc.r2.cloudflarestorage.com' || target.port && target.port !== '443' || target.username || target.password || target.hash || target.pathname !== `/ollama/docker/registry/v2/blobs/sha256/${hash.slice(0, 2)}/${hash}/data`) throw new MaintenanceError('The model registry returned an unrecognized metadata download address.');
        await response.body?.cancel();
        response = await fetcher(target.href, { redirect: 'error', signal: controller.signal });
      }
      if (!response.ok || !response.body) throw new MaintenanceError('Update metadata could not be downloaded. Check the connection and try again.');
      const length = Number(response.headers.get('content-length'));
      if (Number.isFinite(length) && length > limit) throw new MaintenanceError('The update metadata is larger than the allowed limit.');
      const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
      try {
        while (true) {
          const chunk = await reader.read(); if (chunk.done) break;
          size += chunk.value.byteLength;
          if (size > limit) { await reader.cancel(); throw new MaintenanceError('The update metadata is larger than the allowed limit.'); }
          chunks.push(chunk.value);
        }
      } finally { reader.releaseLock(); }
      return { data: Buffer.concat(chunks), response };
    } finally { clearTimeout(timeout); controllers.delete(controller); }
  }
  async function local(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
    const result = await bytes(baseUrl() + path, 2 * 1024 * 1024, undefined, init);
    return object(JSON.parse(Buffer.from(result.data).toString('utf8')));
  }
  async function installed() {
    const tags = await local('/api/tags');
    return new Map(array(tags.models).filter(model => typeof model.name === 'string').map(model => [String(model.name), model]));
  }
  async function verifyInstalled(model: string) {
    const metadata = await local('/api/show', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model }) });
    if (remote(metadata)) throw new MaintenanceError('This installed tag points to a remote model and cannot be tracked for local automatic updates.');
  }
  function registry(model: string) {
    if (!curated.has(model)) throw new MaintenanceError('Automatic updates support only exact model tags in the built-in local catalog.');
    const colon = model.indexOf(':'), family = colon < 0 ? model : model.slice(0, colon), tag = colon < 0 ? 'latest' : model.slice(colon + 1);
    if (!/^[a-zA-Z0-9._-]+$/.test(family) || !/^[a-zA-Z0-9._-]+$/.test(tag)) throw new MaintenanceError('This catalog tag is not a public local library model.');
    return `https://registry.ollama.ai/v2/library/${encodeURIComponent(family)}`;
  }
  async function manifest(model: string) {
    const tag = model.includes(':') ? model.slice(model.indexOf(':') + 1) : 'latest';
    const result = await bytes(`${registry(model)}/manifests/${encodeURIComponent(tag)}`, 1024 * 1024, { Accept: 'application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json' });
    const latestDigest = 'sha256:' + createHash('sha256').update(result.data).digest('hex');
    const expected = result.response.headers.get('docker-content-digest');
    if (expected && digest(expected) !== latestDigest) throw new MaintenanceError('The registry manifest checksum did not match. No model was updated.');
    const value = object(JSON.parse(Buffer.from(result.data).toString('utf8')));
    if (remote(value) || !array(value.layers).some(layer => layer.mediaType === 'application/vnd.ollama.image.model' && typeof layer.size === 'number' && layer.size > 0)) throw new MaintenanceError('The registry tag does not describe verified local model weights.');
    const parsed = { value, latestDigest }; manifests.set(model, parsed); return parsed;
  }
  async function verifyConfig(model: string) {
    const latest = await manifest(model), config = object(latest.value.config), expected = digest(config.digest);
    const reviewed = localModelCatalog.find(entry => entry.tag === model)?.licenseDigests?.map(digest).sort();
    const licences = array(latest.value.layers).filter(layer => layer.mediaType === 'application/vnd.ollama.image.license').map(layer => digest(layer.digest)).sort();
    if (!reviewed?.length || reviewed.some(value => !value) || licences.some(value => !value) || JSON.stringify(reviewed) !== JSON.stringify(licences)) throw new MaintenanceError('Licence metadata changed; review the current model terms and update explicitly from the library.');
    if (!expected || typeof config.size !== 'number' || config.size < 1 || config.size > 256 * 1024) throw new MaintenanceError('The local model registry config is invalid.');
    const result = await bytes(`${registry(model)}/blobs/${expected}`, 256 * 1024, undefined, {}, expected);
    if ('sha256:' + createHash('sha256').update(result.data).digest('hex') !== expected || result.data.byteLength !== config.size) throw new MaintenanceError('The model config checksum did not match. No model was updated.');
    if (remote(JSON.parse(Buffer.from(result.data).toString('utf8')))) throw new MaintenanceError('This registry tag points to a remote model. No model was updated.');
    return latest.latestDigest;
  }
  function reconcileDownloads() {
    const downloads = options.runtimes.downloads();
    for (const [model, id] of ownedDownloads) {
      const download = downloads.find(item => item.id === id);
      if (download && activeDownload(download.status)) {
        models.set(model, { ...models.get(model), model, state: download.status === 'queued' ? 'queued' : 'updating', message: download.message });
      } else {
        ownedDownloads.delete(model);
        const state = download?.status === 'failed' ? 'failed' : download?.status === 'cancelled' ? 'available' : 'unknown';
        const message = download?.status === 'completed' ? 'Download finished; installed digest will be verified on the next check.' : download?.status === 'cancelled' ? 'Update cancelled. Installed weights were preserved. Automatic updates for this tag are paused for one hour; manual retry is available.' : 'The update did not complete. Installed weights were preserved; automatic retry is delayed.';
        models.set(model, { ...models.get(model), model, state, message });
        if (download?.status !== 'completed') pauseModel(model, download?.status === 'cancelled', message);
        nextCheckAt = Math.min(nextCheckAt, now());
      }
    }
  }
  function status(): DesktopMaintenanceStatus {
    reconcileDownloads();
    return clone({ settings: preferences, engine: options.engine.status(), models: preferences.trackedModels.map(model => ({ ...(models.get(model) ?? { model, state: 'unknown' as const, message: 'Update metadata has not been checked.' }), ...(!ownedDownloads.has(model) && modelRetries.has(model) ? { updateRetryAt: modelRetries.get(model)!.retryAt, updateError: modelRetries.get(model)!.error } : {}) })), checking: !!checking, ...(lastCheckedAt ? { lastCheckedAt } : {}), ...(error ? { error } : {}) });
  }
  function applying() { reconcileDownloads(); return applyingModels || options.engine.applying() || ownedDownloads.size > 0; }
  function validateModels(selected: string[], max = 200) {
    if (!selected.length || selected.length > max || new Set(selected).size !== selected.length || selected.some(model => !curated.has(model))) throw new MaintenanceError('Choose distinct exact model tags from the built-in local catalog.');
  }
  function updateSettings(patch: Partial<Omit<DesktopMaintenanceSettings, 'trackedModels'>>) {
    const parsed = settingsSchema.omit({ trackedModels: true }).partial().strict().safeParse(patch);
    if (!parsed.success) throw new MaintenanceError('Check the automatic maintenance settings.');
    preferences = { ...preferences, ...Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => value !== undefined)) }; save();
    if (preferences.autoCheck) nextCheckAt = Math.min(nextCheckAt, now());
    return status();
  }
  async function trackModels(selected: string[], enabled: boolean, source: 'installed' | 'download' = 'installed') {
    validateModels(selected);
    if (enabled && source === 'installed') {
      const available = await installed();
      if (selected.some(model => !available.has(model) || remote(available.get(model)))) throw new MaintenanceError('Only already installed local models can be added to automatic updates.');
      for (const model of selected) await verifyInstalled(model);
    }
    preferences = { ...preferences, trackedModels: enabled ? [...new Set([...preferences.trackedModels, ...selected])] : preferences.trackedModels.filter(model => !selected.includes(model)) }; save();
    for (const model of selected) if (!enabled) { models.delete(model); clearModelRetry(model); }
    nextCheckAt = Math.min(nextCheckAt, now()); return status();
  }
  async function applyModels(selected?: string[], explicitRetry = false) {
    if (disposed || applying()) return;
    const candidates = (selected ?? preferences.trackedModels).filter(model => models.get(model)?.state === 'available' && (explicitRetry || !modelRetries.has(model) || Date.parse(modelRetries.get(model)!.retryAt) <= now())).slice(0, 8);
    if (!candidates.length) return;
    applyingModels = true;
    try {
      if (!await options.isIdle()) {
        for (const model of candidates) models.set(model, { ...models.get(model)!, message: 'Waiting for Office workers and downloads to become idle before updating.' });
        return;
      }
      if (array((await local('/api/ps')).models).length) {
        for (const model of candidates) models.set(model, { ...models.get(model)!, message: 'Waiting for local Ollama to have no loaded models before updating.' });
        return;
      }
      const available = await installed(), verified: string[] = [];
      for (const model of candidates) {
        const current = available.get(model), installedDigest = digest(current?.digest);
        if (!current || remote(current) || !installedDigest) { models.set(model, { model, state: 'not-installed', message: 'No verified installed local digest; automatic maintenance will not install new models.' }); continue; }
        try {
          await verifyInstalled(model);
          const latestDigest = await verifyConfig(model);
          if (latestDigest === installedDigest) { models.set(model, { model, state: 'current', installedDigest, latestDigest }); clearModelRetry(model); }
          else { models.set(model, { model, state: 'available', installedDigest, latestDigest }); verified.push(model); }
        } catch (failure) { models.set(model, { model, state: 'failed', message: failure instanceof MaintenanceError ? failure.message : 'The public registry config could not be verified as local. No update was started.' }); }
      }
      if (!verified.length || disposed || !await options.isIdle() || array((await local('/api/ps')).models).length) return;
      let queued: Awaited<ReturnType<DesktopRuntimes['pullModels']>>;
      try { queued = await options.runtimes.pullModels(verified); }
      catch {
        const message = 'The model update could not be queued. Check the local service and available disk space before retrying. Automatic retry is delayed.';
        for (const model of verified) { models.set(model, { ...models.get(model)!, state: 'failed', message }); pauseModel(model, false, message); }
        return;
      }
      for (const download of queued) {
        ownedDownloads.set(download.model, download.id);
        models.set(download.model, { ...models.get(download.model)!, state: download.status === 'downloading' ? 'updating' : 'queued', message: download.message });
      }
    } finally { applyingModels = false; }
  }
  async function applyAutomatic() {
    if (disposed || applying()) return;
    if (!await options.isIdle()) {
      for (const [model, update] of models) if (update.state === 'available') models.set(model, { ...update, message: 'Waiting for Office workers and downloads to become idle before updating.' });
      return;
    }
    const engine = options.engine.status();
    if (preferences.autoRuntimeUpdates && engine.mode === 'managed' && engine.installedVersion && engine.latestVersion && newerVersion(engine.latestVersion, engine.installedVersion) && (!engine.updateRetryAt || Date.parse(engine.updateRetryAt) <= now()) && ['ready', 'stopped', 'waiting-idle'].includes(engine.status)) {
      await options.engine.install(); return;
    }
    if (preferences.autoModelUpdates) await applyModels();
  }
  async function inspect(): Promise<void> {
    error = undefined;
    try { await options.engine.check(); } catch { error = 'The latest stable engine metadata could not be checked. Existing installations were preserved.'; }
    if (!preferences.trackedModels.length) return;
    let available: Awaited<ReturnType<typeof installed>>;
    try { available = await installed(); }
    catch {
      error ??= 'Local model update status is unknown because the selected Ollama service is unavailable. Existing models were preserved.';
      for (const model of preferences.trackedModels) if (!ownedDownloads.has(model)) models.set(model, { model, state: 'unknown', message: error });
      return;
    }
    const pending = [...preferences.trackedModels];
    await Promise.all(Array.from({ length: Math.min(3, pending.length) }, async () => {
      while (pending.length && !disposed) {
        const model = pending.shift()!;
        if (ownedDownloads.has(model)) continue;
        const current = available.get(model), installedDigest = digest(current?.digest);
        if (!current) { models.set(model, { model, state: 'not-installed', message: 'This tracked tag is not installed. No automatic download will be started.' }); continue; }
        if (remote(current) || !installedDigest) { models.set(model, { model, state: 'unknown', message: 'The installed local model digest could not be verified.' }); continue; }
        try {
          const latest = await manifest(model);
          models.set(model, { model, installedDigest, latestDigest: latest.latestDigest, state: installedDigest === latest.latestDigest ? 'current' : 'available' });
          if (installedDigest === latest.latestDigest) clearModelRetry(model);
        } catch { models.set(model, { model, state: 'unknown', installedDigest, message: 'Public update metadata is unavailable or invalid. Current status is unknown.' }); error = 'Some model updates could not be checked. Existing local models were preserved.'; }
      }
    }));
  }
  async function runCheck(autoApply: boolean) {
    try {
      await inspect();
      lastCheckedAt = new Date(now()).toISOString();
      if (error) { failures++; nextCheckAt = now() + Math.min(6 * hour, 15 * 60_000 * 2 ** Math.min(failures - 1, 5)); }
      else { failures = 0; nextCheckAt = now() + hour; }
      if (autoApply) await applyAutomatic();
    } catch {
      failures++; nextCheckAt = now() + Math.min(6 * hour, 15 * 60_000 * 2 ** Math.min(failures - 1, 5));
      error ??= 'Maintenance could not check online metadata or the local service. Existing installations were preserved; their update status is unknown.';
      for (const model of preferences.trackedModels) if (!ownedDownloads.has(model) && models.get(model)?.state !== 'not-installed') models.set(model, { model, state: 'unknown', message: error });
    }
    return status();
  }
  function performCheck(autoApply: boolean) {
    if (disposed) return Promise.resolve(status());
    if (!checking) checking = runCheck(autoApply).then(() => { checking = undefined; return status(); });
    return checking;
  }
  function check() { return performCheck(true); }
  async function updateModels(selected?: string[]) {
    if (selected) validateModels(selected, 8);
    if (selected?.some(model => !preferences.trackedModels.includes(model))) throw new MaintenanceError('Track an installed model before requesting maintenance updates.');
    await performCheck(false); await applyModels(selected, true); return status();
  }
  async function tick() {
    if (disposed || ticking) return;
    ticking = true;
    try {
      reconcileDownloads();
      if (preferences.autoCheck && now() >= nextCheckAt) await check();
      else if (preferences.autoCheck && !error) await applyAutomatic();
    } catch { error = 'Automatic maintenance paused after an error. Existing installations were preserved.'; }
    finally { ticking = false; }
  }
  return {
    status, check, updateSettings, trackModels, updateModels, applying,
    async installRuntime() { await options.engine.install(); return status(); },
    async startRuntime() { await options.engine.start(); return status(); },
    async cancelRuntime() { await options.engine.cancel(); return status(); },
    start() { if (!timer && !disposed) { timer = setInterval(() => { void tick(); }, 60_000); timer.unref(); void tick(); } },
    async dispose() { disposed = true; clearInterval(timer); for (const controller of controllers) controller.abort(); if (checking) await checking; reconcileDownloads(); },
  };
}
export type DesktopMaintenance = ReturnType<typeof createDesktopMaintenance>;
