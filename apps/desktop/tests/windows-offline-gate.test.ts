import { randomUUID } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOfflineGate, createWorkflowControls, validateOfflineGate, writeOfflinePhase, readOfflinePhase, waitForOfflinePhase } from '../../../scripts/desktop-qa-offline-gate.mjs';

// QA-only coordination fixtures: no process, model, service or PowerShell runs.
const directories: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }); });
async function setup() {
  const base = await mkdtemp(join(tmpdir(), 'windows-offline-gate-')); directories.push(base);
  const output = join(base, 'suite'), gate = await createOfflineGate(output);
  return { base, output, gate };
}
const receiptFiles = { ready: 'offline-ready.json', stopped: 'ollama-stopped', observed: 'offline-observed.json', restored: 'ollama-restored' } as const;

describe('exact fresh Windows QA outage coordination gate', () => {
  it('keeps actual startup observer files separate while the workflow initializer completes the strict four-phase gate', async () => {
    const { output, gate } = await setup(), controls = await createWorkflowControls(output, gate);
    expect(controls.startupDirectory).not.toBe(gate.directory);
    expect(controls.descriptor.directory).toBe(gate.directory); expect(controls.descriptor.startupControlDirectory).toBe(controls.startupDirectory);
    for (const ordinal of [1, 2, 3]) await writeFile(controls.startupObserverStopPath(ordinal), 'stop');
    expect(await readdir(gate.directory)).toEqual([]);
    expect(await readdir(controls.startupDirectory)).toHaveLength(3);
    for (const phase of ['ready', 'stopped', 'observed', 'restored'] as const) { await writeOfflinePhase(gate, phase); expect(await readOfflinePhase(gate, phase)).toMatchObject({ phase, nonce: gate.nonce }); }
    expect((await readdir(gate.directory)).sort()).toEqual(Object.values(receiptFiles).sort());
    for (const [key, phase] of [['ready', 'ready'], ['stoppedSignal', 'stopped'], ['observed', 'observed'], ['restoredSignal', 'restored']] as const) expect(controls.descriptor[key]).toBe(join(gate.directory, receiptFiles[phase]));
    expect(() => controls.startupObserverStopPath(0)).toThrow('bounded');
  });
  it('creates isolated startup controls without advertising phase paths when outage testing is disabled', async () => {
    const { output } = await setup(), controls = await createWorkflowControls(output);
    expect(controls.descriptor).toMatchObject({ enabled: false, nonce: null, directory: null, ready: null, stoppedSignal: null, observed: null, restoredSignal: null });
    await writeFile(controls.startupObserverStopPath(1), 'stop'); expect(await readdir(controls.startupDirectory)).toEqual(['startup-1-observer-stop']);
  });
  it('completes a sequential nonce-bound handshake and freezes its root-created descriptor', async () => {
    const { output, gate } = await setup();
    expect(Object.isFrozen(gate)).toBe(true); expect(dirname(gate.directory)).toBe(await realpath(output));
    expect((await validateOfflineGate(output, gate.directory, gate.nonce)).nonce).toBe(gate.nonce);
    for (const phase of ['ready', 'stopped', 'observed', 'restored'] as const) {
      expect(await readOfflinePhase(gate, phase)).toBeUndefined();
      await writeOfflinePhase(gate, phase, { synthetic: true });
      expect(await readOfflinePhase(gate, phase)).toMatchObject({ format: 1, nonce: gate.nonce, phase, [phase]: true, synthetic: true });
    }
    expect((await readdir(gate.directory)).sort()).toEqual(Object.values(receiptFiles).sort());
    await expect(readOfflinePhase(gate, 'ready')).rejects.toThrow('stale');
  });
  it('does not let detail fields override the phase or fresh nonce', async () => {
    const { gate } = await setup();
    await writeOfflinePhase(gate, 'ready', { nonce: 'stale', phase: 'restored', ready: false, format: 99 });
    expect(await readOfflinePhase(gate, 'ready')).toMatchObject({ format: 1, nonce: gate.nonce, phase: 'ready', ready: true });
  });
  it('rejects repeated phases, skipped writes, premature reads and unknown phases', async () => {
    const { gate } = await setup();
    await expect(writeOfflinePhase(gate, 'stopped')).rejects.toThrow('repeated, skipped or overwritten');
    await expect(readOfflinePhase(gate, 'stopped')).rejects.toThrow('out of order');
    await expect(writeOfflinePhase(gate, 'unknown')).rejects.toThrow('Unknown');
    await expect(readOfflinePhase(gate, 'unknown')).rejects.toThrow('Unknown');
    await writeOfflinePhase(gate, 'ready');
    const original = await readFile(join(gate.directory, receiptFiles.ready), 'utf8');
    await expect(writeOfflinePhase(gate, 'ready')).rejects.toThrow('repeated, skipped or overwritten');
    expect(await readFile(join(gate.directory, receiptFiles.ready), 'utf8')).toBe(original);
  });
  it.each([
    { nonce: randomUUID() }, { format: 2 }, { phase: 'restored' }, { ready: false },
  ])('rejects an existing receipt with stale or malformed authority: %j', async patch => {
    const { gate } = await setup(); await writeOfflinePhase(gate, 'ready');
    const file = join(gate.directory, receiptFiles.ready), receipt = JSON.parse(await readFile(file, 'utf8'));
    await writeFile(file, JSON.stringify({ ...receipt, ...patch }));
    await expect(readOfflinePhase(gate, 'ready')).rejects.toThrow('wrong nonce, phase or outcome');
  });
  it('rejects a later receipt without its contiguous earlier phases', async () => {
    const { gate } = await setup();
    await writeFile(join(gate.directory, receiptFiles.observed), JSON.stringify({ format: 1, nonce: gate.nonce, phase: 'observed', observed: true }));
    await expect(readOfflinePhase(gate, 'observed')).rejects.toThrow('out of order');
  });
  it('rejects an unexpected stale file before accepting any phase', async () => {
    const { gate } = await setup(); await writeFile(join(gate.directory, 'old-run.json'), '{}');
    await expect(readOfflinePhase(gate, 'ready')).rejects.toThrow('Unexpected or stale');
    await expect(writeOfflinePhase(gate, 'ready')).rejects.toThrow('Unexpected or stale');
  });
  it('rejects outside/root directories, malformed nonces and directory symlinks or junctions', async () => {
    const { base, output, gate } = await setup(), outside = join(base, 'outside'), alias = join(output, 'linked-control');
    await mkdir(outside); await symlink(gate.directory, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(validateOfflineGate(output, outside, gate.nonce)).rejects.toThrow('ordinary fresh directory');
    await expect(validateOfflineGate(output, output, gate.nonce)).rejects.toThrow('ordinary fresh directory');
    await expect(validateOfflineGate(output, alias, gate.nonce)).rejects.toThrow('ordinary fresh directory');
    for (const nonce of ['', 'old', '00000000-0000-1000-8000-000000000001']) await expect(validateOfflineGate(output, gate.directory, nonce)).rejects.toThrow('nonce');
  });
  it('rejects linked receipts and never changes their outside target', async () => {
    const { base, gate } = await setup(), outside = join(base, 'outside-receipt.json');
    const content = JSON.stringify({ format: 1, nonce: gate.nonce, phase: 'ready', ready: true });
    await writeFile(outside, content);
    // A hardlink exercises the linked-file boundary on every platform without
    // Windows file-symlink privileges or a skipped test. Directory links above
    // separately cover symlinks/junctions.
    await link(outside, join(gate.directory, receiptFiles.ready));
    await expect(readOfflinePhase(gate, 'ready')).rejects.toThrow('bounded ordinary files');
    expect(await readFile(outside, 'utf8')).toBe(content);
  });
  it.each(['empty', 'oversized', 'directory', 'malformed'])('rejects %s phase files', async kind => {
    const { gate } = await setup(), file = join(gate.directory, receiptFiles.ready);
    if (kind === 'directory') await mkdir(file);
    else await writeFile(file, kind === 'empty' ? '' : kind === 'oversized' ? 'x'.repeat(4097) : '{invalid');
    await expect(readOfflinePhase(gate, 'ready')).rejects.toThrow();
  });
  it('rejects an oversized write before producing a receipt or temporary file', async () => {
    const { gate, output } = await setup();
    await expect(writeOfflinePhase(gate, 'ready', { detail: 'x'.repeat(4096) })).rejects.toThrow('bounded');
    expect(await readdir(gate.directory)).toEqual([]); expect(await readdir(output)).toHaveLength(1);
  });
  it('waits for a genuine matching phase and returns its receipt', async () => {
    const { gate } = await setup();
    const waiting = waitForOfflinePhase(gate, 'ready', { timeoutMs: 500, pollMs: 5 });
    await writeOfflinePhase(gate, 'ready', { activeRuns: 0 });
    expect(await waiting).toMatchObject({ nonce: gate.nonce, phase: 'ready', activeRuns: 0 });
  });
  it('times out within its configured finite phase budget', async () => {
    const { gate } = await setup();
    await expect(waitForOfflinePhase(gate, 'ready', { timeoutMs: 30, pollMs: 5 })).rejects.toThrow('bounded deadline');
  });
  it.each([{ timeoutMs: 0 }, { timeoutMs: 12 * 60_000 + 1 }, { timeoutMs: Infinity }, { pollMs: 0 }, { pollMs: 1001 }])('rejects unbounded wait options: %j', async options => {
    const { gate } = await setup();
    await expect(waitForOfflinePhase(gate, 'ready', options)).rejects.toThrow('finite bounded deadline');
  });
  it('rejects an already-aborted or inactive owner before accepting a valid receipt', async () => {
    const { gate } = await setup(); await writeOfflinePhase(gate, 'ready'); const controller = new AbortController(); controller.abort();
    await expect(waitForOfflinePhase(gate, 'ready', { signal: controller.signal })).rejects.toThrow('owning QA suite stopped');
    await expect(waitForOfflinePhase(gate, 'ready', { active: () => false })).rejects.toThrow('owning QA suite stopped');
  });
  it('wakes a pending poll on abort and removes its abort listener', async () => {
    const { gate } = await setup(), controller = new AbortController(); let armed!: () => void;
    const listening = new Promise<void>(resolve => { armed = resolve; });
    const original = controller.signal.addEventListener.bind(controller.signal);
    vi.spyOn(controller.signal, 'addEventListener').mockImplementation((...args) => { original(...args); if (args[0] === 'abort') armed(); });
    const removed = vi.spyOn(controller.signal, 'removeEventListener');
    const waiting = waitForOfflinePhase(gate, 'ready', { timeoutMs: 2000, pollMs: 1000, signal: controller.signal });
    await listening; controller.abort();
    await expect(waiting).rejects.toThrow('owning QA suite stopped'); expect(removed).toHaveBeenCalledWith('abort', expect.any(Function));
  });
  it('stops polling when the isolated suite becomes inactive', async () => {
    const { gate } = await setup(); let active = true;
    const waiting = waitForOfflinePhase(gate, 'ready', { timeoutMs: 500, pollMs: 5, active: () => active });
    active = false;
    await expect(waiting).rejects.toThrow('owning QA suite stopped');
  });
});
