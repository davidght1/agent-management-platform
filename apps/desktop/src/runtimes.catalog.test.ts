import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderRunInput } from '../../office-api/src/providers/index.js';
import { createDesktopRuntimes, type DesktopRuntimes } from './runtimes.js';
import { CodexRpc, type RpcRecord } from './runtimes/rpc.js';

const fixtureFile = fileURLToPath(new URL('./runtimes/fixtures/native-protocol.mjs', import.meta.url));
const services: DesktopRuntimes[] = [], roots: string[] = [];
afterEach(async () => { for (const service of services.splice(0)) await service.dispose(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks(); });
const json = (value: unknown) => new Response(JSON.stringify(value));
function codexFixture() {
  const root = mkdtempSync(join(tmpdir(), 'office-catalog-protocol-')); roots.push(root);
  const metadataFile = join(root, 'metadata.json'), logFile = join(root, 'protocol.jsonl');
  writeFileSync(metadataFile, '{}'); writeFileSync(logFile, '');
  const state = { account: { type: 'chatgpt', email: 'fixture@example.test', planType: 'pro', workspaceName: 'Workspace A', accountId: 'account-a' } as RpcRecord, routingId: undefined as string | undefined, accountFailure: false, listFailure: false };
  const modelLists: RpcRecord[] = [];
  const transports: CodexRpc[] = [];
  let list: (params: RpcRecord) => RpcRecord = () => ({ data: [{ model: 'fixture-codex', displayName: 'Native fixture model', description: 'Metadata from the native protocol fixture.', isDefault: true }], nextCursor: null });
  const original = CodexRpc.prototype.request;
  vi.spyOn(CodexRpc.prototype, 'request').mockImplementation(async function (this: CodexRpc, method, params = {}, timeout) {
    if (method === 'account/read') { if (!transports.includes(this)) transports.push(this); if (state.accountFailure) throw new Error('Unshown fixture account failure.'); return { account: state.account, ...(state.routingId ? { workspaceRouting: { chatgptAccountId: state.routingId } } : {}) }; }
    if (method === 'model/list') { modelLists.push(params); if (state.listFailure) throw new Error('Unshown fixture model failure.'); return list(params); }
    return original.call(this, method, params, timeout);
  });
  const service = createDesktopRuntimes({ stateDirectory: join(root, 'runtime'), commands: { codex: { command: process.execPath, args: [fixtureFile] }, 'claude-code': null }, openExternal: async () => {}, baseEnvironment: { ...process.env, FIXTURE_LOG: logFile, FIXTURE_METADATA: metadataFile }, fetcher: async () => { throw new Error('No Ollama in native Codex fixture.'); } });
  services.push(service);
  return { service, root, state, modelLists, transports, setList: (handler: typeof list) => { list = handler; }, notifyAccountChanged: () => { for (const transport of transports) for (const listener of transport.notifications) listener('account/updated', {}); }, logs: () => readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as RpcRecord) };
}
const codex = async (service: DesktopRuntimes) => (await service.refreshModels()).find(provider => provider.provider === 'codex')!;

describe('account-bound native Codex catalog discovery (controlled protocol fixtures)', () => {
  it('uses all visible native pages and projects provider labels rather than a hard-coded list', async () => {
    const fixture = codexFixture();
    fixture.setList(params => {
      const page = params.cursor === undefined ? 0 : 1;
      return { data: Array.from({ length: page ? 37 : 100 }, (_, index) => ({ id: `internal-${page}-${index}`, model: `native-${page * 100 + index}`, displayName: `Native ${page * 100 + index}`, isDefault: !page && !index })), nextCursor: page ? null : 'native-next-page' };
    });
    const provider = await codex(fixture.service);
    expect(provider.models).toHaveLength(137); expect(provider.models.at(-1)).toBe('native-136');
    expect(provider.modelDescriptors?.[0]).toMatchObject({ id: 'native-0', displayName: 'Native 0', isDefault: true });
    expect(provider.modelCatalog).toMatchObject({ status: 'fresh', checkedAt: expect.any(String), message: expect.stringContaining('upstream cache') });
    expect(fixture.modelLists).toEqual([{ limit: 100, includeHidden: false }, { limit: 100, includeHidden: false, cursor: 'native-next-page' }]);
  });

  it('preserves verified authentication and the last good same-account catalog when listing fails', async () => {
    const fixture = codexFixture(), initial = await codex(fixture.service);
    fixture.state.listFailure = true;
    const stale = await codex(fixture.service);
    expect(stale).toMatchObject({ authenticated: true, status: 'ready', authMode: 'subscription', account: 'account-a', models: ['fixture-codex'], modelCatalog: { status: 'stale', checkedAt: initial.modelCatalog?.checkedAt } });
    expect(stale.modelDescriptors).toEqual(initial.modelDescriptors);
    expect(JSON.stringify(stale)).not.toContain('Unshown fixture');
    fixture.state.listFailure = false;
    fixture.setList(() => ({ data: [{ model: 'native-new-model' }], nextCursor: null }));
    expect(await codex(fixture.service)).toMatchObject({ authenticated: true, models: ['native-new-model'], modelCatalog: { status: 'fresh' } });
  });

  it('clears another account catalog before a failed list even when its email is identical', async () => {
    const fixture = codexFixture(); await codex(fixture.service);
    fixture.state.account = { ...fixture.state.account, accountId: 'account-b' }; fixture.state.listFailure = true;
    expect(await codex(fixture.service)).toMatchObject({ authenticated: true, status: 'ready', models: [], modelCatalog: { status: 'unavailable' } });
    fixture.state.accountFailure = true;
    expect(await codex(fixture.service)).toMatchObject({ authenticated: false, status: 'error', models: [] });
    fixture.state.accountFailure = false;
    expect(await codex(fixture.service)).toMatchObject({ authenticated: true, models: [], modelCatalog: { status: 'unavailable' } });
  });

  it('isolates catalogs by the verified native session and workspace tuple when no stable ID exists', async () => {
    const fixture = codexFixture(); delete fixture.state.account.accountId;
    await codex(fixture.service); fixture.state.listFailure = true;
    expect((await codex(fixture.service)).modelCatalog?.status).toBe('stale');
    fixture.state.account.workspaceName = 'Workspace B';
    expect(await codex(fixture.service)).toMatchObject({ models: [], modelCatalog: { status: 'unavailable' } });
    fixture.state.listFailure = false; await codex(fixture.service);
    fixture.notifyAccountChanged(); fixture.state.listFailure = true;
    expect(await codex(fixture.service)).toMatchObject({ authenticated: true, models: [], modelCatalog: { status: 'unavailable' } });
  });

  it.each(['native-id', 'workspace', 'routing-id'] as const)('binds native jobs to the same account identity reported to Office (%s)', async identity => {
    const fixture = codexFixture();
    if (identity !== 'native-id') delete fixture.state.account.accountId;
    if (identity === 'routing-id') fixture.state.routingId = 'routing-a';
    const expectedAccount = (await codex(fixture.service)).account;
    if (identity === 'native-id') fixture.state.account.accountId = 'account-b';
    else if (identity === 'routing-id') fixture.state.routingId = 'routing-b';
    else fixture.state.account.workspaceName = 'Workspace B';
    const input: ProviderRunInput = { provider: 'openai', runtime: 'desktop-codex', model: 'fixture-codex', apiKey: 'desktop:protocol-fixture', instructions: 'Protocol fixture only.', messages: [{ role: 'user', content: 'no-permission' }], requestId: randomUUID() };
    await fixture.service.start(input, { projectId: randomUUID(), workerId: randomUUID(), workDirectory: join(fixture.root, 'work'), expectedAccount });
    await vi.waitFor(async () => expect(await fixture.service.poll({ ...input, providerSessionId: `desktop_${input.requestId}` })).toMatchObject({ status: 'failed', error: expect.stringContaining('account changed') }));
    expect(fixture.logs().some(entry => entry.method === 'turn/start')).toBe(false);
  });

  it('hashes oversized native identities consistently rather than truncating the persisted binding', async () => {
    const fixture = codexFixture(); fixture.state.account.accountId = 'native-' + 'a'.repeat(500);
    const account = (await codex(fixture.service)).account!;
    expect(account).toMatch(/^native-account:[a-f0-9]{64}$/); expect(account.length).toBeLessThanOrEqual(320);
    const input: ProviderRunInput = { provider: 'openai', runtime: 'desktop-codex', model: 'fixture-codex', apiKey: 'desktop:protocol-fixture', instructions: 'Protocol fixture only.', messages: [{ role: 'user', content: 'no-permission' }], requestId: randomUUID() };
    await fixture.service.start(input, { projectId: randomUUID(), workerId: randomUUID(), workDirectory: join(fixture.root, 'work'), expectedAccount: account });
    await vi.waitFor(async () => expect(await fixture.service.poll({ ...input, providerSessionId: `desktop_${input.requestId}` })).toMatchObject({ status: 'completed' }));
  });

  it('refreshes the Office cache without restarting an active native job or deciding its permission', async () => {
    const fixture = codexFixture(); await fixture.service.status();
    const before = fixture.modelLists.length; await fixture.service.status(); expect(fixture.modelLists).toHaveLength(before);
    const projectId = randomUUID(), workerId = randomUUID();
    const input: ProviderRunInput = { provider: 'openai', runtime: 'desktop-codex', model: 'fixture-codex', apiKey: 'desktop:protocol-fixture', instructions: 'Protocol fixture only.', messages: [{ role: 'user', content: 'permission' }], requestId: randomUUID() };
    await fixture.service.start(input, { projectId, workerId, workDirectory: join(fixture.root, projectId, workerId), expectedAccount: 'account-a' });
    await vi.waitFor(() => expect(fixture.service.permissions()).toHaveLength(1));
    const permission = fixture.service.permissions()[0]!;
    const initializers = fixture.logs().filter(entry => entry.method === 'initialize').length;
    await fixture.service.refreshModels();
    expect(fixture.modelLists).toHaveLength(before + 1);
    expect(fixture.logs().filter(entry => entry.method === 'initialize')).toHaveLength(initializers);
    expect(fixture.service.permissions()).toEqual([permission]);
    expect(await fixture.service.poll({ ...input, providerSessionId: `desktop_${input.requestId}` })).toMatchObject({ status: 'running', needsAction: true });
    await fixture.service.decidePermission(permission.id, 'deny');
  });

  it('records a broken native input pipe as failed work and clears its pending owner permission', async () => {
    const fixture = codexFixture(); await codex(fixture.service);
    const input: ProviderRunInput = { provider: 'openai', runtime: 'desktop-codex', model: 'fixture-codex', apiKey: 'desktop:protocol-fixture', instructions: 'Protocol fixture only.', messages: [{ role: 'user', content: 'permission' }], requestId: randomUUID() };
    await fixture.service.start(input, { projectId: randomUUID(), workerId: randomUUID(), workDirectory: join(fixture.root, 'work'), expectedAccount: 'account-a' });
    await vi.waitFor(() => expect(fixture.service.permissions()).toHaveLength(1));
    const active = fixture.transports.at(-1)!;
    expect(() => active.child.stdin.emit('error', Object.assign(new Error('Private fixture transport diagnostic.'), { code: 'EPIPE' }))).not.toThrow();
    await vi.waitFor(async () => {
      const result = await fixture.service.poll({ ...input, providerSessionId: `desktop_${input.requestId}` });
      expect(result).toMatchObject({ status: 'failed', error: expect.stringContaining('Codex runtime stopped') });
      expect(JSON.stringify(result)).not.toContain('Private fixture');
      expect(fixture.service.permissions()).toHaveLength(0);
    });
    const threadId = (fixture.logs().find(entry => entry.method === 'turn/start')!.params as RpcRecord).threadId;
    active.child.stdout.emit('data', JSON.stringify({ id: 901, method: 'item/commandExecution/requestApproval', params: { threadId, command: 'fixture-never-executed' } }) + '\n');
    active.child.stdout.emit('data', JSON.stringify({ method: 'turn/completed', params: { threadId, turn: { status: 'completed' } } }) + '\n');
    expect(fixture.service.permissions()).toHaveLength(0);
    expect(await fixture.service.poll({ ...input, providerSessionId: `desktop_${input.requestId}` })).toMatchObject({ status: 'failed' });
    await active.stopped;
    expect(fixture.logs().some(entry => entry.id === 900 && (entry.result as RpcRecord | undefined)?.decision === 'accept')).toBe(false);
  });
});

describe('installed Ollama inventories and strict identifier bodies', () => {
  function localFixture(fetcher: typeof fetch) {
    const root = mkdtempSync(join(tmpdir(), 'office-local-catalog-')); roots.push(root);
    const service = createDesktopRuntimes({ stateDirectory: join(root, 'runtime'), commands: { codex: null, 'claude-code': null }, openExternal: async () => {}, fetcher }); services.push(service); return { service, root };
  }
  it('lists more than 200 installed completion models and reports the 1000-model boundary explicitly', async () => {
    let count = 237;
    const { service } = localFixture(async input => {
      const url = new URL(String(input)); expect(url.origin).toBe('http://127.0.0.1:11434'); expect(url.pathname).toBe('/api/tags');
      return json({ models: Array.from({ length: count }, (_, index) => ({ name: `namespace/local-${index}:small`, capabilities: ['completion'] })) });
    });
    const initial = (await service.status()).find(provider => provider.provider === 'ollama')!;
    expect(initial.models).toHaveLength(237); expect(initial.modelCatalog).toMatchObject({ status: 'fresh' }); expect(initial.modelCatalog?.incomplete).not.toBe(true);
    count = 1_001;
    const limited = (await service.refreshModels()).find(provider => provider.provider === 'ollama')!;
    expect(limited.models).toHaveLength(1_000); expect(limited.modelCatalog).toMatchObject({ status: 'fresh', incomplete: true });
  });

  it('accepts installed namespace and hf.co text models only after local metadata verification', async () => {
    const requests: Array<{ url: string; model?: string }> = [];
    const models = ['myteam/assistant:Q4_K_M', 'hf.co/org/repository:Q4_K_M', 'namespace/embedding:small', 'namespace/alias:small', 'https://untrusted.example.test/model', 'remote-cloud:latest'];
    const { service, root } = localFixture(async (input, init) => {
      const url = new URL(String(input)); expect(url.origin).toBe('http://127.0.0.1:11434');
      const model = init?.body ? (JSON.parse(String(init.body)) as { model?: string }).model : undefined;
      requests.push({ url: url.href, ...(model ? { model } : {}) });
      if (url.pathname === '/api/tags') return json({ models: models.map(name => ({ name })) });
      if (url.pathname === '/api/show') return json(model === models[2] ? { capabilities: ['embedding'] } : model === models[3] ? { capabilities: ['completion'], remote_host: 'https://remote.example.test' } : { capabilities: ['completion'] });
      if (url.pathname === '/api/chat') return new Response('{"message":{"content":"Actual protocol fixture response."},"done":true}\n');
      throw new Error('Unexpected fixture route.');
    });
    expect((await service.status()).find(provider => provider.provider === 'ollama')).toMatchObject({ models: models.slice(0, 2), installedModels: models.slice(0, 3), modelCatalog: { incomplete: true } });
    const selected = models[1]!;
    const input: ProviderRunInput = { provider: 'ollama', runtime: 'ollama', model: selected, apiKey: 'desktop:protocol-fixture', instructions: 'Protocol fixture.', messages: [{ role: 'user', content: 'Response only.' }], requestId: randomUUID() };
    await service.start(input, { projectId: randomUUID(), workerId: randomUUID(), workDirectory: join(root, 'work') });
    await vi.waitFor(async () => expect(await service.poll({ ...input, providerSessionId: `desktop_${input.requestId}` })).toMatchObject({ status: 'completed' }));
    expect(requests.filter(request => request.model === selected && request.url.endsWith('/api/show')).length).toBeGreaterThanOrEqual(2);
    expect(requests.some(request => request.url.includes('untrusted.example.test'))).toBe(false);
    expect(requests.some(request => request.model === models[4] || request.model === models[5])).toBe(false);
    await expect(service.pullModels([selected])).rejects.toThrow('remote registry');
    expect(requests.some(request => request.url.endsWith('/api/pull'))).toBe(false);
  });
});
