import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderRunInput } from '../../office-api/src/providers/index.js';
import { createDesktopRuntimes, type DesktopClaudeQuery, type DesktopRuntimeOptions, type DesktopRuntimes } from './runtimes.js';
import { findDesktopCommand, isOfficialAuthUrl, subscriptionEnvironment } from './runtimes/process.js';
import { codexDisabledFeatures } from './runtimes/codex-policy.js';

const fixtureFile = fileURLToPath(new URL('./runtimes/fixtures/native-protocol.mjs', import.meta.url));
const roots: string[] = [];
const services: DesktopRuntimes[] = [];
afterEach(async () => { for (const service of services.splice(0)) await service.dispose(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function setup(extra: Partial<DesktopRuntimeOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'office-runtime-protocol-')); roots.push(root);
  const logFile = join(root, 'protocol.jsonl'), metadataFile = join(root, 'fixture-metadata.json');
  writeFileSync(logFile, ''); writeFileSync(metadataFile, '{}');
  const options: DesktopRuntimeOptions = {
    stateDirectory: join(root, 'runtime'), openExternal: vi.fn(async () => {}),
    commands: { codex: { command: process.execPath, args: [fixtureFile] }, 'claude-code': null },
    baseEnvironment: { ...process.env, FIXTURE_LOG: logFile, FIXTURE_METADATA: metadataFile, OPENAI_API_KEY: 'fixture-never-use', ANTHROPIC_API_KEY: 'fixture-never-use', CLAUDE_CODE_OAUTH_TOKEN: 'fixture-never-use' },
    fetcher: vi.fn(async () => { throw new Error('Protocol fixture does not connect to Ollama.'); }), ...extra,
  };
  const service = createDesktopRuntimes(options); services.push(service);
  return { service, options, root, metadata: (value: unknown) => writeFileSync(metadataFile, JSON.stringify(value)), logs: () => readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>) };
}
function scope(root: string, workerId = randomUUID(), projectId = randomUUID()) { return { projectId, workerId, workDirectory: join(root, projectId, workerId), expectedAccount: 'fixture@example.test' }; }
function run(content = 'permission', overrides: Partial<ProviderRunInput> = {}): ProviderRunInput {
  return { provider: 'openai', runtime: 'desktop-codex', model: 'fixture-codex', apiKey: 'desktop:opaque-connection-handle', instructions: 'Only this worker context.', messages: [{ role: 'user', content }], requestId: randomUUID(), ...overrides };
}
async function finished(service: DesktopRuntimes, input: ProviderRunInput) {
  let response;
  await vi.waitFor(async () => { response = await service.poll({ ...input, providerSessionId: `desktop_${input.requestId}` }); expect(response.status).not.toBe('running'); }, { timeout: 5_000 });
  return response!;
}
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const stream = (values: unknown[]) => new Response(values.map(value => JSON.stringify(value)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
function ollamaFetcher(overrides: { chat?: unknown[]; show?: unknown; tags?: unknown[]; pull?: unknown[] } = {}) {
  return vi.fn(async (url: string | URL | Request, request?: RequestInit) => {
    expect(String(url).startsWith('http://127.0.0.1:11434/')).toBe(true); expect(request?.redirect).toBe('error');
    if (String(url).endsWith('/api/tags')) return json({ models: overrides.tags ?? [{ name: 'fixture-local:small' }] });
    if (String(url).endsWith('/api/show')) return json(overrides.show ?? { details: { family: 'fixture' }, capabilities: ['completion'] });
    if (String(url).endsWith('/api/chat')) return stream(overrides.chat ?? [{ message: { content: 'Fixture ' }, done: false }, { message: { content: 'response.' }, done: true }]);
    if (String(url).endsWith('/api/pull')) return stream(overrides.pull ?? [{ status: 'pulling', completed: 1, total: 2 }, { status: 'success' }]);
    throw new Error('Unexpected fixture route.');
  }) as typeof fetch;
}

describe('local runtime security boundaries (protocol fixtures, no live provider evidence)', () => {
  it('strips billing and token overrides without reading credentials or destroying the native home', () => {
    const env = subscriptionEnvironment({ HOME: '/native/home', CODEX_HOME: '/native/codex', PATH: '/bin', OPENAI_API_KEY: 'fixture', OPENAI_BASE_URL: 'https://example.test', ANTHROPIC_AUTH_TOKEN: 'fixture', ANTHROPIC_FOUNDRY_BASE_URL: 'https://example.test', CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR: '9', CLAUDE_CODE_USE_BEDROCK: '1', CODEX_API_KEY: 'fixture' });
    expect(env).toEqual({ HOME: '/native/home', CODEX_HOME: '/native/codex', PATH: '/bin' });
    expect(findDesktopCommand('codex', '/does-not-exist')).toBeNull();
    expect(isOfficialAuthUrl('https://auth.openai.com/authorize?state=fixture', 'codex')).toBe(true);
    for (const value of ['https://auth.openai.com.example.test/', 'https://user:pass@auth.openai.com/', 'http://auth.openai.com/', 'https://auth.openai.com:1234/', 'file:///tmp/fixture']) expect(isOfficialAuthUrl(value, 'codex')).toBe(false);
  });
  it('reports missing and signed-out tools honestly, and never opens an untrusted login URL', async () => {
    const { service, metadata } = setup(); metadata({ account: null, authUrl: 'https://example.test/phishing' });
    const states = await service.status();
    expect(states.find(value => value.provider === 'codex')).toMatchObject({ authenticated: false, status: 'signed-out', models: [] });
    expect(states.find(value => value.provider === 'claude-code')).toMatchObject({ installed: false, status: 'missing' });
    expect(states.find(value => value.provider === 'ollama')).toMatchObject({ installed: false, status: 'missing' });
    await expect(service.login('codex')).rejects.toThrow('official sign-in link');
  });
  it('opens only official native sign-in and returns a verified account and native model list', async () => {
    const { service, options } = setup();
    const login = await service.login('codex'); expect(login.status).toBe('waiting'); expect(options.openExternal).toHaveBeenCalledWith(login.url);
    expect((await service.status()).find(value => value.provider === 'codex')).toMatchObject({ authenticated: true, authMode: 'subscription', account: 'fixture@example.test', models: ['fixture-codex'] });
  });
  it.each([
    { type: 'chatgpt', planType: 'pro' },
    { type: 'chatgpt', accountId: '', id: '', email: '', workspaceName: 'Fixture workspace' },
  ])('distinguishes an unidentified ChatGPT account without discovering models or opening sign-in (%j)', async account => {
    const { service, metadata, logs, options } = setup(); metadata({ account });
    const status = (await service.status()).find(value => value.provider === 'codex');
    expect(status).toMatchObject({ installed: true, authenticated: false, authMode: 'none', status: 'error', models: [], message: expect.stringContaining('did not identify the account owner') });
    expect(status?.message).toContain('Codex reports ChatGPT sign-in');
    expect(status?.account).toBeUndefined(); expect(status?.modelCatalog).toBeUndefined();
    expect(logs().filter(value => value.method === 'account/read')).toHaveLength(1);
    expect(logs().some(value => ['model/list', 'account/login/start', 'thread/start', 'turn/start'].includes(String(value.method)))).toBe(false);
    expect(options.openExternal).not.toHaveBeenCalled();
  });
  it('discards a formerly verified catalog and blocks the task prompt when native account identity disappears', async () => {
    const { service, metadata, logs, root } = setup();
    expect((await service.status()).find(value => value.provider === 'codex')).toMatchObject({ authenticated: true, account: 'fixture@example.test', models: ['fixture-codex'], modelCatalog: { status: 'fresh' } });
    metadata({ account: { type: 'chatgpt', planType: 'pro' } });
    const status = (await service.refreshModels()).find(value => value.provider === 'codex');
    expect(status).toMatchObject({ installed: true, authenticated: false, authMode: 'none', status: 'error', models: [], message: expect.stringContaining('did not identify the account owner') });
    expect(status?.account).toBeUndefined(); expect(status?.modelDescriptors).toBeUndefined(); expect(status?.modelCatalog).toBeUndefined();
    const input = run('Fixture private task must not reach an unidentified account.');
    await service.start(input, scope(root));
    expect(await finished(service, input)).toMatchObject({ status: 'failed', output: '', error: expect.stringContaining('did not identify its signed-in account') });
    expect(logs().filter(value => value.method === 'model/list')).toHaveLength(1);
    expect(logs().some(value => ['thread/start', 'thread/resume', 'turn/start'].includes(String(value.method)))).toBe(false);
    expect(JSON.stringify(logs())).not.toContain(input.messages[0]!.content);
    expect(service.permissions()).toEqual([]);
  });
  it('holds Codex owner permission, binds it to the actual worker, deduplicates retries and persists actual events', async () => {
    const { service, root, logs } = setup(), input = run(), ownerScope = scope(root);
    expect(await service.start(input, ownerScope)).toMatchObject({ status: 'running', output: '' });
    await vi.waitFor(() => expect(service.permissions()).toHaveLength(1));
    const permission = service.permissions()[0]!;
    expect(permission).toMatchObject({ kind: 'command', projectId: ownerScope.projectId, workerId: ownerScope.workerId, command: 'fixture-command --does-not-execute' });
    expect(await service.start(input, ownerScope)).toMatchObject({ status: 'running', needsAction: true });
    expect(logs().filter(value => value.method === 'turn/start')).toHaveLength(1);
    expect(logs().find(value => value.id === 900 && value.result)).toBeUndefined();
    await service.decidePermission(permission.id, 'allow-once');
    expect(await finished(service, input)).toMatchObject({ status: 'completed', output: 'Protocol fixture allowed.' });
    expect(logs().find(value => value.id === 900 && value.result)).toMatchObject({ result: { decision: 'accept' } });
    expect(logs().every(value => !Object.hasOwn(value, 'jsonrpc'))).toBe(true);
    expect(logs().find(value => value.fixture)).toMatchObject({ billingOverridesPresent: [] });
    expect(service.jobInfo(`desktop_${input.requestId}`)).toMatchObject({ projectId: ownerScope.projectId, workerId: ownerScope.workerId, nativeSessionId: expect.any(String) });
    const persisted = readFileSync(join(root, 'runtime/jobs.json'), 'utf8');
    expect(persisted).toContain('Protocol fixture allowed.'); expect(persisted).not.toContain('fixture-never-use');
    if (process.platform !== 'win32') expect(statSync(join(root, 'runtime/jobs.json')).mode & 0o777).toBe(0o600);
  });
  it('denies native file changes and fails unsupported server requests closed', async () => {
    const { service, root, logs } = setup(), input = run('file-permission');
    await service.start(input, scope(root)); await vi.waitFor(() => expect(service.permissions()).toHaveLength(1));
    await service.decidePermission(service.permissions()[0]!.id, 'deny');
    expect(await finished(service, input)).toMatchObject({ status: 'completed', output: 'Protocol fixture denied.' });
    expect(logs().find(value => value.id === 900 && value.result)).toMatchObject({ result: { decision: 'decline' } });
    const unknown = run('unknown-permission'); await service.start(unknown, scope(root));
    await finished(service, unknown); expect(service.permissions()).toHaveLength(0);
    expect(logs().find(value => value.id === 900 && value.error)).toMatchObject({ error: { code: -32601 } });
  });
  it('resumes only the same worker and account, and prevents stale connection use before a native turn', async () => {
    const { service, root, logs, metadata } = setup(), ownerScope = scope(root);
    const first = run('no-permission'); await service.start(first, ownerScope); await finished(service, first);
    const second = run('no-permission'); await service.start(second, ownerScope); await finished(service, second);
    expect(logs().filter(value => value.method === 'thread/resume')).toHaveLength(1);
    const other = run('no-permission'); await service.start(other, scope(root)); await finished(service, other);
    expect(logs().filter(value => value.method === 'thread/start')).toHaveLength(2);
    metadata({ account: { type: 'chatgpt', email: 'other@example.test' } });
    const stale = run('no-permission'); await service.start(stale, ownerScope);
    expect(await finished(service, stale)).toMatchObject({ status: 'failed', error: expect.stringContaining('account changed') });
    expect(logs().filter(value => value.method === 'turn/start')).toHaveLength(3);
    const reconnected = run('no-permission'); await service.start(reconnected, { ...ownerScope, expectedAccount: 'other@example.test' }); await finished(service, reconnected);
    expect(logs().filter(value => value.method === 'thread/start')).toHaveLength(3);
    expect(logs().filter(value => value.method === 'thread/resume')).toHaveLength(1);
  });
  it('marks interrupted persisted jobs failed without restarting a paid task', async () => {
    const { service, root, options } = setup(), input = run(), ownerScope = scope(root);
    await service.start(input, ownerScope); await vi.waitFor(() => expect(service.permissions()).toHaveLength(1));
    // Simulated abrupt previous-process snapshot, not a provider result.
    const snapshot = readFileSync(join(root, 'runtime/jobs.json'), 'utf8');
    await service.dispose(); writeFileSync(join(root, 'runtime/jobs.json'), snapshot);
    const restarted = createDesktopRuntimes(options); services.push(restarted);
    expect(await restarted.poll({ ...input, providerSessionId: `desktop_${input.requestId}` })).toMatchObject({ status: 'failed', error: expect.stringContaining('desktop app stopped') });
    expect(restarted.permissions()).toEqual([]);
    expect(await restarted.start(input, ownerScope)).toMatchObject({ status: 'failed' });
  });
  it('preserves output but requires an authoritative successful native turn, and rejects reused scope IDs', async () => {
    const { service, root, metadata } = setup(), input = run('no-permission'), ownerScope = scope(root);
    metadata({ turnStatus: 'failed' }); await service.start(input, ownerScope);
    expect(await finished(service, input)).toMatchObject({ status: 'failed', output: 'Protocol fixture allowed.' });
    await expect(service.start(input, scope(root))).rejects.toThrow('already bound');
    metadata({ account: { type: 'apiKey' } });
    const apiCredential = run('no-permission'); await service.start(apiCredential, ownerScope);
    expect(await finished(service, apiCredential)).toMatchObject({ status: 'failed', output: '', error: expect.stringContaining('API-key fallback is disabled') });
  });
  it('disables native integrations per process and inherited MCPs for both new and resumed threads', async () => {
    const { service, root, logs } = setup(), ownerScope = scope(root);
    for (let index = 0; index < 2; index++) { const input = run('no-permission'); await service.start(input, ownerScope); await finished(service, input); }
    for (const entry of logs().filter(value => value.fixture)) for (const feature of codexDisabledFeatures) expect(entry.argv).toEqual(expect.arrayContaining(['--disable', feature]));
    const threads = logs().filter(value => value.method === 'thread/start' || value.method === 'thread/resume'); expect(threads).toHaveLength(2);
    for (const entry of threads) expect(entry.params).toMatchObject({ config: { mcp_servers: { 'fixture.inherited': { enabled: false } }, features: { apps: false, plugins: false, hooks: false, mcp_connection_sharing: false, skill_mcp_dependency_install: false } } });
    expect(readFileSync(join(root, 'runtime/jobs.json'), 'utf8')).not.toContain('fixture-never-started');
  });
  it('fails closed before creating a thread if native integration configuration cannot be verified', async () => {
    const { service, root, metadata, logs } = setup(); metadata({ nativeConfig: { mcp_servers: {}, features: { apps: true } } });
    const input = run('no-permission'); await service.start(input, scope(root));
    expect(await finished(service, input)).toMatchObject({ status: 'failed', output: '', error: expect.stringContaining('No task prompt was sent') });
    expect(logs().some(value => value.method === 'thread/start' || value.method === 'turn/start')).toBe(false);
  });
  it('decodes native Hebrew and emoji JSONL split across individual output bytes', async () => {
    const { service, root, metadata } = setup(); const fragmentText = 'שלום 👩🏽‍💻 עולם'; metadata({ fragmentText });
    const input = run('no-permission'); await service.start(input, scope(root));
    expect(await finished(service, input)).toMatchObject({ status: 'completed', output: fragmentText });
  });
  it('preserves a native HTML prefix and reports an incomplete saved response instead of silently keeping its tail', async () => {
    const { service, root, metadata } = setup();
    metadata({ completeText: '<!doctype html><html><body>' + 'ש🙂'.repeat(30_000) + '</body></html>' });
    const input = run('no-permission'); await service.start(input, scope(root));
    const response = await finished(service, input);
    expect(response.status).toBe('completed'); expect(response.output.startsWith('<!doctype html>')).toBe(true);
    expect(response.error).toMatch(/^Output incomplete:/);
    expect(response.output).toContain('[Output incomplete:');
    expect(new TextEncoder().encode(response.output).length).toBeLessThanOrEqual(80_000);
  });
});

describe('Ollama local HTTP adapter (fixture streams, no hosted model or credential)', () => {
  it('uses only loopback, validates the installed local model and consumes completed stream evidence', async () => {
    const fetcher = ollamaFetcher(), { service, root } = setup({ commands: { codex: null, 'claude-code': null }, fetcher });
    const input = run('local model fixture', { provider: 'ollama', runtime: 'ollama', model: 'fixture-local:small' });
    await service.start(input, scope(root)); expect(await finished(service, input)).toMatchObject({ status: 'completed', output: 'Fixture response.' });
    const request = vi.mocked(fetcher).mock.calls.find(([url]) => String(url).endsWith('/api/chat'))!;
    expect(JSON.parse(String(request[1]!.body))).toMatchObject({ model: 'fixture-local:small', stream: true });
    expect(JSON.parse(String(request[1]!.body))).not.toHaveProperty('think');
    expect(service.jobInfo(`desktop_${input.requestId}`)?.observations.join()).toContain('no machine tools');
  });
  it.each([
    { tags: [{ name: 'fixture-local:small', remote_model: 'cloud-model' }] },
    { show: { remote_host: 'https://ollama.com' } },
  ])('blocks a renamed remote model before any chat request: %j', async overrides => {
    const fetcher = ollamaFetcher(overrides), { service, root } = setup({ fetcher });
    const input = run('local fixture', { provider: 'ollama', runtime: 'ollama', model: 'fixture-local:small' });
    await service.start(input, scope(root)); expect(await finished(service, input)).toMatchObject({ status: 'failed', output: '' });
    expect(vi.mocked(fetcher).mock.calls.some(([url]) => String(url).endsWith('/api/chat'))).toBe(false);
  });
  it.each([
    [{ message: { content: 'Incomplete fixture' } }],
    [{ message: { content: 'Refused remote fixture' }, remote_host: 'https://ollama.com', done: true }],
    [{ error: 'do not expose provider internal details' }],
  ])('requires a completed local response and does not expose raw provider errors: %j', async chat => {
    const { service, root } = setup({ fetcher: ollamaFetcher({ chat }) });
    const input = run('local fixture', { provider: 'ollama', runtime: 'ollama', model: 'fixture-local:small' });
    await service.start(input, scope(root)); expect(await finished(service, input)).toMatchObject({ status: 'failed' });
    expect((await service.poll({ ...input, providerSessionId: `desktop_${input.requestId}` })).error).not.toContain('do not expose');
  });
  it('shows streamed download progress and rejects cloud/remote download names', async () => {
    const { service } = setup({ fetcher: ollamaFetcher() });
    for (const model of ['gpt-oss:120b-cloud', 'fixture:cloud', 'cloud/remote', 'https://example.test/model', '../model']) await expect(service.pullModel(model)).rejects.toThrow('local Ollama model');
    const download = await service.pullModel('fixture-local:small');
    await vi.waitFor(() => expect(service.downloads()[0]).toMatchObject({ id: download.id, status: 'completed', completed: 2, total: 2 }));
  });
  it('decodes fragmented UTF-8 NDJSON and its final non-newline event', async () => {
    const normal = ollamaFetcher();
    const fetcher: typeof fetch = async (url, request) => {
      if (!String(url).endsWith('/api/chat')) return normal(url, request);
      const bytes = new TextEncoder().encode(JSON.stringify({ message: { content: 'שלום' }, done: false }) + '\n' + JSON.stringify({ done: true }));
      return new Response(new ReadableStream({ start(controller) { for (let index = 0; index < bytes.length; index++) controller.enqueue(bytes.slice(index, index + 1)); controller.close(); } }));
    };
    const { service, root } = setup({ fetcher }), input = run('local fixture', { provider: 'ollama', runtime: 'ollama', model: 'fixture-local:small' });
    await service.start(input, scope(root)); expect(await finished(service, input)).toMatchObject({ status: 'completed', output: 'שלום' });
  });
});

describe('Claude official SDK bridge (controlled SDK protocol fixture)', () => {
  function claudeFixture({ isError = false, apiProvider = 'firstParty', email = 'fixture@example.test' } = {}) {
    const calls: Array<{ prompt: unknown; options: Parameters<DesktopClaudeQuery>[0]['options']; sent: unknown[] }> = [];
    const query: DesktopClaudeQuery = ({ prompt, options }) => {
      const call = { prompt, options, sent: [] as unknown[] }; calls.push(call);
      const iterator = (async function* () {
        if (typeof prompt !== 'string') for await (const message of prompt) { call.sent.push(message); break; }
        yield { type: 'system', subtype: 'init', session_id: options.resume ?? randomUUID() };
        const answer = await options.canUseTool('Bash', { command: 'fixture-command --does-not-execute' }, { signal: options.abortController.signal, toolUseID: 'fixture-tool', title: 'Fixture command' });
        yield { type: 'result', subtype: 'success', is_error: isError, result: answer.behavior === 'allow' ? 'SDK fixture allowed.' : 'SDK fixture denied.' };
      })();
      return Object.assign(iterator, { supportedModels: async () => [{ value: 'fixture-claude' }], accountInfo: async () => ({ apiProvider, apiKeySource: 'none', email }), close: () => { options.abortController.abort(); } });
    };
    return { query, calls };
  }
  function setupClaude(extra: Partial<DesktopRuntimeOptions> = {}, scenario = {}) {
    const fixture = claudeFixture(scenario);
    const result = setup({ ...extra, testOnlyClaudeSubscription: true, claudeQuery: fixture.query });
    // Recreate with the Node native-status fixture, retaining the trusted env.
    const service = createDesktopRuntimes({ ...result.options, commands: { codex: null, 'claude-code': { command: process.execPath, args: [fixtureFile] } } }); services.push(service);
    return { ...result, service, fixture };
  }
  it('discovers models without sending an inference prompt and reports the actual native account', async () => {
    const { service, fixture } = setupClaude();
    expect((await service.status()).find(value => value.provider === 'claude-code')).toMatchObject({ authenticated: true, models: ['fixture-claude'], account: 'fixture@example.test' });
    expect(fixture.calls).toHaveLength(1); expect(fixture.calls[0]!.sent).toHaveLength(0);
    expect(fixture.calls[0]!.options).toMatchObject({ permissionMode: 'default', settingSources: [], strictMcpConfig: true, mcpServers: {} });
  });
  it('holds a real SDK permission callback and requires the owner decision before continuing', async () => {
    const { service, root, fixture } = setupClaude(), input = run('SDK fixture', { provider: 'anthropic', runtime: 'desktop-claude', model: 'fixture-claude' });
    await service.start(input, scope(root)); await vi.waitFor(() => expect(service.permissions()).toHaveLength(1));
    expect(fixture.calls.at(-1)!.sent).toHaveLength(1);
    expect(await service.poll({ ...input, providerSessionId: `desktop_${input.requestId}` })).toMatchObject({ status: 'running', needsAction: true });
    await service.decidePermission(service.permissions()[0]!.id, 'allow-once');
    expect(await finished(service, input)).toMatchObject({ status: 'completed', output: 'SDK fixture allowed.' });
  });
  it('does not call a success subtype with is_error a completed task', async () => {
    const { service, root } = setupClaude({}, { isError: true }), input = run('SDK fixture', { provider: 'anthropic', runtime: 'desktop-claude', model: 'fixture-claude' });
    await service.start(input, scope(root)); await vi.waitFor(() => expect(service.permissions()).toHaveLength(1));
    await service.decidePermission(service.permissions()[0]!.id, 'deny'); expect(await finished(service, input)).toMatchObject({ status: 'failed' });
  });
  it('rejects an unexpected API backend/account before any task prompt is supplied', async () => {
    const { service, root, fixture } = setupClaude({}, { apiProvider: 'bedrock' }), input = run('SDK fixture', { provider: 'anthropic', runtime: 'desktop-claude', model: 'fixture-claude' });
    await service.start(input, scope(root)); expect(await finished(service, input)).toMatchObject({ status: 'failed', output: '' });
    expect(fixture.calls.every(call => call.sent.length === 0)).toBe(true); expect(service.permissions()).toEqual([]);
  });
  it('blocks production subscription status/login/start without running native auth or SDK discovery', async () => {
    const fixture = claudeFixture();
    const { service, root, options, logs } = setup({ commands: { codex: null, 'claude-code': { command: process.execPath, args: [fixtureFile] } }, claudeQuery: fixture.query });
    const state = (await service.status()).find(value => value.provider === 'claude-code');
    expect(state).toMatchObject({ installed: true, authenticated: false, authMode: 'none', models: [], requiresProviderApproval: true });
    await expect(service.login('claude-code')).rejects.toThrow('provider approval is required');
    const input = run('Must never be sent', { provider: 'anthropic', runtime: 'desktop-claude', model: 'fixture-claude' });
    await expect(service.start(input, scope(root))).rejects.toThrow('No task was started');
    expect(service.jobInfo(`desktop_${input.requestId}`)).toBeUndefined();
    expect(options.openExternal).not.toHaveBeenCalled(); expect(fixture.calls).toEqual([]); expect(logs()).toEqual([]);
  });
  it('cannot enable production subscription use with only the test flag and no injected SDK fixture', async () => {
    const { service, logs } = setup({ testOnlyClaudeSubscription: true, commands: { codex: null, 'claude-code': { command: process.execPath, args: [fixtureFile] } } });
    expect((await service.status()).find(value => value.provider === 'claude-code')).toMatchObject({ authenticated: false, models: [], requiresProviderApproval: true });
    expect(logs()).toEqual([]);
  });
  it('opens only the standalone unmodified official tool, with no Office prompt, args or workspace', async () => {
    const openTerminal = vi.fn<NonNullable<DesktopRuntimeOptions['openTerminal']>>(async () => {});
    const { root, options } = setup({ openTerminal });
    const nativeFixture = join(root, process.platform === 'win32' ? 'claude.exe' : 'claude');
    const service = createDesktopRuntimes({ ...options, commands: { codex: null, 'claude-code': { command: nativeFixture, args: [] } } }); services.push(service);
    await service.openOfficialTool('claude-code');
    expect(openTerminal).toHaveBeenCalledWith({ command: nativeFixture, args: [], cwd: join(root, 'runtime/official-claude'), env: expect.any(Object) });
    // Never erase user-created standalone output or reuse it as an Office run.
    writeFileSync(join(root, 'runtime/official-claude/user-file.txt'), 'standalone output');
    await service.openOfficialTool('claude-code');
    const next = openTerminal.mock.calls[1]![0] as { cwd: string; args: string[] };
    expect(next.cwd).not.toBe(join(root, 'runtime/official-claude')); expect(next.args).toEqual([]);
    expect(readFileSync(join(root, 'runtime/official-claude/user-file.txt'), 'utf8')).toBe('standalone output');
    expect(service.permissions()).toEqual([]);
  });
});
