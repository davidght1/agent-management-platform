import { randomUUID, createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderRunInput, ProviderRunResult } from '../../office-api/src/providers/index.js';
import { createDesktopRuntimes, type DesktopRuntimeOptions, type DesktopRuntimes, type JobScope } from './runtimes.js';

// All account/model/tool responses and decisions below are explicitly controlled
// protocol fixtures. They do not establish a live model result or owner approval.
const services: DesktopRuntimes[] = [], directories: string[] = [];
afterEach(async () => { for (const service of services.splice(0)) await service.dispose(); for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
const json = (value: unknown) => Response.json(value);
const lines = (events: unknown[]) => new Response(events.map(event => JSON.stringify(event)).join('\n') + '\n');
const metadata = { capabilities: ['completion', 'tools'], details: { family: 'controlled-fixture' } };
const tool = (name: string, args: unknown, index?: number) => ({ ...(index === undefined ? {} : { index }), function: { name, arguments: args } });
const calls = (...operations: unknown[]) => lines([{ message: { role: 'assistant', content: '', tool_calls: operations }, done: true }]);
const finished = (content = 'Controlled model response; inspect recorded check evidence.') => lines([{ message: { role: 'assistant', content }, done: true }]);
const html = '<!doctype html><html><head><title>Fixture</title></head><body><button id="add">Add</button><script>document.querySelector("#add").onclick=()=>document.body.dataset.clicked="yes";</script></body></html>';
function setup(chat: (body: Record<string, unknown>, init?: RequestInit) => Response | Promise<Response>, options: Partial<DesktopRuntimeOptions> = {}, modelMetadata = metadata) {
  const root = mkdtempSync(join(tmpdir(), 'ollama-workspace-protocol-')); directories.push(root);
  const chats: Record<string, unknown>[] = [];
  const service = createDesktopRuntimes({ stateDirectory: join(root, 'runtime'), commands: { codex: null, 'claude-code': null }, openExternal: async () => {}, fetcher: async (url, init) => {
    if (String(url).endsWith('/api/tags')) return json({ models: [{ name: 'fixture-tools:local' }] });
    if (String(url).endsWith('/api/show')) return json(modelMetadata);
    if (!String(url).endsWith('/api/chat')) throw new Error('Unexpected controlled fixture route.');
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>; chats.push(body); return chat(body, init);
  }, ...options });
  services.push(service);
  const input: ProviderRunInput = { provider: 'ollama', runtime: 'ollama', model: 'fixture-tools:local', apiKey: 'controlled-local-handle', instructions: 'Controlled workspace fixture instructions.', messages: [{ role: 'user', content: 'Controlled task.' }], requestId: randomUUID() };
  const scope: JobScope = { projectId: randomUUID(), workerId: randomUUID(), workDirectory: join(root, 'workspace'), workspaceTools: true };
  mkdirSync(scope.workDirectory, { mode: 0o700 });
  const id = `desktop_${input.requestId}`;
  return { service, input, scope, root, chats, id };
}
async function terminal(fixture: ReturnType<typeof setup>): Promise<ProviderRunResult> {
  let result: ProviderRunResult | undefined;
  await vi.waitFor(async () => { result = await fixture.service.poll({ ...fixture.input, providerSessionId: fixture.id }); expect(result.status).not.toBe('running'); });
  return result!;
}
async function decide(fixture: ReturnType<typeof setup>, decision: 'allow-once' | 'deny') {
  await vi.waitFor(() => expect(fixture.service.permissions()).toHaveLength(1));
  const permission = fixture.service.permissions()[0]!;
  expect(permission).toMatchObject({ jobId: fixture.id, projectId: fixture.scope.projectId, workerId: fixture.scope.workerId, provider: 'ollama' });
  await fixture.service.decidePermission(permission.id, decision);
}

describe('explicit Ollama workspace tool workflow (controlled protocol fixtures)', () => {
  it('attaches tools only to a trusted workflow and refuses absent actual tool capability before chat', async () => {
    const chat = vi.fn(() => finished()), fixture = setup(chat, {}, { capabilities: ['completion'], details: { family: 'fixture' } });
    await fixture.service.start(fixture.input, fixture.scope);
    expect(await terminal(fixture)).toMatchObject({ status: 'failed', error: expect.stringContaining('does not report tool support') });
    expect(chat).not.toHaveBeenCalled();
  });
  it('preserves ordinary chat behavior even for a tool-capable installed model', async () => {
    const fixture = setup(() => finished('Ordinary controlled chat.'));
    await fixture.service.start(fixture.input, { ...fixture.scope, workspaceTools: false });
    expect(await terminal(fixture)).toMatchObject({ status: 'completed', output: 'Ordinary controlled chat.' });
    expect(fixture.chats[0]).not.toHaveProperty('tools');
    expect(fixture.service.jobInfo(fixture.id)).not.toHaveProperty('workspaceTools');
  });
  it('binds a replayed request to the same tools mode', async () => {
    const fixture = setup(() => finished());
    await fixture.service.start(fixture.input, { ...fixture.scope, workspaceTools: false }); await terminal(fixture);
    await expect(fixture.service.start(fixture.input, fixture.scope)).rejects.toThrow('execution mode');
  });
  it('records only actually approved writes and exact source-bound static checks, retaining complete conversation history', async () => {
    let turn = 0;
    const fixture = setup(() => ++turn === 1 ? calls(tool('write_file', { path: 'index.html', content: html, expectedSha256: null })) : turn === 2 ? calls(tool('check_html', { path: 'index.html' })) : finished());
    await fixture.service.start(fixture.input, fixture.scope);
    await vi.waitFor(() => expect(fixture.service.permissions()).toHaveLength(1));
    expect(fixture.service.permissions()[0]?.description).toContain(html);
    expect(existsSync(join(fixture.scope.workDirectory, 'index.html'))).toBe(false);
    await decide(fixture, 'allow-once'); await decide(fixture, 'allow-once');
    expect(await terminal(fixture)).toMatchObject({ status: 'completed' });
    const digest = createHash('sha256').update(html).digest('hex'), info = fixture.service.jobInfo(fixture.id)!;
    expect(readFileSync(join(fixture.scope.workDirectory, 'index.html'), 'utf8')).toBe(html);
    expect(info.artifacts).toEqual([{ path: 'index.html', content: html, sha256: digest }]);
    expect(info.toolEvidence).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'file-write', sourceSha256: digest }), expect.objectContaining({ kind: 'html-static', sourceSha256: digest, status: 'passed' })]));
    expect(info.observations.join('\n')).not.toContain('product verified');
    const messages = fixture.chats[2]!.messages as Array<Record<string, unknown>>;
    expect(messages[0]?.content).toContain(fixture.input.instructions);
    expect(messages.filter(message => message.role === 'tool')).toHaveLength(2);
    expect(fixture.chats.every(body => Array.isArray(body.tools) && (body.tools as unknown[]).length === 4)).toBe(true);
  });
  it('does not silently truncate a large exact write approval', async () => {
    const source = 'Complete fixture text '.repeat(600);
    let turn = 0;
    const fixture = setup(() => ++turn === 1 ? calls(tool('write_file', { path: 'large.txt', content: source })) : finished());
    await fixture.service.start(fixture.input, fixture.scope);
    await vi.waitFor(() => expect(fixture.service.permissions()).toHaveLength(1));
    expect(fixture.service.permissions()[0]?.description).toContain(source);
    expect(fixture.service.permissions()[0]!.description.length).toBeGreaterThan(8_000);
    await decide(fixture, 'allow-once'); expect(await terminal(fixture)).toMatchObject({ status: 'completed' });
    expect(readFileSync(join(fixture.scope.workDirectory, 'large.txt'), 'utf8')).toBe(source);
  });
  it('stops after a denied operation, preserving denial evidence without writes or automatic retry', async () => {
    const fixture = setup(() => calls(tool('write_file', { path: 'index.html', content: html })));
    await fixture.service.start(fixture.input, fixture.scope); await decide(fixture, 'deny');
    expect(await terminal(fixture)).toMatchObject({ status: 'failed', error: expect.stringContaining('denied') });
    expect(existsSync(join(fixture.scope.workDirectory, 'index.html'))).toBe(false);
    expect(fixture.chats).toHaveLength(1);
    expect(fixture.service.jobInfo(fixture.id)?.toolEvidence).toEqual([expect.objectContaining({ status: 'denied' })]);
  });
  it('cancels a pending permission exactly once and late work cannot revive the run or write files', async () => {
    const fixture = setup(() => calls(tool('write_file', { path: 'index.html', content: html })));
    await fixture.service.start(fixture.input, fixture.scope);
    await vi.waitFor(() => expect(fixture.service.permissions()).toHaveLength(1));
    const permission = fixture.service.permissions()[0]!;
    await fixture.service.cancelJob!(fixture.id); await fixture.service.cancelJob!(fixture.id);
    expect(await terminal(fixture)).toMatchObject({ status: 'cancelled', error: expect.stringContaining('owner stopped') });
    expect(fixture.service.permissions()).toEqual([]);
    await expect(fixture.service.decidePermission(permission.id, 'allow-once')).rejects.toThrow('no longer waiting');
    expect(existsSync(join(fixture.scope.workDirectory, 'index.html'))).toBe(false);
    expect(fixture.chats).toHaveLength(1);
  });
  it('cancels an in-flight stream and ignores a late completed response from an abort-insensitive fixture', async () => {
    let release: (() => void) | undefined;
    const fixture = setup(() => new Response(new ReadableStream({ start(controller) { release = () => { controller.enqueue(new TextEncoder().encode('{"message":{"content":"Late answer"},"done":true}\n')); controller.close(); }; } })));
    await fixture.service.start(fixture.input, fixture.scope); await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const stopping = fixture.service.cancelJob!(fixture.id);
    expect(fixture.service.hasActiveWork()).toBe(true); expect(fixture.service.isJobActive!(fixture.id)).toBe(true);
    await expect(fixture.service.start({ ...fixture.input, requestId: randomUUID() }, fixture.scope)).rejects.toThrow('still stopping');
    release!(); await stopping;
    expect(fixture.service.hasActiveWork()).toBe(false); expect(fixture.service.isJobActive!(fixture.id)).toBe(false);
    expect(await terminal(fixture)).toMatchObject({ status: 'cancelled', output: '' });
  });
  it('retains operational busy state after an unconfirmed stream cancellation timeout and clears it only after actual teardown', async () => {
    let release: (() => void) | undefined;
    const fixture = setup(() => new Response(new ReadableStream({ start(controller) { release = () => { controller.enqueue(new TextEncoder().encode('{"done":true}\n')); controller.close(); }; } })), { stopTimeoutMs: 30 });
    await fixture.service.start(fixture.input, fixture.scope); await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    await expect(fixture.service.cancelJob!(fixture.id)).rejects.toThrow('teardown is not confirmed');
    expect(fixture.service.hasActiveWork()).toBe(true); expect(fixture.service.isJobActive!(fixture.id)).toBe(true);
    expect(await terminal(fixture)).toMatchObject({ status: 'cancelled' });
    await expect(fixture.service.start({ ...fixture.input, requestId: randomUUID() }, fixture.scope)).rejects.toThrow('still stopping');
    release!(); await vi.waitFor(() => expect(fixture.service.hasActiveWork()).toBe(false));
    await fixture.service.cancelJob!(fixture.id); expect(fixture.service.isJobActive!(fixture.id)).toBe(false);
  });
  it('holds the job slot until an abort-insensitive protected browser callback has torn down', async () => {
    let release: ((result: { passed: boolean; checks: Array<{ name: string; passed: boolean }> }) => void) | undefined;
    let entered = false;
    const fixture = setup(() => calls(tool('check_html', { path: 'index.html', checks: [{ action: 'click', selector: '#add' }, { action: 'assert_visible', selector: '#add' }] })), { browserCheck: async () => { entered = true; return await new Promise(resolve => { release = resolve; }); } });
    writeFileSync(join(fixture.scope.workDirectory, 'index.html'), html);
    await fixture.service.start(fixture.input, fixture.scope); await decide(fixture, 'allow-once'); await vi.waitFor(() => expect(entered).toBe(true));
    const stopping = fixture.service.cancelJob!(fixture.id);
    expect(fixture.service.hasActiveWork()).toBe(true); expect(fixture.service.isJobActive!(fixture.id)).toBe(true);
    release!({ passed: true, checks: [{ name: 'Controlled browser teardown', passed: true }] }); await stopping;
    expect(fixture.service.hasActiveWork()).toBe(false); expect(fixture.chats).toHaveLength(1); expect(await terminal(fixture)).toMatchObject({ status: 'cancelled' });
  });
  it('counts terminal-but-stopping jobs in the four-run operational limit', async () => {
    const releases: Array<() => void> = [];
    const fixture = setup(() => new Response(new ReadableStream({ start(controller) { releases.push(() => { controller.enqueue(new TextEncoder().encode('{"message":{"content":"Late controlled response"},"done":true}\n')); controller.close(); }); } })), { stopTimeoutMs: 30 });
    try {
      await fixture.service.start(fixture.input, fixture.scope);
      for (let index = 0; index < 3; index++) await fixture.service.start({ ...fixture.input, requestId: randomUUID() }, { ...fixture.scope, workerId: randomUUID(), workDirectory: join(fixture.root, `other-worker-${index}`) });
      await vi.waitFor(() => expect(releases).toHaveLength(4));
      await expect(fixture.service.cancelJob!(fixture.id)).rejects.toThrow('teardown is not confirmed');
      await expect(fixture.service.start({ ...fixture.input, requestId: randomUUID() }, { ...fixture.scope, workerId: randomUUID() })).rejects.toThrow('Four local runs are active or still stopping');
      expect(fixture.service.isJobActive!(fixture.id)).toBe(true);
    } finally { for (const release of releases) release(); }
    await vi.waitFor(() => expect(fixture.service.hasActiveWork()).toBe(false));
  });
  it('preserves unconfirmed shutdown state and operational busy status until the owned callback really ends', async () => {
    let release: (() => void) | undefined;
    const fixture = setup(() => new Response(new ReadableStream({ start(controller) { release = () => { controller.enqueue(new TextEncoder().encode('{"done":true}\n')); controller.close(); }; } })), { stopTimeoutMs: 30 });
    await fixture.service.start(fixture.input, fixture.scope); await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    try {
      await expect(fixture.service.dispose()).rejects.toThrow('not confirmed shutdown');
      expect(fixture.service.hasActiveWork()).toBe(true); expect(fixture.service.isJobActive!(fixture.id)).toBe(true);
      expect(await terminal(fixture)).toMatchObject({ status: 'cancelled', error: expect.stringContaining('teardown was not confirmed') });
      await expect(fixture.service.start({ ...fixture.input, requestId: randomUUID() }, fixture.scope)).rejects.toThrow('shutting down');
    } finally { release!(); }
    await vi.waitFor(() => expect(fixture.service.hasActiveWork()).toBe(false));
  });
  it('awaits the actual owned Codex stdio/process close event before confirming cancellation', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-stop-gate-protocol-')); directories.push(root);
    const metadataFile = join(root, 'metadata.json'), logFile = join(root, 'native.jsonl'), enteredFile = join(root, 'teardown-held'), releaseFile = join(root, 'release-teardown'), wrapperFile = join(root, 'native-with-stop-gate.mjs');
    writeFileSync(metadataFile, '{}'); writeFileSync(logFile, '');
    // An explicitly authored helper retains the owned stdio until released. This
    // makes child.kill() observably different from the child close event on all
    // platforms; neither fixture invokes provider inference or model commands.
    const helper = `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(enteredFile)},'controlled teardown gate');const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(releaseFile)})){clearInterval(timer);process.exit(0)}},10);setTimeout(()=>process.exit(0),5000);`;
    const protocolFixture = pathToFileURL(fileURLToPath(new URL('./runtimes/fixtures/native-protocol.mjs', import.meta.url))).href;
    writeFileSync(wrapperFile, `import {spawn} from 'node:child_process';const helper=spawn(process.execPath,['-e',${JSON.stringify(helper)}],{stdio:['ignore','inherit','inherit'],windowsHide:true});helper.unref();await import(${JSON.stringify(protocolFixture)});`);
    const service = createDesktopRuntimes({ stateDirectory: join(root, 'runtime'), commands: { codex: { command: process.execPath, args: [wrapperFile] }, 'claude-code': null }, openExternal: async () => {}, baseEnvironment: { ...process.env, FIXTURE_METADATA: metadataFile, FIXTURE_LOG: logFile }, fetcher: async () => { throw new Error('No network in controlled Codex teardown fixture.'); } }); services.push(service);
    const input: ProviderRunInput = { provider: 'openai', runtime: 'desktop-codex', model: 'fixture-codex', apiKey: 'controlled-native-handle', instructions: 'Controlled lifecycle fixture only.', messages: [{ role: 'user', content: 'permission' }], requestId: randomUUID() };
    const scope: JobScope = { projectId: randomUUID(), workerId: randomUUID(), workDirectory: join(root, 'worker'), expectedAccount: 'fixture@example.test' }, id = `desktop_${input.requestId}`;
    try {
      await service.start(input, scope); await vi.waitFor(() => { expect(service.permissions()).toHaveLength(1); expect(existsSync(enteredFile)).toBe(true); });
      const stopping = service.cancelJob!(id);
      expect(service.isJobActive!(id)).toBe(true); expect(service.hasActiveWork()).toBe(true);
      await expect(service.start({ ...input, requestId: randomUUID() }, scope)).rejects.toThrow('still stopping');
      writeFileSync(releaseFile, 'release controlled fixture'); await stopping;
      expect(service.isJobActive!(id)).toBe(false); expect(service.hasActiveWork()).toBe(false);
      expect(await service.poll({ ...input, providerSessionId: id })).toMatchObject({ status: 'cancelled' });
    } finally { writeFileSync(releaseFile, 'release controlled fixture cleanup'); }
  });
  it.each([
    { label: 'unknown tool', response: () => calls(tool('shell', { command: 'do-not-run' })), error: 'unavailable workspace tool' },
    { label: 'invalid argument JSON', response: () => calls(tool('write_file', '{broken')), error: 'invalid workspace tool arguments' },
    { label: 'ambiguous repeated index', response: () => calls(tool('write_file', { path: 'index.html', content: html }, 0), tool('write_file', { path: 'index.html', content: html }, 0)), error: 'repeated a tool-call index' },
    { label: 'missing completion event', response: () => lines([{ message: { tool_calls: [tool('write_file', { path: 'index.html', content: html })] } }]), error: 'without completion evidence' },
    { label: 'token-limited tool proposal', response: () => lines([{ message: { tool_calls: [tool('write_file', { path: 'index.html', content: html })] }, done: true, done_reason: 'length' }]), error: 'output token limit' },
    { label: 'remote stream', response: () => lines([{ remote_host: 'https://controlled-remote.invalid', message: { tool_calls: [tool('write_file', { path: 'index.html', content: html })] }, done: true }]), error: 'remote execution' },
  ])('rejects $label without executing any proposed operation', async ({ response, error }) => {
    const fixture = setup(response); await fixture.service.start(fixture.input, fixture.scope);
    expect(await terminal(fixture)).toMatchObject({ status: 'failed', error: expect.stringContaining(error) });
    expect(fixture.service.permissions()).toEqual([]); expect(existsSync(join(fixture.scope.workDirectory, 'index.html'))).toBe(false);
  });
  it('keeps failed tool evidence available to the model for a bounded authorized repair', async () => {
    let turn = 0;
    const fixture = setup(() => ++turn === 1 ? calls(tool('check_html', { path: 'index.html' })) : finished('The exact static check failed; repair remains required.'));
    writeFileSync(join(fixture.scope.workDirectory, 'index.html'), '<html><body>Incomplete');
    await fixture.service.start(fixture.input, fixture.scope);
    await decide(fixture, 'allow-once');
    expect(await terminal(fixture)).toMatchObject({ status: 'completed', output: expect.stringContaining('failed') });
    expect(fixture.service.jobInfo(fixture.id)?.toolEvidence).toEqual([expect.objectContaining({ kind: 'html-static', status: 'failed' })]);
    expect(JSON.stringify(fixture.chats[1]?.messages)).toContain('failed');
  });
  it('bounds repetitive tool turns without dropping the original constraints or silently retrying', async () => {
    const fixture = setup(() => calls(tool('read_file', { path: '../excluded.txt' })));
    await fixture.service.start(fixture.input, fixture.scope);
    expect(await terminal(fixture)).toMatchObject({ status: 'failed', error: expect.stringContaining('twelve-turn limit') });
    expect(fixture.chats).toHaveLength(12); expect(fixture.service.permissions()).toEqual([]);
    expect(JSON.stringify(fixture.chats.at(-1)?.messages)).toContain(fixture.input.instructions);
  });
  it('refuses an oversized tool-call batch atomically before requesting any owner decision', async () => {
    const fixture = setup(() => calls(...Array.from({ length: 41 }, () => tool('write_file', { path: 'index.html', content: html }))));
    await fixture.service.start(fixture.input, fixture.scope);
    expect(await terminal(fixture)).toMatchObject({ status: 'failed', error: expect.stringContaining('tool-operation budget') });
    expect(fixture.service.permissions()).toEqual([]); expect(existsSync(join(fixture.scope.workDirectory, 'index.html'))).toBe(false);
  });
  it('counts full tool schemas and history against the input context without trimming owner constraints', async () => {
    const fixture = setup(() => finished()); fixture.input.instructions = 'Required constraint. '.repeat(1_350);
    await fixture.service.start(fixture.input, fixture.scope);
    expect(await terminal(fixture)).toMatchObject({ status: 'failed', error: expect.stringContaining('complete build workflow context') });
    expect(fixture.chats).toEqual([]);
  });
  it('rechecks local tool metadata between turns and stops before a later remote inference route', async () => {
    const currentMetadata: typeof metadata & { remote_host?: string } = { ...metadata };
    const fixture = setup(() => { currentMetadata.remote_host = 'https://controlled-remote.invalid'; return calls(tool('read_file', { path: '../excluded.txt' })); }, {}, currentMetadata);
    await fixture.service.start(fixture.input, fixture.scope);
    expect(await terminal(fixture)).toMatchObject({ status: 'failed', error: expect.stringContaining('no longer has verified local') });
    expect(fixture.chats).toHaveLength(1); expect(fixture.service.permissions()).toEqual([]);
  });
  it('does not silently switch loopback services between build turns', async () => {
    let port = 45_001;
    const fixture = setup(() => { port = 45_002; return calls(tool('read_file', { path: '../excluded.txt' })); }, { getOllamaBaseUrl: () => `http://127.0.0.1:${port}` });
    await fixture.service.start(fixture.input, fixture.scope);
    expect(await terminal(fixture)).toMatchObject({ status: 'failed', error: expect.stringContaining('endpoint changed') }); expect(fixture.chats).toHaveLength(1);
  });
  it('persists approved artifacts and evidence across runtime restart without resuming work', async () => {
    let turn = 0;
    const fixture = setup(() => ++turn === 1 ? calls(tool('write_file', { path: 'index.html', content: html })) : turn === 2 ? calls(tool('check_html', { path: 'index.html' })) : finished());
    await fixture.service.start(fixture.input, fixture.scope); await decide(fixture, 'allow-once'); await decide(fixture, 'allow-once'); await terminal(fixture);
    const before = fixture.service.jobInfo(fixture.id); await fixture.service.dispose();
    expect(before?.artifacts).toEqual([expect.objectContaining({ path: 'index.html', content: html })]);
    const restored = createDesktopRuntimes({ stateDirectory: join(fixture.root, 'runtime'), commands: { codex: null, 'claude-code': null }, openExternal: async () => {}, fetcher: async () => { throw new Error('Restart must not send inference.'); } }); services.push(restored);
    expect(restored.jobInfo(fixture.id)).toEqual(before); expect(restored.hasActiveWork()).toBe(false);
    expect(await restored.poll({ ...fixture.input, providerSessionId: fixture.id })).toMatchObject({ status: 'completed' });
  });
});
