import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OUTPUT_SIZE_WARNING } from '@amp/office-contracts';
import { createDesktopRuntimes, type DesktopClaudeQuery, type DesktopRuntimes } from './runtimes.js';

// Controlled local protocols and synthetic decisions, never provider inference,
// real auth files or an owner's Office. Every fixture owns its scratch directory.
const services: DesktopRuntimes[] = [], directories: string[] = [];
afterEach(async () => { for (const service of services.splice(0)) await service.dispose(); vi.useRealTimers(); for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
async function settled(predicate: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 2_000; i++) { if (await predicate()) return; await Promise.resolve(); }
  throw new Error('Controlled stream did not settle');
}
function setup(delayedAbort = false, historyStatus: 'completed' | 'cancelled' = 'completed') {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const directory = mkdtempSync(join(tmpdir(), 'runtime-checkpoint-fixture-')); directories.push(directory);
  const ledger = join(directory, 'jobs.json'), encoder = new TextEncoder();
  const historicRequest = randomUUID(), history = { id: `desktop_${historicRequest}`, requestId: historicRequest, provider: 'ollama', projectId: randomUUID(), workerId: randomUUID(), workDirectory: join(directory, 'historic'), status: historyStatus, output: 'Historic exact output', error: historyStatus === 'cancelled' ? 'Historic cancellation reason' : null, observations: [], createdAt: '2026-01-01T00:00:00.000Z' };
  writeFileSync(ledger, JSON.stringify({ version: 1, jobs: [history], sessions: {} }));
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let releaseAbort = () => {};
  const service = createDesktopRuntimes({ stateDirectory: directory, commands: { codex: null, 'claude-code': null }, baseEnvironment: {}, openExternal: async () => {}, fetcher: async (url, options) => {
    if (String(url).endsWith('/api/tags')) return Response.json({ models: [{ name: 'checkpoint:fixture', capabilities: ['completion'] }] });
    if (String(url).endsWith('/api/show')) return Response.json({ capabilities: ['completion'] });
    expect(String(url)).toBe('http://127.0.0.1:11434/api/chat');
    return new Response(new ReadableStream({ start(stream) { controller = stream; options?.signal?.addEventListener('abort', () => { const stop = () => { try { stream.error(new Error('Controlled abort')); } catch { /* Already closed. */ } }; if (delayedAbort) releaseAbort = stop; else stop(); }, { once: true }); } }));
  } }); services.push(service);
  const request = { provider: 'ollama' as const, runtime: 'ollama' as const, model: 'checkpoint:fixture', apiKey: 'synthetic-local-handle', instructions: 'Controlled checkpoint fixture.', messages: [{ role: 'user' as const, content: 'Synthetic request.' }], requestId: randomUUID() };
  const projectId = randomUUID(), workerId = randomUUID(), id = `desktop_${request.requestId}`;
  const snapshot = () => JSON.parse(readFileSync(ledger, 'utf8')) as { jobs: Array<{ id: string; status: string; output: string; error: string | null }> };
  const saved = () => snapshot().jobs.find(job => job.id === id)!;
  const poll = () => service.poll({ ...request, providerSessionId: id });
  const push = (content: string, done = false) => controller!.enqueue(encoder.encode(JSON.stringify({ message: { content }, done }) + '\n'));
  const start = async () => { await service.start(request, { projectId, workerId, workDirectory: join(directory, projectId, workerId) }); await settled(() => !!controller); };
  const finish = async () => { push('', true); controller!.close(); await settled(async () => (await poll()).status !== 'running'); };
  return { directory, ledger, history, service, request, id, saved, snapshot, poll, push, start, finish, releaseAbort: () => releaseAbort() };
}

async function nativePermission() {
  const directory = mkdtempSync(join(tmpdir(), 'native-checkpoint-permission-')); directories.push(directory);
  const metadata = join(directory, 'metadata.json'), log = join(directory, 'native.jsonl'); writeFileSync(metadata, '{}'); writeFileSync(log, '');
  const nativeSession = randomUUID(); let behavior: string | undefined, closes = 0;
  const query: DesktopClaudeQuery = ({ prompt, options }) => Object.assign((async function* () {
    if (typeof prompt !== 'string') for await (const message of prompt) { expect(message).toBeDefined(); break; }
    yield { type: 'system', subtype: 'init', session_id: nativeSession };
    for (let i = 0; i < 10; i++) yield { type: 'stream_event', session_id: nativeSession, event: { delta: { type: 'text_delta', text: 'x' } } };
    behavior = (await options.canUseTool('Bash', { command: 'synthetic-never-executed' }, { signal: options.abortController.signal, toolUseID: 'synthetic-permission' })).behavior;
    yield { type: 'result', subtype: 'success', result: 'Controlled native command decision: ' + behavior };
  })(), { accountInfo: async () => ({ apiProvider: 'firstParty', apiKeySource: 'none', email: 'synthetic@example.test' }), supportedModels: async () => [], close: () => { closes++; options.abortController.abort(); } });
  const service = createDesktopRuntimes({ stateDirectory: directory, commands: { codex: null, 'claude-code': { command: process.execPath, args: [fileURLToPath(new URL('./runtimes/fixtures/native-protocol.mjs', import.meta.url))] } }, baseEnvironment: { ...process.env, FIXTURE_METADATA: metadata, FIXTURE_LOG: log }, testOnlyClaudeSubscription: true, claudeQuery: query, openExternal: async () => {} }); services.push(service);
  const request = { provider: 'anthropic' as const, runtime: 'desktop-claude' as const, model: 'synthetic-claude', apiKey: 'synthetic-local-handle', instructions: 'Controlled native permission.', messages: [{ role: 'user' as const, content: 'Synthetic permission request.' }], requestId: randomUUID() };
  const projectId = randomUUID(), workerId = randomUUID(); await service.start(request, { projectId, workerId, workDirectory: join(directory, projectId, workerId), expectedAccount: 'synthetic@example.test' });
  await vi.waitFor(() => expect(service.permissions()).toHaveLength(1));
  const ledger = join(directory, 'jobs.json'), id = `desktop_${request.requestId}`;
  return { service, directory, nativeSession, ledger, id, poll: () => service.poll({ ...request, providerSessionId: id }), outcome: () => ({ behavior, closes }), snapshot: () => JSON.parse(readFileSync(ledger, 'utf8')) };
}

describe('bounded streaming checkpoints (controlled local protocols)', () => {
  it('keeps burst output immediately visible, checkpoints at 250ms, and retains exact historic receipts', async () => {
    const fixture = setup(); await fixture.start();
    expect(fixture.saved().status).toBe('running'); // reservation is already durable
    for (let i = 0; i < 100; i++) fixture.push('x');
    await settled(async () => (await fixture.poll()).output.length === 100);
    expect(fixture.saved().output).toBe('');
    await vi.advanceTimersByTimeAsync(249); expect(fixture.saved().output).toBe('');
    await vi.advanceTimersByTimeAsync(1); expect(fixture.saved().output).toBe('x'.repeat(100));
    expect(fixture.snapshot().jobs.find(job => job.id === fixture.history.id)).toEqual(fixture.history);
  });
  it('flushes the complete terminal response immediately and leaves no delayed write', async () => {
    const fixture = setup(); await fixture.start(); fixture.push('Final response'); await fixture.finish();
    expect(fixture.saved()).toMatchObject({ status: 'completed', output: 'Final response' });
    const terminal = readFileSync(fixture.ledger, 'utf8'); await vi.advanceTimersByTimeAsync(1_000);
    expect(readFileSync(fixture.ledger, 'utf8')).toBe(terminal); expect(vi.getTimerCount()).toBe(0);
  });
  it('flushes cancellation before teardown and cancels its pending checkpoint', async () => {
    const fixture = setup(); await fixture.start(); fixture.push('Visible partial'); await settled(async () => (await fixture.poll()).output === 'Visible partial');
    await fixture.service.cancelJob!(fixture.id);
    expect(fixture.saved()).toMatchObject({ status: 'cancelled', output: 'Visible partial' });
    const terminal = readFileSync(fixture.ledger, 'utf8'); await vi.advanceTimersByTimeAsync(1_000);
    expect(readFileSync(fixture.ledger, 'utf8')).toBe(terminal); expect(fixture.service.hasActiveWork()).toBe(false); expect(vi.getTimerCount()).toBe(0);
  });
  it('flushes shutdown immediately and never queues another checkpoint after disposal', async () => {
    const fixture = setup(); await fixture.start(); fixture.push('Shutdown partial'); await settled(async () => (await fixture.poll()).output === 'Shutdown partial');
    await fixture.service.dispose();
    expect(fixture.saved()).toMatchObject({ status: 'cancelled', output: 'Shutdown partial' });
    const terminal = readFileSync(fixture.ledger, 'utf8'); await vi.advanceTimersByTimeAsync(1_000);
    expect(readFileSync(fixture.ledger, 'utf8')).toBe(terminal); expect(vi.getTimerCount()).toBe(0);
  });
  it('catches a transient timer disk failure, exposes a safe warning and clears it only after a successful flush', async () => {
    const fixture = setup(); await fixture.start(); fixture.push('First'); await settled(async () => (await fixture.poll()).output === 'First');
    mkdirSync(fixture.ledger + '.tmp'); // exact owned synthetic filesystem fault
    await vi.advanceTimersByTimeAsync(250);
    expect(await fixture.poll()).toMatchObject({ status: 'running', output: 'First', error: expect.stringContaining('checkpoint could not be saved') });
    expect((await fixture.poll()).error).not.toContain(fixture.directory); expect(fixture.saved().output).toBe('');
    rmSync(fixture.ledger + '.tmp', { recursive: true }); fixture.push(' second'); await settled(async () => (await fixture.poll()).output === 'First second');
    expect((await fixture.poll()).error).toContain('checkpoint could not be saved');
    await vi.advanceTimersByTimeAsync(250); expect((await fixture.poll()).error).toBeNull(); expect(fixture.saved().output).toBe('First second');
    await fixture.finish(); expect(fixture.saved().status).toBe('completed');
  });
  it('preserves UTF-8 output limits and incomplete-output diagnostics through the final flush', async () => {
    const fixture = setup(); await fixture.start(); fixture.push('א'.repeat(50_000)); await fixture.finish();
    expect(Buffer.byteLength(fixture.saved().output)).toBeLessThanOrEqual(80_000);
    expect(fixture.saved()).toMatchObject({ status: 'completed', error: OUTPUT_SIZE_WARNING });
    expect(fixture.saved().output).not.toContain('\uFFFD');
  });
  it('does not reserve a phantom active job when initial persistence fails, and allows the same explicit request after recovery', async () => {
    const fixture = setup(); mkdirSync(fixture.ledger + '.tmp');
    try {
      await expect(fixture.start()).rejects.toThrow('Durability is not confirmed');
      expect(fixture.service.jobInfo(fixture.id)).toBeUndefined(); expect(fixture.service.hasActiveWork()).toBe(false);
      expect(fixture.snapshot().jobs).toEqual([fixture.history]);
    } finally { rmSync(fixture.ledger + '.tmp', { recursive: true, force: true }); }
    await fixture.start(); fixture.push('Recovered explicit request'); await fixture.finish();
    expect(fixture.saved()).toMatchObject({ status: 'completed', output: 'Recovered explicit request' });
  });
  it('aborts cancellation despite a persistent disk failure and retains its operational slot until actual teardown', async () => {
    const fixture = setup(true); await fixture.start(); fixture.push('Unsaved partial'); await settled(async () => (await fixture.poll()).output === 'Unsaved partial');
    mkdirSync(fixture.ledger + '.tmp');
    try {
      const stopping = fixture.service.cancelJob!(fixture.id);
      expect(fixture.service.isJobActive!(fixture.id)).toBe(true); expect(fixture.service.hasActiveWork()).toBe(true);
      fixture.releaseAbort(); await expect(stopping).rejects.toThrow('Durability is not confirmed');
      expect(fixture.service.hasActiveWork()).toBe(false); expect(await fixture.poll()).toMatchObject({ status: 'cancelled', error: expect.stringContaining('Durability is not confirmed') });
      expect(fixture.saved().status).toBe('running'); expect(vi.getTimerCount()).toBe(0);
    } finally { rmSync(fixture.ledger + '.tmp', { recursive: true, force: true }); }
  });
  it('observes a persistent terminal-save rejection without reporting a completed durable receipt or leaving active work', async () => {
    const fixture = setup(); await fixture.start(); fixture.push('Final unsaved text'); mkdirSync(fixture.ledger + '.tmp');
    try {
      await fixture.finish();
      await settled(async () => (await fixture.poll()).status === 'failed' && !!(await fixture.poll()).error?.includes('Durability is not confirmed'));
      expect(fixture.service.hasActiveWork()).toBe(false); expect(fixture.saved().status).toBe('running'); expect(vi.getTimerCount()).toBe(0);
    } finally { rmSync(fixture.ledger + '.tmp', { recursive: true, force: true }); }
  });
  it('finishes owned shutdown even when its state file cannot be written', async () => {
    const fixture = setup(false, 'cancelled'); await fixture.start(); fixture.push('Shutdown unsaved'); await settled(async () => (await fixture.poll()).output === 'Shutdown unsaved'); mkdirSync(fixture.ledger + '.tmp');
    try {
      await expect(fixture.service.dispose()).rejects.toThrow('Durability is not confirmed');
      expect(fixture.service.hasActiveWork()).toBe(false); expect(await fixture.poll()).toMatchObject({ status: 'cancelled', error: expect.stringContaining('Durability is not confirmed') });
      expect((await fixture.service.poll({ ...fixture.request, providerSessionId: fixture.history.id })).error).toBe('Historic cancellation reason');
      expect(vi.getTimerCount()).toBe(0);
    } finally { rmSync(fixture.ledger + '.tmp', { recursive: true, force: true }); }
  });
  it('flushes pending native text before exposing a permission and preserves the native session binding', async () => {
    const fixture = await nativePermission(), snapshot = fixture.snapshot();
    expect(snapshot.jobs[0]).toMatchObject({ output: 'x'.repeat(10), nativeSessionId: fixture.nativeSession, status: 'running' });
    expect(Object.values(snapshot.sessions)).toContain(fixture.nativeSession);
    await fixture.service.decidePermission(fixture.service.permissions()[0]!.id, 'deny');
    await vi.waitFor(async () => expect((await fixture.poll()).status).toBe('completed'));
  });
  it('settles an undurable permission decision as denial and observes the failed background write', async () => {
    const fixture = await nativePermission(); mkdirSync(fixture.ledger + '.tmp');
    try {
      await expect(fixture.service.decidePermission(fixture.service.permissions()[0]!.id, 'allow-once')).rejects.toThrow('Durability is not confirmed');
      await vi.waitFor(() => expect(fixture.outcome().behavior).toBe('deny'));
      await vi.waitFor(async () => expect(await fixture.poll()).toMatchObject({ status: 'failed', error: expect.stringContaining('Durability is not confirmed') }));
      expect(fixture.service.hasActiveWork()).toBe(false); expect(fixture.service.permissions()).toEqual([]); expect(fixture.snapshot().jobs[0].status).toBe('running');
    } finally { rmSync(fixture.ledger + '.tmp', { recursive: true, force: true }); }
    await fixture.service.dispose();
    expect(fixture.snapshot().jobs[0].observations.some((item: string) => item.includes('Owner allowed'))).toBe(false);
    expect(fixture.snapshot().jobs[0].observations.some((item: string) => item.includes('denied because its decision could not be saved'))).toBe(true);
  });
  it('denies and settles pending native permission during a disk-failed shutdown, still closing its owned query', async () => {
    const fixture = await nativePermission(); mkdirSync(fixture.ledger + '.tmp');
    try {
      await expect(fixture.service.dispose()).rejects.toThrow('Durability is not confirmed');
      expect(fixture.outcome().behavior).toBe('deny'); expect(fixture.outcome().closes).toBeGreaterThan(0);
      expect(fixture.service.hasActiveWork()).toBe(false); expect(fixture.service.permissions()).toEqual([]);
      expect(await fixture.poll()).toMatchObject({ status: 'cancelled', error: expect.stringContaining('Durability is not confirmed') });
    } finally { rmSync(fixture.ledger + '.tmp', { recursive: true, force: true }); }
  });
});
