import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createManagedOllama, inspectOllamaZip, normalizeOllamaSignatureResult, windowsPowerShellEnvironment, type ManagedOllama, type ManagedOllamaOptions, type ManagedOllamaProcess } from './managed-ollama.js';

const engines: ManagedOllama[] = [], roots: string[] = [];
afterEach(async () => { for (const engine of engines.splice(0)) await engine.dispose().catch(() => {}); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks(); });
/** Tiny ZIP protocol fixture. No provider binary is downloaded or executed. */
function zip(name = 'ollama.exe', attributes = 0, expanded = 0) {
  const filename = Buffer.from(name), local = Buffer.alloc(30 + filename.length), central = Buffer.alloc(46 + filename.length), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(expanded, 22); local.writeUInt16LE(filename.length, 26); filename.copy(local, 30);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 6); central.writeUInt32LE(expanded, 24); central.writeUInt16LE(filename.length, 28); central.writeUInt32LE(attributes >>> 0, 38); filename.copy(central, 46);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, end]);
}
function setup(changes: Partial<ManagedOllamaOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), "managed-engine fixture's ")); roots.push(root);
  let version = '1.0.0', idle = true, archive = zip(), checksum = '', badSignature = false, failedVersion = '', pid = 2000, stopFailures = 0;
  const events: string[] = [], processes: Array<ManagedOllamaProcess & { live: boolean }> = [];
  const options: ManagedOllamaOptions = {
    directory: root, platform: 'win32', arch: 'x64', isIdle: () => idle,
    fetcher: vi.fn(async url => { if (String(url) === 'http://127.0.0.1:11434/api/version') return new Response('{"version":"0.9.0"}'); events.push('download'); return new Response(new Uint8Array(archive)); }),
    onSpawn: vi.fn(),
    testDependencies: {
      release: vi.fn(async () => ({ version, publishedAt: '2026-11-11T00:00:00Z', url: `https://github.com/ollama/ollama/releases/download/v${version}/ollama-windows-amd64.zip`, sha256: checksum || createHash('sha256').update(archive).digest('hex'), bytes: archive.length })),
      extract: vi.fn(async (_archive, destination) => { events.push('extract'); await writeFile(join(destination, 'ollama.exe'), `protocol-fixture-executable-${version}`); }),
      verifyExecutable: vi.fn(async () => { events.push('signature'); if (badSignature) throw new Error('raw fixture signer details'); }),
      spawn: vi.fn(async (_executable, _cwd, environment) => {
        events.push('spawn'); expect(environment.OLLAMA_NO_CLOUD).toBe('1'); expect(environment.OLLAMA_NUM_PARALLEL).toBe('1'); expect(environment.OLLAMA_MAX_LOADED_MODELS).toBe('1'); expect(environment.OLLAMA_CONTEXT_LENGTH).toBe('8192'); expect(environment.OLLAMA_ORIGINS).toBeUndefined();
        const handle = { pid: ++pid, live: true, alive() { return this.live; }, async stop() { events.push('stop'); if (stopFailures) { stopFailures--; throw new Error('fixture stop failed'); } this.live = false; } }; processes.push(handle); return handle;
      }),
      freePort: async () => 45_000 + pid,
      health: vi.fn(async (_base, requestedVersion, process) => { events.push('health'); expect(process.alive()).toBe(true); if (requestedVersion === failedVersion) throw new Error('Fixture health failed.'); }),
      availableBytes: async () => 30 * 1024 ** 3,
    }, ...changes,
  };
  const engine = createManagedOllama(options); engines.push(engine);
  return { root, engine, options, events, processes, version: (value: string) => { version = value; }, idle: (value: boolean) => { idle = value; }, archive: (value: Buffer) => { archive = value; }, badChecksum: () => { checksum = '0'.repeat(64); }, badSignature: () => { badSignature = true; }, failVersion: (value: string) => { failedVersion = value; }, failStops: (value: number) => { stopFailures = value; } };
}
async function finishInstall(engine: ManagedOllama) {
  await engine.install();
  // install() enqueues work. start() joins that active operation, including
  // pointer/retry persistence and cleanup, without scheduling another install.
  await engine.start();
}
async function installed(engine: ManagedOllama) { await finishInstall(engine); expect(engine.status().status).toBe('ready'); }

describe('managed portable engine (controlled Windows process/archive fixtures)', () => {
  it('never downloads or installs on initial/offline startup and observes external versions only', async () => {
    const { engine, events, options } = setup(); await engine.initialize();
    expect(engine.status()).toMatchObject({ mode: 'external', status: 'ready', installedVersion: '0.9.0' }); expect(events).toEqual([]); expect(options.testDependencies?.release).not.toHaveBeenCalled();
    await engine.check(); expect(engine.status()).toMatchObject({ latestVersion: '1.0.0', downloadBytes: zip().length }); expect(events).toEqual([]);
  });
  it('keeps unsupported external services outside ownership and does not block update checks', async () => {
    const { engine, options } = setup({ platform: 'linux' }); await engine.initialize(); await engine.check();
    expect(engine.status()).toMatchObject({ supported: false, mode: 'external', installedVersion: '0.9.0' }); await expect(engine.install()).rejects.toThrow('Windows'); expect(options.testDependencies?.release).not.toHaveBeenCalled();
  });
  it('verifies checksum, paths, signature and actual owned health before atomic activation', async () => {
    const { engine, root, events, options } = setup(); await installed(engine);
    expect(events).toEqual(['download', 'extract', 'signature', 'spawn', 'health']); expect(engine.baseUrl()).toMatch(/^http:\/\/127\.0\.0\.1:(?!11434)/);
    const pointer = JSON.parse(readFileSync(join(root, 'active.json'), 'utf8'));
    expect(pointer.current.version).toBe('1.0.0'); expect(pointer.current.archiveSha256).toHaveLength(64); expect(existsSync(join(root, 'versions', pointer.current.id, 'ollama.exe'))).toBe(true);
    expect(options.onSpawn).toHaveBeenCalledWith(expect.objectContaining({ environment: expect.objectContaining({ OLLAMA_MODELS: join(root, 'models'), OLLAMA_NO_CLOUD: '1' }) }));
    expect(readdirSync(root).some(name => name.endsWith('.zip'))).toBe(false);
  });
  it('starts saved verified versions offline, deduplicates concurrent starts and preserves all weights', async () => {
    const { engine, root, options, processes } = setup(); await installed(engine); writeFileSync(join(root, 'models/custom-model-marker'), 'preserve'); await engine.dispose();
    const offline = createManagedOllama({ ...options, testDependencies: { ...options.testDependencies, release: async () => { throw new Error('No network on boot'); } } }); engines.push(offline);
    await Promise.all([offline.initialize(), offline.initialize(), offline.start()]);
    expect(offline.status()).toMatchObject({ status: 'ready', installedVersion: '1.0.0' }); expect(processes).toHaveLength(2); expect(readFileSync(join(root, 'models/custom-model-marker'), 'utf8')).toBe('preserve');
    expect(options.testDependencies?.verifyExecutable).toHaveBeenCalledTimes(1);
  });
  it('stages downloads while busy, blocks only activation, and cancels without starting a process', async () => {
    const { engine, idle, events, root } = setup(); idle(false); await engine.install();
    await vi.waitFor(() => expect(engine.status().status).toBe('waiting-idle')); expect(engine.applying()).toBe(false); expect(events).not.toContain('spawn');
    await engine.cancel(); expect(existsSync(join(root, 'active.json'))).toBe(false); expect(engine.status().message).toContain('cancelled');
  });
  it.each(['checksum', 'signature', 'zip-path'] as const)('fails closed on %s and preserves the existing verified revision', async failure => {
    const fixture = setup(); await installed(fixture.engine); const previous = readFileSync(join(fixture.root, 'active.json'), 'utf8'); fixture.version('1.0.1'); await fixture.engine.check();
    if (failure === 'checksum') fixture.badChecksum(); else if (failure === 'signature') fixture.badSignature(); else fixture.archive(zip('../ollama.exe'));
    // Refresh official metadata fixture to match the intentionally changed archive.
    await fixture.engine.check(); await fixture.engine.install(); await vi.waitFor(() => expect(fixture.engine.status().message).toContain('preserved'));
    expect(readFileSync(join(fixture.root, 'active.json'), 'utf8')).toBe(previous); expect(fixture.processes).toHaveLength(1); expect(fixture.engine.status().installedVersion).toBe('1.0.0');
  });
  it('does not delete the committed new revision when stopping the old owned process fails', async () => {
    const fixture = setup(); await installed(fixture.engine); fixture.version('1.0.1'); await fixture.engine.check(); fixture.failStops(1); await fixture.engine.install(); await vi.waitFor(() => expect(fixture.engine.status().installedVersion).toBe('1.0.1'));
    const pointer = JSON.parse(readFileSync(join(fixture.root, 'active.json'), 'utf8')); expect(pointer.current.version).toBe('1.0.1'); expect(pointer.previous.version).toBe('1.0.0');
    expect(existsSync(join(fixture.root, 'versions', pointer.current.id, 'ollama.exe'))).toBe(true); expect(fixture.engine.status().installedVersion).toBe('1.0.1');
    await fixture.engine.dispose(); expect(fixture.processes.every(process => !process.alive())).toBe(true);
  });
  it('retains current and previous versions and prunes only older exact managed revision folders', async () => {
    const fixture = setup(); await installed(fixture.engine); await mkdir(join(fixture.root, 'versions/custom-user-folder'));
    for (const version of ['1.0.1', '1.0.2']) { fixture.version(version); await fixture.engine.check(); await finishInstall(fixture.engine); expect(fixture.engine.status().installedVersion).toBe(version); }
    const folders = readdirSync(join(fixture.root, 'versions')); expect(folders).toHaveLength(3); expect(folders).toContain('custom-user-folder'); expect(folders.some(name => name.startsWith('1.0.0-'))).toBe(false);
  });
  it('keeps a healthy old engine on candidate health failure and reports process death honestly', async () => {
    const fixture = setup(); await installed(fixture.engine); fixture.version('1.0.1'); fixture.failVersion('1.0.1'); await fixture.engine.check(); await fixture.engine.install(); await vi.waitFor(() => expect(fixture.engine.status().message).toContain('preserved'));
    expect(fixture.engine.status().installedVersion).toBe('1.0.0'); expect(fixture.processes[0]?.alive()).toBe(true); expect(fixture.processes[1]?.alive()).toBe(false);
    fixture.processes[0]!.live = false; expect(fixture.engine.status().status).toBe('failed'); expect(fixture.engine.baseUrl()).toBeUndefined();
  });
  it('rejects a tampered offline executable without another signature lookup or native launch', async () => {
    const fixture = setup(); await installed(fixture.engine); await fixture.engine.dispose();
    const pointer = JSON.parse(readFileSync(join(fixture.root, 'active.json'), 'utf8')); writeFileSync(join(fixture.root, 'versions', pointer.current.id, 'ollama.exe'), 'tampered-fixture');
    const offline = createManagedOllama(fixture.options); engines.push(offline); await offline.initialize();
    expect(offline.status().status).toBe('failed'); expect(fixture.processes).toHaveLength(1); expect(fixture.options.testDependencies?.verifyExecutable).toHaveBeenCalledTimes(1);
  });
  it('rolls back offline to the previous verified receipt when the current executable is damaged', async () => {
    const fixture = setup(); await installed(fixture.engine); fixture.version('1.0.1'); await fixture.engine.check(); await fixture.engine.install(); await vi.waitFor(() => expect(fixture.engine.status().installedVersion).toBe('1.0.1')); await fixture.engine.dispose();
    const pointer = JSON.parse(readFileSync(join(fixture.root, 'active.json'), 'utf8')); writeFileSync(join(fixture.root, 'versions', pointer.current.id, 'ollama.exe'), 'damaged');
    const offline = createManagedOllama(fixture.options); engines.push(offline); await offline.initialize();
    expect(offline.status()).toMatchObject({ status: 'ready', installedVersion: '1.0.0' }); expect(JSON.parse(readFileSync(join(fixture.root, 'active.json'), 'utf8')).current.version).toBe('1.0.0');
  });
  it('waits for a cancelled in-flight startup to stop its candidate during disposal', async () => {
    const fixture = setup(); await installed(fixture.engine); await fixture.engine.dispose();
    const offline = createManagedOllama({ ...fixture.options, testDependencies: { ...fixture.options.testDependencies, health: async (_base, _version, _process, signal) => new Promise((_done, reject) => { const abort = () => reject(new Error('Fixture startup aborted')); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort(); }) } }); engines.push(offline);
    const starting = offline.initialize(); await vi.waitFor(() => expect(fixture.processes).toHaveLength(2)); await offline.dispose(); await starting;
    expect(fixture.processes.every(process => !process.alive())).toBe(true); expect(offline.baseUrl()).toBeUndefined();
  });
  it('reports safe actionable disk-space failures before downloading', async () => {
    const fixture = setup(); const engine = createManagedOllama({ ...fixture.options, testDependencies: { ...fixture.options.testDependencies, availableBytes: async () => 0 } }); engines.push(engine);
    await engine.install(); await vi.waitFor(() => expect(engine.status().message).toContain('Free disk space')); expect(fixture.events).not.toContain('download');
  });
  it('persists exponential failed-update backoff while keeping the old engine available and allowing manual retry', async () => {
    const fixture = setup(); await installed(fixture.engine); fixture.version('1.0.1'); fixture.badChecksum(); await fixture.engine.check();
    const instant = Date.now(), now = vi.spyOn(Date, 'now').mockReturnValue(instant);
    await finishInstall(fixture.engine); expect(fixture.engine.status().updateRetryAt).toBeDefined();
    expect(fixture.engine.status()).toMatchObject({ status: 'ready', installedVersion: '1.0.0', updateError: expect.stringContaining('checksum') });
    expect(Date.parse(fixture.engine.status().updateRetryAt!)).toBe(instant + 15 * 60_000);
    now.mockReturnValue(instant + 1_000); await finishInstall(fixture.engine); expect(Date.parse(fixture.engine.status().updateRetryAt!)).toBe(instant + 1_000 + 30 * 60_000);
    await fixture.engine.dispose(); const offline = createManagedOllama(fixture.options); engines.push(offline); await offline.initialize();
    expect(offline.status()).toMatchObject({ status: 'ready', updateRetryAt: fixture.engine.status().updateRetryAt });
  });
  it('joins the actual update operation while ready health is already visible and duplicate installs are ignored', async () => {
    const fixture = setup(); await installed(fixture.engine);
    let entered = () => {}, release = () => {};
    const stopEntered = new Promise<void>(resolve => { entered = resolve; });
    const stopGate = new Promise<void>(resolve => { release = resolve; });
    const previous = fixture.processes[0]!, stopPrevious = previous.stop.bind(previous);
    vi.spyOn(previous, 'stop').mockImplementationOnce(async () => { entered(); await stopGate; await stopPrevious(); });
    fixture.version('1.0.1'); await fixture.engine.check(); await fixture.engine.install();
    let settled = false;
    const completion = fixture.engine.start().then(() => { settled = true; });
    try {
      await Promise.race([stopEntered, completion.then(() => { throw new Error('The update settled before its controlled cleanup gate.'); })]);
      expect(fixture.engine.status()).toMatchObject({ status: 'ready', installedVersion: '1.0.1' });
      expect(fixture.engine.applying()).toBe(true); expect(settled).toBe(false);
      fixture.version('1.0.2'); fixture.badChecksum(); await fixture.engine.check();
      await fixture.engine.install(); // The prior operation still owns activation/cleanup.
      expect(fixture.events.filter(event => event === 'download')).toHaveLength(2);
      expect(fixture.engine.status().updateRetryAt).toBeUndefined();
      expect(previous.alive()).toBe(true); expect(settled).toBe(false);
    } finally { release(); await completion; }
    expect(fixture.engine.applying()).toBe(false); expect(settled).toBe(true);
    await finishInstall(fixture.engine);
    expect(fixture.engine.status()).toMatchObject({ status: 'ready', installedVersion: '1.0.1', updateRetryAt: expect.any(String), updateError: expect.stringContaining('checksum') });
    expect(fixture.processes).toHaveLength(2); expect(fixture.processes[1]!.alive()).toBe(true);
  });
  it('clears failed-update backoff after a successful manually requested update', async () => {
    const fixture = setup(); await installed(fixture.engine); fixture.version('1.0.1'); fixture.badChecksum(); await fixture.engine.check(); await finishInstall(fixture.engine); expect(fixture.engine.status().updateRetryAt).toBeDefined();
    // A repaired official metadata fixture still uses the real checksum gate.
    fixture.options.testDependencies!.release = async () => ({ version: '1.0.1', publishedAt: '2026-11-11T00:00:00Z', url: 'https://github.com/ollama/ollama/releases/download/v1.0.1/ollama-windows-amd64.zip', bytes: zip().length, sha256: createHash('sha256').update(zip()).digest('hex') });
    await fixture.engine.check(); await finishInstall(fixture.engine); expect(fixture.engine.status().installedVersion).toBe('1.0.1');
    expect(fixture.engine.status().updateRetryAt).toBeUndefined(); expect(fixture.engine.status().updateError).toBeUndefined(); expect(existsSync(join(fixture.root, 'update-retry.json'))).toBe(false);
  });
  it('persists a one-hour automatic-update pause on cancellation without increasing failure count', async () => {
    const fixture = setup(); await installed(fixture.engine); fixture.version('1.0.1'); await fixture.engine.check(); fixture.idle(false); await fixture.engine.install(); await vi.waitFor(() => expect(fixture.engine.status().status).toBe('waiting-idle'));
    const before = Date.now(); await fixture.engine.cancel();
    expect(Date.parse(fixture.engine.status().updateRetryAt!)).toBeGreaterThanOrEqual(before + 60 * 60_000); expect(fixture.engine.status().message).toContain('one hour');
    expect(JSON.parse(readFileSync(join(fixture.root, 'update-retry.json'), 'utf8')).failures).toBe(0);
  });
});

describe('portable ZIP safety (actual binary central-directory parsing)', () => {
  it.each(['../ollama.exe', '/ollama.exe', 'C:/ollama.exe', 'a/../ollama.exe', 'a\\..\\ollama.exe', 'file:stream', 'CON.exe', 'name. /ollama.exe'])('rejects unsafe Windows path %s before extraction', async name => {
    const root = mkdtempSync(join(tmpdir(), 'zip-guard-')); roots.push(root); const archive = join(root, 'test.zip'); writeFileSync(archive, zip(name)); await expect(inspectOllamaZip(archive)).rejects.toThrow();
  });
  it('rejects symbolic links, reparse points and decompression bombs before extraction', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zip-guard-')); roots.push(root); const archive = join(root, 'test.zip');
    for (const bytes of [zip('ollama.exe', 0xa0000000), zip('ollama.exe', 0x400), zip('ollama.exe', 0, 1024 ** 3)]) { writeFileSync(archive, bytes); await expect(inspectOllamaZip(archive)).rejects.toThrow(); }
  });
});

describe('safe Windows signature diagnostics (public certificate fixtures only)', () => {
  it('replaces all case variants of inherited PowerShell 7 module paths with trusted WinPS system modules only', () => {
    const source = { SystemRoot: 'C:\\Windows', PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules', psmodulepath: 'C:\\untrusted', PsModulePATH: 'C:\\user-module', HOME: '/unchanged-home', CODEX_HOME: '/unchanged-codex', HTTPS_PROXY: 'https://proxy.example.test', USERPROFILE: 'C:\\Users\\Example', PATH: 'unchanged-path' };
    const result = windowsPowerShellEnvironment(source, { AMP_OLLAMA_EXE: 'C:\\test path\\ollama.exe' });
    expect(Object.keys(result).filter(key => key.toLowerCase() === 'psmodulepath')).toEqual(['PSModulePath']);
    expect(result.PSModulePath).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules');
    expect(result).toMatchObject({ HOME: source.HOME, CODEX_HOME: source.CODEX_HOME, USERPROFILE: source.USERPROFILE, HTTPS_PROXY: source.HTTPS_PROXY, PATH: source.PATH, AMP_OLLAMA_EXE: 'C:\\test path\\ollama.exe' });
    expect(source.psmodulepath).toBe('C:\\untrusted');
  });
  it('uses case-insensitive SystemRoot and refuses relative system module locations', () => {
    expect(windowsPowerShellEnvironment({ SYSTEMROOT: 'D:\\Windows' }).PSModulePath).toBe('D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules');
    expect(() => windowsPowerShellEnvironment({ SystemRoot: '.\\untrusted' })).toThrow('system directory');
  });
  it('records public certificate facts and retains the existing exact trust/publisher gate', () => {
    const value = normalizeOllamaSignatureResult({ status: 'Valid', statusMessage: 'Signature verified.', subject: 'CN=Publisher fixture, O=Ollama Inc., C=US', issuer: 'CN=Public CA fixture', thumbprint: 'ABC123', notBefore: '2025-01-01', notAfter: '2027-01-01', timestampSubject: 'CN=Public timestamp fixture' });
    expect(value).toMatchObject({ status: 'Valid', organization: 'Ollama Inc.', verified: true, issuer: 'CN=Public CA fixture', timestampSubject: 'CN=Public timestamp fixture' });
  });
  it.each(['NotSigned', 'UnknownError', 'HashMismatch', 'NotTrusted', 'VerificationUnavailable'])('preserves status %s without authorizing execution', status => {
    expect(normalizeOllamaSignatureResult({ status, subject: 'O=Ollama Inc.', statusMessage: 'Public trust diagnostic.' })).toMatchObject({ status, verified: false });
  });
  it.each(['CN=Ollama Inc., O=Unrelated Publisher, C=US', 'O=Ollama IncX, C=US', 'O="Ollama, Inc.", C=US', 'O="Ollama Inc.", C=US'])('does not silently weaken the publisher gate for diagnostic subject %s', subject => {
    expect(normalizeOllamaSignatureResult({ status: 'Valid', subject }).verified).toBe(false);
  });
  it('bounds/sanitizes public fields and treats malformed output as unavailable', () => {
    expect(normalizeOllamaSignatureResult(null)).toMatchObject({ status: 'VerificationUnavailable', verified: false });
    const value = normalizeOllamaSignatureResult({ status: 'Unexpected', subject: 'X'.repeat(3_000), statusMessage: 'public\nmessage\u0000' });
    expect(value.subject).toHaveLength(2_000); expect(value.statusMessage).toBe('publicmessage'); expect(value.verified).toBe(false);
  });
});
