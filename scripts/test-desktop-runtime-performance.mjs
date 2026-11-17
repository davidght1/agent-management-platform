import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir, loadavg } from 'node:os';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';

// Bounded local protocol fixtures, not genuine model or provider evidence.
// Every file belongs to this fresh scratch profile; native commands are absent.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = process.env.AMP_RUNTIME_PERFORMANCE_OUTPUT ? resolve(process.env.AMP_RUNTIME_PERFORMANCE_OUTPUT) : await mkdtemp(join(tmpdir(), 'agent-office-runtime-performance-'));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(output, 'profile-'));
const bundle = join(profile, 'runtime-adapter.mjs');
const sourcePath = join(root, 'apps/desktop/src/runtimes.ts'), baselineRevision = process.env.AMP_RUNTIME_PERFORMANCE_BASELINE_GIT_REV;
if (baselineRevision) assert.match(baselineRevision, /^[a-f0-9]{7,40}$/i);
const source = baselineRevision ? execFileSync('git', ['show', `${baselineRevision}:apps/desktop/src/runtimes.ts`], { cwd: root, encoding: 'utf8' }) : await readFile(sourcePath, 'utf8');
await build({ stdin: { contents: source, resolveDir: dirname(sourcePath), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', target: 'node24', outfile: bundle });
const { createDesktopRuntimes } = await import(pathToFileURL(bundle).href);
const evidence = { mode: 'synthetic-native-ledger-and-stream-load', providerInferenceTested: false, baselineRevision: baselineRevision ?? null, sourceSha256: createHash('sha256').update(source).digest('hex'), startedAt: new Date().toISOString(), datasets: [], assertions: [], errors: [], limitations: ['Injected Ollama protocol; not a real model, inference speed or provider reliability test.', 'Streaming is delivered immediately to measure application overhead under a burst. History output is 8,000 bytes per run, below the 80,000-byte cap.', 'Other QA agents may compete for CPU; these are observed timings, not universal speed promises.', 'Process CPU counters exclude scheduling wait. fsWrite counts OS block-output operations and is platform-specific.'] };
const encoder = new TextEncoder(); let service;
const check = (value, title) => { assert.ok(value, title); evidence.assertions.push(title); console.info(`PASS ${title}`); };
const input = () => ({ provider: 'ollama', runtime: 'ollama', model: 'synthetic:fixture', apiKey: 'desktop:synthetic-local-handle', instructions: 'Synthetic controlled protocol only.', messages: [{ role: 'user', content: 'Controlled response fixture.' }], requestId: randomUUID() });
const scope = directory => { const projectId = randomUUID(), workerId = randomUUID(); return { projectId, workerId, workDirectory: join(directory, projectId, workerId) }; };
async function terminal(request) {
  const end = performance.now() + 60_000;
  while (performance.now() < end) { const result = await service.poll({ ...request, providerSessionId: `desktop_${request.requestId}` }); if (result.status !== 'running') return result; await new Promise(resolve => setTimeout(resolve, 2)); }
  throw new Error('Controlled protocol failed to terminate within 60 seconds');
}
try {
  for (const history of [0, 200, 1_000]) {
    const directory = join(profile, `history-${history}`); await mkdir(directory);
    const jobs = Array.from({ length: history }, () => { const requestId = randomUUID(); return { id: `desktop_${requestId}`, requestId, provider: 'ollama', ...scope(directory), status: 'completed', output: 'x'.repeat(8_000), error: null, observations: [], createdAt: '2026-01-01T00:00:00.000Z' }; });
    await writeFile(join(directory, 'jobs.json'), JSON.stringify({ version: 1, jobs, sessions: {} }));
    let mode = 'stream', chats = 0, aborted = 0;
    const fetcher = async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path === '/api/tags') return Response.json({ models: [{ name: 'synthetic:fixture', capabilities: ['completion'] }] });
      if (path === '/api/show') return Response.json({ capabilities: ['completion'], model_info: { 'fixture.context_length': 32_768 } });
      assert.equal(path, '/api/chat'); chats++;
      if (mode === 'hold') return new Response(new ReadableStream({ start(controller) { options.signal.addEventListener('abort', () => { aborted++; controller.error(new Error('Controlled fixture abort')); }, { once: true }); } }));
      return new Response(new ReadableStream({ start(controller) { for (let i = 0; i < 64; i++) controller.enqueue(encoder.encode(JSON.stringify({ message: { content: 'x'.repeat(1_000) }, done: i === 63 }) + '\n')); controller.close(); } }));
    };
    if (global.gc) global.gc(); const before = process.memoryUsage(), start = performance.now();
    service = createDesktopRuntimes({ stateDirectory: directory, commands: { codex: null, 'claude-code': null }, baseEnvironment: {}, openExternal: async () => { throw new Error('No external auth in performance fixture'); }, fetcher });
    const initializeMs = performance.now() - start, request = input(), runStart = performance.now(), streamCpuStart = process.cpuUsage(), streamResourceStart = process.resourceUsage();
    const timerScheduled = performance.now(); let timerDelayMs; const timer = new Promise(resolve => setTimeout(() => { timerDelayMs = performance.now() - timerScheduled; resolve(); }, 10));
    await service.start(request, scope(directory)); const result = await terminal(request); await timer;
    check(result.status === 'completed' && result.output.length === 64_000, `${history}: bounded 64-chunk output is intact`);
    const streamMs = performance.now() - runStart;
    const streamCpu = process.cpuUsage(streamCpuStart), streamResource = process.resourceUsage();
    mode = 'hold'; const active = [];
    for (let i = 0; i < 4; i++) { const request = input(); await service.start(request, scope(directory)); active.push(request); }
    const waitEnd = performance.now() + 5_000; while (chats < 5 && performance.now() < waitEnd) await new Promise(resolve => setTimeout(resolve, 2));
    await assert.rejects(() => service.start(input(), scope(directory)), /Four local runs/);
    check(true, `${history}: fifth concurrent local run is rejected before dispatch`);
    const cancellationStart = performance.now(); await Promise.all(active.map(request => service.cancelJob(`desktop_${request.requestId}`)));
    check(aborted === 4 && !service.hasActiveWork(), `${history}: four loaded streams cancel and release their owned slots`);
    const cancellationMs = performance.now() - cancellationStart;
    const oversized = input(); oversized.messages[0].content = 'x'.repeat(100_000); await service.start(oversized, scope(directory)); const rejected = await terminal(oversized);
    check(rejected.status === 'failed' && /context budget/.test(rejected.error) && chats === 5, `${history}: oversized context fails before sending inference`);
    if (global.gc) global.gc();
    const dataset = { history, initializeMs, streamMs, streamCpuMs: { user: streamCpu.user / 1e3, system: streamCpu.system / 1e3 }, streamBlockOutputs: streamResource.fsWrite - streamResourceStart.fsWrite, tenMsTimerObservedDelayMs: timerDelayMs, cancellationMs, ledgerBytes: (await stat(join(directory, 'jobs.json'))).size, before, after: process.memoryUsage(), loadAverage: loadavg() }; evidence.datasets.push(dataset); console.info(JSON.stringify(dataset));
    await service.dispose(); service = undefined;
  }
} catch (error) { evidence.errors.push(error.stack ?? String(error)); throw error; }
finally { if (service) await service.dispose(); evidence.finishedAt = new Date().toISOString(); await writeFile(join(output, 'runtime-performance-evidence.json'), JSON.stringify(evidence, null, 2)); await rm(profile, { recursive: true, force: true }); console.info(`Runtime performance evidence: ${join(output, 'runtime-performance-evidence.json')}`); }
