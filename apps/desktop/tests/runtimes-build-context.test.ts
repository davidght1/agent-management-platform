import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderRunInput, ProviderRunResult } from '../../office-api/src/providers/index.js';
import { createDesktopRuntimes, type DesktopRuntimes } from '../src/runtimes.js';

// Controlled metadata/model/browser protocols and synthetic owner decisions.
// They establish context/permission boundaries, not genuine model capability.
const services: DesktopRuntimes[] = [], roots: string[] = [];
afterEach(async () => { for (const service of services.splice(0)) await service.dispose(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const lines = (message: unknown) => new Response(JSON.stringify({ message, done: true }) + '\n');
const finished = () => lines({ content: 'Controlled final response; owner review remains required.' });
const operation = (path: string, content = '') => lines({ role: 'assistant', content, tool_calls: [{ function: { name: 'check_html', arguments: { path, checks: [{ action: 'click', selector: '#add' }, { action: 'assert_text', selector: '#count', text: '1' }] } } }] });
const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Controlled fixture</title></head><body><button id="add">Add</button><output id="count">0</output><script>document.getElementById("add").onclick=()=>document.getElementById("count").textContent="1";</script><!--' + 'x'.repeat(9_000) + '--></body></html>';
function setup(modelInfo: Record<string, unknown>, chat: (body: Record<string, unknown>, turn: number) => Response = finished, build = true) {
  const root = mkdtempSync(join(tmpdir(), 'build-context-protocol-')); roots.push(root);
  const chats: Record<string, unknown>[] = [], browser = vi.fn(async () => ({ passed: true, checks: [{ name: 'Controlled browser response, not a genuine browser execution', passed: true }] }));
  const metadata = { capabilities: ['completion', 'tools'], model_info: modelInfo };
  const service = createDesktopRuntimes({ stateDirectory: join(root, 'runtime'), commands: { codex: null, 'claude-code': null }, baseEnvironment: {}, openExternal: async () => {}, browserCheck: browser, fetcher: async (url, init) => {
    expect(String(url).startsWith('http://127.0.0.1:11434/')).toBe(true);
    if (String(url).endsWith('/api/tags')) return Response.json({ models: [{ name: 'context:fixture' }] });
    if (String(url).endsWith('/api/show')) return Response.json(metadata);
    expect(String(url).endsWith('/api/chat')).toBe(true);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>; chats.push(body); return chat(body, chats.length);
  } }); services.push(service);
  const input: ProviderRunInput = { provider: 'ollama', runtime: 'ollama', model: 'context:fixture', apiKey: 'controlled-local-handle', instructions: 'OWNER-CONSTRAINT: preserve this exact request.', messages: [{ role: 'user', content: 'Controlled build context request.' }], requestId: randomUUID() };
  const projectId = randomUUID(), workerId = randomUUID(), scope = { projectId, workerId, workDirectory: join(root, 'workspace'), workspaceTools: build };
  mkdirSync(scope.workDirectory); writeFileSync(join(scope.workDirectory, 'index.html'), html);
  return { root, service, metadata, input, scope, chats, browser, id: `desktop_${input.requestId}` };
}
async function terminal(fixture: ReturnType<typeof setup>, input = fixture.input): Promise<ProviderRunResult> {
  let result: ProviderRunResult | undefined;
  await vi.waitFor(async () => { result = await fixture.service.poll({ ...input, providerSessionId: `desktop_${input.requestId}` }); expect(result.status).not.toBe('running'); }); return result!;
}

describe('explicit local build context budget from actual model metadata', () => {
  it.each([
    { info: {}, expected: 16_384 },
    { info: { 'fixture.context_length': '262144' }, expected: 16_384 },
    { info: { 'fixture.context_length': -1 }, expected: 16_384 },
    { info: { 'fixture.context_length': 8_192 }, expected: 8_192 },
    { info: { 'fixture.context_length': 24_576 }, expected: 16_384 },
    { info: { 'fixture.context_length': 32_767 }, expected: 16_384 },
    { info: { 'fixture.context_length': 32_768 }, expected: 32_768 },
    { info: { 'fixture.context_length': 262_144, 'secondary.context_length': 8_192 }, expected: 8_192 },
  ])('uses reported capacity conservatively without raising unknown/small models: %j', async ({ info, expected }) => {
    const fixture = setup(info); await fixture.service.start(fixture.input, fixture.scope);
    expect(await terminal(fixture)).toMatchObject({ status: 'completed' });
    expect(fixture.chats).toHaveLength(1); expect(fixture.chats[0]!.options).toEqual({ num_ctx: expected });
    expect(fixture.service.jobInfo(fixture.id)!.observations.join('\n')).toContain(`requested ${expected} tokens`);
  });
  it('keeps ordinary chat at 16k/30KB even for a model reporting much more context', async () => {
    const fixture = setup({ 'fixture.context_length': 262_144 }, finished, false); await fixture.service.start(fixture.input, fixture.scope);
    expect(await terminal(fixture)).toMatchObject({ status: 'completed' });
    expect(fixture.chats[0]!.options).toEqual({ num_ctx: 16_384 }); expect(fixture.chats[0]).not.toHaveProperty('tools');
    const oversized = { ...fixture.input, requestId: randomUUID(), instructions: 'x'.repeat(30_001) };
    await fixture.service.start(oversized, fixture.scope); expect(await terminal(fixture, oversized)).toMatchObject({ status: 'failed', error: expect.stringContaining('No prompt was sent') }); expect(fixture.chats).toHaveLength(1);
  });
  it('retains the complete 30–60KB history and repairs an invalid check path without bypassing check permission', async () => {
    const retained = 'Controlled full assistant history: ' + 'x'.repeat(30_000);
    const fixture = setup({ 'fixture.context_length': 262_144 }, (_body, turn) => turn === 1 ? operation('missing.html', retained) : turn === 2 ? operation('index.html') : finished());
    await fixture.service.start(fixture.input, fixture.scope);
    await vi.waitFor(() => expect(fixture.service.permissions()).toHaveLength(1));
    expect(fixture.chats).toHaveLength(2); expect(fixture.browser).not.toHaveBeenCalled();
    const body = fixture.chats[1]!, messages = body.messages as Array<Record<string, unknown>>;
    const bytes = Buffer.byteLength(JSON.stringify({ messages: body.messages, tools: body.tools }));
    expect(bytes).toBeGreaterThan(30_000); expect(bytes).toBeLessThanOrEqual(60_000);
    expect(messages[0]!.content).toContain(fixture.input.instructions); expect(messages.find(message => message.role === 'assistant')!.content).toBe(retained);
    expect(JSON.parse(String(messages.find(message => message.role === 'tool')!.content))).toMatchObject({ ok: false, error: expect.any(Object) });
    expect(body.options).toEqual({ num_ctx: 32_768 });
    await fixture.service.decidePermission(fixture.service.permissions()[0]!.id, 'allow-once');
    expect(await terminal(fixture)).toMatchObject({ status: 'completed' }); expect(fixture.chats).toHaveLength(3); expect(fixture.browser).toHaveBeenCalledOnce();
    expect(readFileSync(join(fixture.scope.workDirectory, 'index.html'), 'utf8')).toBe(html);
    const observations = fixture.service.jobInfo(fixture.id)!.observations.join('\n');
    expect(observations).toContain('model-reported limit 262144'); expect(observations).toContain(`${bytes} UTF-8 bytes; application cap 60000 bytes`); expect(observations).toContain('Full history retained; tokenization and RAM use depend on the model');
  });
  it.each([{}, { 'fixture.context_length': 8_192 }])('does not expand an unknown/small build enough to accept a 31KB request: %j', async info => {
    const fixture = setup(info); fixture.input.instructions = 'x'.repeat(31_000); await fixture.service.start(fixture.input, fixture.scope);
    expect(await terminal(fixture)).toMatchObject({ status: 'failed', error: expect.stringContaining('No prompt was sent') }); expect(fixture.chats).toEqual([]);
  });
  it('rejects over60KB of UTF-8 input before inference even when the model reports 262k', async () => {
    const fixture = setup({ 'fixture.context_length': 262_144 }); fixture.input.instructions = 'א'.repeat(30_001); await fixture.service.start(fixture.input, fixture.scope);
    expect(await terminal(fixture)).toMatchObject({ status: 'failed', error: expect.stringContaining('No prompt was sent') }); expect(fixture.chats).toEqual([]);
  });
  it('counts schema and JSON-escaping overhead against 60KB before the first inference', async () => {
    const fixture = setup({ 'fixture.context_length': 262_144 }); fixture.input.instructions = '"'.repeat(29_500); await fixture.service.start(fixture.input, fixture.scope);
    expect(await terminal(fixture)).toMatchObject({ status: 'failed', error: expect.stringContaining('complete build workflow context') }); expect(fixture.chats).toEqual([]);
  });
  it('stops before the next inference when complete retained tool history exceeds 60KB', async () => {
    const fixture = setup({ 'fixture.context_length': 262_144 }, () => operation('missing.html', 'x'.repeat(60_000))); await fixture.service.start(fixture.input, fixture.scope);
    expect(await terminal(fixture)).toMatchObject({ status: 'failed', error: expect.stringContaining('complete build workflow context') }); expect(fixture.chats).toHaveLength(1); expect(fixture.service.permissions()).toEqual([]);
  });
  it.each([{ 'fixture.context_length': 8_192 }, {}])('re-evaluates a lowered or missing reported capacity before sending the next full-history build turn: %j', async reduced => {
    const fixture = setup({ 'fixture.context_length': 262_144 }, () => { fixture.metadata.model_info = reduced; return operation('missing.html', 'x'.repeat(31_000)); });
    await fixture.service.start(fixture.input, fixture.scope);
    expect(await terminal(fixture)).toMatchObject({ status: 'failed', error: expect.stringContaining('complete build workflow context') }); expect(fixture.chats).toHaveLength(1);
    expect(fixture.service.jobInfo(fixture.id)!.observations.join('\n')).toContain(`requested ${Object.keys(reduced).length ? 8_192 : 16_384} tokens`);
  });
});
