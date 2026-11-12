import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Approval, Connection, DesktopJobInfo, DesktopMaintenanceStatus, DesktopModelDownload, DesktopOllamaEngineStatus, DesktopPermission, DesktopProviderStatus, Project, ProjectDetail, Run, Task, Worker } from '@amp/office-contracts';
import { createApp } from '../../office-api/src/app.js';
import { providerDependencies } from '../../office-api/src/runs.js';
import { startProviderRun, type ProviderRunResult } from '../../office-api/src/providers/index.js';
import { createTestDatabase } from '../../office-api/tests/d1-adapter.js';
import { openDesktopDatabase } from './database.js';
import { createDesktopOffice } from './office.js';
import type { DesktopRuntimes } from './runtimes.js';
import { createDesktopMaintenance, type DesktopMaintenance } from './maintenance.js';

const key = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const owner = 'local-owner-test';
const migrations = fileURLToPath(new URL('../../office-api/drizzle/', import.meta.url));

describe('local desktop office integration', () => {
  let directory: string;
  let database: ReturnType<typeof openDesktopDatabase>;
  let office: ReturnType<typeof createDesktopOffice>;
  let states: DesktopProviderStatus[];
  let pending: DesktopPermission[];
  let downloads: DesktopModelDownload[];
  let jobs: Map<string, { info: DesktopJobInfo; result: ProviderRunResult }>;
  let service: DesktopRuntimes;
  let maintenance: DesktopMaintenance;
  let engine: { status: () => DesktopOllamaEngineStatus; baseUrl: () => undefined; check: ReturnType<typeof vi.fn>; install: ReturnType<typeof vi.fn>; start: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn>; applying: () => boolean };

  beforeEach(async () => {
    directory = await realpath(await mkdtemp(join(tmpdir(), 'office-desktop-api-')));
    database = openDesktopDatabase(join(directory, 'office.sqlite'), migrations);
    states = [
      { provider: 'codex', installed: true, authenticated: true, authMode: 'subscription', status: 'ready', models: ['model-test'], message: 'Protocol fixture signed in', account: 'owner@example.test' },
      { provider: 'claude-code', installed: true, authenticated: true, authMode: 'subscription', status: 'ready', models: ['sonnet'], message: 'Protocol fixture signed in', account: 'owner@example.test' },
      { provider: 'ollama', installed: true, authenticated: true, authMode: 'local', status: 'ready', models: ['qwen3:0.6b'], message: 'Protocol fixture local service' },
    ];
    jobs = new Map(); pending = []; downloads = [];
    service = {
      status: vi.fn(async () => structuredClone(states)),
      refreshModels: vi.fn(async () => structuredClone(states)),
      login: vi.fn(async provider => ({ id: crypto.randomUUID(), provider, status: 'waiting', message: 'Continue in the official browser' })),
      logout: vi.fn(async () => undefined),
      openOfficialTool: vi.fn(async () => undefined),
      pullModel: vi.fn(async model => ({ id: crypto.randomUUID(), model, status: 'downloading', completed: 0, total: 100, message: 'Fixture download' })),
      pullModels: vi.fn(async models => {
        const batch: DesktopModelDownload[] = models.map(model => ({ id: crypto.randomUUID(), model, status: 'queued', completed: 0, total: 0, message: 'Queued fixture download' }));
        downloads.push(...batch); return structuredClone(batch);
      }),
      cancelDownload: vi.fn(async id => { downloads.find(item => item.id === id)!.status = 'cancelled'; }),
      downloads: () => structuredClone(downloads), permissions: () => structuredClone(pending),
      decidePermission: vi.fn(async (id, decision) => {
        const permission = pending.find(item => item.id === id)!;
        const job = jobs.get(permission.jobId)!;
        pending = pending.filter(item => item.id !== id);
        job.result = { status: decision === 'allow-once' ? 'completed' : 'failed', providerSessionId: job.info.id, output: decision === 'allow-once' ? 'Actual protocol-fixture response' : '', error: decision === 'allow-once' ? null : 'The owner denied the native tool request.' };
        job.info.processExitCode = decision === 'allow-once' ? 0 : 1;
      }),
      start: vi.fn(async (input, scope) => {
        const id = 'desktop_' + input.requestId;
        const provider = input.runtime === 'desktop-codex' ? 'codex' : input.runtime === 'desktop-claude' ? 'claude-code' : 'ollama';
        const result: ProviderRunResult = { status: 'running', providerSessionId: id, output: '', error: null };
        jobs.set(id, { info: { id, provider, projectId: scope.projectId, workerId: scope.workerId, workDirectory: scope.workDirectory, observations: [] }, result });
        return result;
      }),
      poll: vi.fn(async input => jobs.get(input.providerSessionId)!.result),
      jobInfo: id => jobs.get(id)?.info,
      hasActiveWork: () => [...jobs.values()].some(job => job.result.status === 'running'),
      dispose: vi.fn(async () => undefined),
    };
    engine = { status: () => ({ supported: true, mode: 'external', status: 'not-installed', message: 'No fixture engine installed' }), baseUrl: () => undefined, check: vi.fn(async () => {}), install: vi.fn(async () => {}), start: vi.fn(async () => {}), cancel: vi.fn(async () => {}), applying: () => false };
    maintenance = createDesktopMaintenance({ directory: join(directory, 'maintenance'), runtimes: service, engine, isIdle: () => !service.hasActiveWork(), fetcher: vi.fn(async input => {
      if (String(input).endsWith('/api/tags')) return Response.json({ models: [{ name: 'qwen3:0.6b', digest: 'a'.repeat(64) }] });
      if (String(input).endsWith('/api/show')) return Response.json({ capabilities: ['completion'] });
      throw new Error('This API fixture never contacts public update servers.');
    }) });
    office = createDesktopOffice({ database, encryptionKey: key, userId: owner, userName: 'Local tester', dataDirectory: directory, version: 'test', platform: 'test', runtimes: service, maintenance });
  });
  afterEach(async () => { await maintenance.dispose(); await office.dispose(); database.close(); await rm(directory, { recursive: true, force: true }); });

  async function call<T>(path: string, method = 'GET', input?: unknown, user: string | null = owner, origin?: string) {
    const response = await office.fetch(new Request('http://127.0.0.1:8000' + path, { method, headers: { ...(user ? { 'oai-authenticated-user-id': user } : {}), ...(input === undefined ? {} : { 'content-type': 'application/json' }), ...(origin ? { origin } : {}) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) }));
    return { response, data: await response.json() as T };
  }
  async function setup(provider: 'codex' | 'claude-code' | 'ollama' = 'codex') {
    const connected = await call<{ connection: Connection }>('/api/desktop/connections', 'POST', { provider });
    expect(connected.response.status).toBe(201);
    const created = await call<{ project: Project }>('/api/projects', 'POST', { name: 'Local private office', template: 'blank' });
    const runtime = provider === 'codex' ? 'desktop-codex' : provider === 'claude-code' ? 'desktop-claude' : 'ollama';
    const worker = await call<{ worker: Worker }>(`/api/projects/${created.data.project.id}/workers`, 'POST', { name: 'Builder', role: 'Implementation', connectionId: connected.data.connection.id, runtime, model: states.find(item => item.provider === provider)!.models[0] });
    expect(worker.response.status).toBe(201);
    return { project: created.data.project, worker: worker.data.worker, connection: connected.data.connection };
  }
  async function startChat(project: Project, worker: Worker, requestId = 'fixture-chat') {
    const result = await call<{ run: Run }>(`/api/projects/${project.id}/workers/${worker.id}/messages`, 'POST', { content: 'Perform the local fixture task.', requestId });
    expect(result.response.status).toBe(200);
    return result.data.run;
  }
  function seedRuns(project: Project, worker: Worker, count: number) {
    const insert = database.sqlite.prepare("INSERT INTO runs(id,project_id,worker_id,connection_id,request_id,provider,runtime,model,status,finished_at) VALUES (?,?,?,?,?,?,?,?,'completed',strftime('%Y-%m-%dT%H:%M:%fZ','now'))");
    for (let index = 0; index < count; index++) insert.run(crypto.randomUUID(), project.id, worker.id, worker.connectionId, crypto.randomUUID(), worker.provider, worker.runtime, worker.model);
  }

  it('requires the trusted local identity and rejects cross-origin native actions', async () => {
    expect((await call('/api/desktop/status', 'GET', undefined, null)).response.status).toBe(401);
    expect((await call('/api/session', 'GET', undefined, 'foreign-owner')).response.status).toBe(401);
    expect((await call('/api/desktop/login', 'POST', { provider: 'codex' }, owner, 'https://foreign.example')).response.status).toBe(403);
    expect(service.login).not.toHaveBeenCalled();
    expect((await call<{ desktop: boolean }>('/api/session')).data.desktop).toBe(true);
    const status = await call<{ providers: DesktopProviderStatus[] }>('/api/desktop/status');
    expect(status.data.providers).toHaveLength(3);
  });

  it('stores an encrypted local reference and reports native authentication without an API-key fallback', async () => {
    const created = await setup();
    expect(created.connection).toMatchObject({ provider: 'openai', desktopProvider: 'codex', authMode: 'subscription' });
    const encrypted = database.sqlite.prepare('SELECT encrypted_key FROM provider_connections WHERE id=?').get(created.connection.id)!.encrypted_key;
    expect(String(encrypted)).toMatch(/^v1\./); expect(String(encrypted)).not.toContain('desktop-connection:');
    const connections = (await call<{ connections: Connection[]; desktop: { mode: string } }>('/api/connections')).data;
    expect(connections.connections[0]).toMatchObject({ desktopProvider: 'codex', authMode: 'subscription', models: ['model-test'] });
    expect(connections.desktop.mode).toBe('desktop');
    states[1]!.authMode = 'api-key';
    const rejected = await call<{ error: { code: string } }>('/api/desktop/connections', 'POST', { provider: 'claude-code' });
    expect(rejected.response.status).toBe(409); expect(rejected.data.error.code).toBe('desktop_sign_in_required');
    expect(service.start).not.toHaveBeenCalled();
  });

  it('force-refreshes native choices for the existing connection with labels, bounds and owner/origin checks', async () => {
    const { connection } = await setup();
    const models = Array.from({ length: 237 }, (_value, index) => `native-choice-${index}`);
    states[0]!.models = models;
    states[0]!.modelDescriptors = models.map((id, index) => ({ id, displayName: `Choice ${index}`, description: 'Native provider fixture metadata', isDefault: index === 0 }));
    states[0]!.modelCatalog = { status: 'fresh', checkedAt: new Date().toISOString(), message: 'Verified native fixture catalog' };
    expect((await call('/api/desktop/models/refresh', 'POST', {}, null)).response.status).toBe(401);
    expect((await call('/api/desktop/models/refresh', 'POST', {}, owner, 'https://foreign.example')).response.status).toBe(403);
    expect((await call('/api/desktop/models/refresh', 'POST', { endpoint: 'https://untrusted.example' })).response.status).toBe(400);
    expect(service.refreshModels).not.toHaveBeenCalled();
    const refreshed = await call<{ connections: Connection[]; desktop: { providers: DesktopProviderStatus[] } }>('/api/desktop/models/refresh', 'POST', {});
    expect(refreshed.response.status).toBe(200); expect(service.refreshModels).toHaveBeenCalledOnce();
    const native = refreshed.data.connections.find(item => item.id === connection.id)!;
    expect(native.models).toEqual(models); expect(native.modelCatalog?.status).toBe('fresh');
    expect(native.modelDescriptors?.[236]).toMatchObject({ id: models[236], displayName: 'Choice 236' });
    states[0]!.models = Array.from({ length: 1001 }, (_value, index) => `model-${index}`);
    const bounded = await call<{ connections: Connection[] }>('/api/desktop/models/refresh', 'POST', {});
    expect(bounded.data.connections[0]!.models).toHaveLength(1000);
    expect(bounded.data.connections[0]!.modelCatalog?.incomplete).toBe(true);
    states[0]!.models = Array.from({ length: 1000 }, (_value, index) => `long-${String(index).padStart(4, '0')}-${'a'.repeat(189)}`);
    const byteBounded = await call<{ connections: Connection[] }>('/api/desktop/models/refresh', 'POST', {});
    expect(byteBounded.data.connections[0]!.models.length).toBeGreaterThan(200);
    expect(Buffer.byteLength(JSON.stringify(byteBounded.data.connections[0]!.models))).toBeLessThanOrEqual(60 * 1024);
    expect(byteBounded.data.connections[0]!.modelCatalog?.incomplete).toBe(true);
    const stored = String(database.sqlite.prepare('SELECT models_json FROM provider_connections WHERE id=?').get(connection.id)!.models_json);
    expect(Buffer.byteLength(stored)).toBeLessThanOrEqual(60 * 1024);
  });

  it('keeps same-account stale catalog data usable without invalidating task approvals, but hides a changed account catalog', async () => {
    const { project, worker, connection } = await setup();
    const task = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks`, 'POST', { title: 'Pending native fixture', workerId: worker.id })).data.task;
    const approval = (await call<{ approval: Approval }>(`/api/projects/${project.id}/tasks/${task.id}/run`, 'POST', { requestId: 'before-catalog-failure' })).data.approval;
    states[0]!.modelDescriptors = [{ id: 'model-test', displayName: 'Same-account native choice' }];
    states[0]!.modelCatalog = { status: 'stale', checkedAt: new Date().toISOString(), message: 'Model discovery failed; retained verified same-account catalog.' };
    const stale = (await call<{ connections: Connection[] }>('/api/desktop/models/refresh', 'POST', {})).data.connections.find(item => item.id === connection.id)!;
    expect(stale).toMatchObject({ status: 'connected', models: ['model-test'], modelCatalog: { status: 'stale' } });
    expect(stale.modelDescriptors?.[0]?.displayName).toBe('Same-account native choice');
    let detail = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data;
    expect(detail.approvals.find(item => item.id === approval.id)!.status).toBe('pending');
    states[0]!.account = 'other-account@example.test';
    states[0]!.models = ['other-account-model']; states[0]!.modelDescriptors = [{ id: 'other-account-model', displayName: 'Different account label' }];
    const changed = (await call<{ connections: Connection[] }>('/api/desktop/models/refresh', 'POST', {})).data.connections.find(item => item.id === connection.id)!;
    expect(changed).toMatchObject({ status: 'error', models: [], modelDescriptors: [], modelCatalog: { status: 'unavailable' } });
    expect(JSON.stringify(changed)).not.toContain('Different account label');
    detail = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data;
    expect(detail.approvals.find(item => item.id === approval.id)!.status).toBe('rejected');
  });

  it('saves a 200-character installed model identifier through both worker creation and editing', async () => {
    const prefix = 'hf.co/organization/model-';
    const model = prefix + 'a'.repeat(200 - prefix.length);
    states[2]!.models = [model];
    const { project, worker, connection } = await setup('ollama');
    expect(worker.model).toBe(model);
    const edited = await call<{ worker: Worker }>(`/api/projects/${project.id}/workers/${worker.id}`, 'PATCH', { model });
    expect(edited.response.status).toBe(200); expect(edited.data.worker.model).toBe(model);
    expect((await startChat(project, edited.data.worker, 'long-installed-model')).status).toBe('running');
    expect(service.start).toHaveBeenCalledWith(expect.objectContaining({ model }), expect.anything());
    const rejected = await call(`/api/projects/${project.id}/workers`, 'POST', { name: 'Too long', role: 'Fixture', connectionId: connection.id, runtime: 'ollama', model: model + 'a' });
    expect(rejected.response.status).toBe(400);
  });

  it.each(['codex', 'ollama'] as const)('allows a 61st %s run while preserving request, worker and approval guards', async provider => {
    const { project, worker } = await setup(provider); seedRuns(project, worker, 60);
    const run = await startChat(project, worker, 'native-sixty-one');
    expect(run.status).toBe('running'); expect(service.start).toHaveBeenCalledOnce();
    expect((await startChat(project, worker, 'native-sixty-one')).id).toBe(run.id);
    expect(service.start).toHaveBeenCalledOnce();
    const busy = await call<{ error: { code: string } }>(`/api/projects/${project.id}/workers/${worker.id}/messages`, 'POST', { content: 'A different request', requestId: 'native-busy' });
    expect(busy.response.status).toBe(409); expect(busy.data.error.code).toBe('worker_busy');
    jobs.get(run.providerSessionId!)!.result = { status: 'completed', providerSessionId: run.providerSessionId, output: 'Native quota protocol fixture completed', error: null };
    await call(`/api/projects/${project.id}`);
    await call(`/api/projects/${project.id}/workers/${worker.id}`, 'PATCH', { status: 'paused' });
    const paused = await call<{ error: { code: string } }>(`/api/projects/${project.id}/workers/${worker.id}/messages`, 'POST', { content: 'Paused request', requestId: 'native-paused' });
    expect(paused.response.status).toBe(409); expect(paused.data.error.code).toBe('worker_paused');
    await call(`/api/projects/${project.id}/workers/${worker.id}`, 'PATCH', { status: 'idle' });
    const task = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks`, 'POST', { title: 'Still needs owner review', workerId: worker.id })).data.task;
    const proposed = await call<{ approval: Approval }>(`/api/projects/${project.id}/tasks/${task.id}/run`, 'POST', { requestId: 'native-gated' });
    expect(proposed.data.approval.status).toBe('pending'); expect(service.start).toHaveBeenCalledOnce();
  });

  it('does not count local native runs against an explicitly configured API connection', async () => {
    const { project, worker } = await setup('ollama'); seedRuns(project, worker, 61);
    const verify = vi.spyOn(providerDependencies, 'verify').mockResolvedValue({ models: ['fixture-api-model'] });
    const start = vi.spyOn(providerDependencies, 'start').mockResolvedValue({ status: 'completed', providerSessionId: null, output: 'Explicit quota API fixture; no provider request.', error: null });
    try {
      const connection = (await call<{ connection: Connection }>('/api/connections', 'POST', { name: 'Separate API fixture', provider: 'openai', apiKey: 'fixture-only-no-credential' })).data.connection;
      const apiWorker = (await call<{ worker: Worker }>(`/api/projects/${project.id}/workers`, 'POST', { name: 'API worker', role: 'Quota fixture', connectionId: connection.id, runtime: 'chat', model: 'fixture-api-model' })).data.worker;
      expect((await startChat(project, apiWorker, 'first-api-after-native')).status).toBe('completed');
      seedRuns(project, apiWorker, 59);
      const blocked = await call<{ error: { code: string } }>(`/api/projects/${project.id}/workers/${apiWorker.id}/messages`, 'POST', { content: 'API quota remains', requestId: 'api-sixty-one' });
      expect(blocked.response.status).toBe(429); expect(blocked.data.error.code).toBe('run_limit'); expect(start).toHaveBeenCalledOnce();
    } finally { verify.mockRestore(); start.mockRestore(); }
  });

  it('opens only the unmodified standalone Claude tool without accepting an office task or model', async () => {
    states[1] = { ...states[1]!, authenticated: false, authMode: 'none', status: 'signed-out', models: [], requiresProviderApproval: true };
    const connection = await call<{ error: { code: string; message: string } }>('/api/desktop/connections', 'POST', { provider: 'claude-code' });
    expect(connection.response.status).toBe(409);
    expect(connection.data.error.code).toBe('provider_approval_required');
    expect(connection.data.error.message).toContain('Native CLI sign-in or an office owner approval cannot unlock');
    expect((await call('/api/desktop/open-tool', 'POST', { provider: 'claude-code' })).response.status).toBe(200);
    expect(service.openOfficialTool).toHaveBeenCalledExactlyOnceWith('claude-code');
    for (const input of [{ provider: 'codex' }, { provider: 'claude-code', prompt: 'Office task' }, { provider: 'claude-code', model: 'any-model' }, { provider: 'claude-code', args: ['-p', 'Office task'] }]) expect((await call('/api/desktop/open-tool', 'POST', input)).response.status).toBe(400);
    expect(service.openOfficialTool).toHaveBeenCalledTimes(1);
    expect(service.start).not.toHaveBeenCalled();
    expect(database.sqlite.prepare('SELECT count(*) AS n FROM runs').get()!.n).toBe(0);
    expect(database.sqlite.prepare('SELECT count(*) AS n FROM provider_connections').get()!.n).toBe(0);
  });

  it('runs through the persisted office lifecycle in a scoped directory and preserves actual local metadata', async () => {
    const { project, worker } = await setup();
    await call(`/api/projects/${project.id}/files`, 'POST', { name: 'brief.md', content: 'Explicitly shared fixture file' });
    const run = await startChat(project, worker);
    expect(run).toMatchObject({ status: 'running', executionSource: 'desktop-codex' });
    expect(run.desktopJob).toMatchObject({ projectId: project.id, workerId: worker.id });
    expect(service.start).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ expectedAccount: 'owner@example.test' }));
    expect(await readFile(join(run.desktopJob!.workDirectory, 'brief.md'), 'utf8')).toBe('Explicitly shared fixture file');
    expect(run.desktopJob!.workDirectory).toBe(join(directory, 'workspaces', project.id, worker.id));
    const local = jobs.get(run.providerSessionId!)!;
    local.result = { status: 'completed', providerSessionId: local.info.id, output: 'Actual protocol-fixture response', error: null };
    local.info.processExitCode = 0;
    const detail = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data;
    expect(detail.runs[0]).toMatchObject({ status: 'completed', output: 'Actual protocol-fixture response', executionSource: 'desktop-codex', desktopJob: { processExitCode: 0 } });
    expect(detail.workers.find(item => item.id === worker.id)!.status).toBe('idle');
    const history = await call<{ messages: { role: string; content: string }[] }>(`/api/projects/${project.id}/workers/${worker.id}/messages`);
    expect(history.data.messages.find(item => item.role === 'assistant')!.content).toBe('Actual protocol-fixture response');
  });

  it('keeps human task approval separate from native permission decisions and never accepts a foreign job', async () => {
    const { project, worker } = await setup();
    const task = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks`, 'POST', { title: 'Approved fixture task', workerId: worker.id, requiresApproval: true })).data.task;
    const proposal = (await call<{ approval: Approval }>(`/api/projects/${project.id}/tasks/${task.id}/run`, 'POST', { requestId: 'approval-first' })).data.approval;
    expect(proposal.status).toBe('pending'); expect(service.start).not.toHaveBeenCalled();
    await call(`/api/projects/${project.id}/approvals/${proposal.id}/decision`, 'POST', { decision: 'approved' });
    const run = (await call<{ run: Run }>(`/api/projects/${project.id}/tasks/${task.id}/run`, 'POST', { requestId: 'approved-run' })).data.run;
    expect(run.status).toBe('running');
    const permission: DesktopPermission = { id: crypto.randomUUID(), jobId: run.providerSessionId!, provider: 'codex', kind: 'command', title: 'Run fixture check', description: 'Execute a local check', command: 'node check.mjs', createdAt: new Date().toISOString() };
    pending.push(permission);
    const status = (await call<{ permissions: (DesktopPermission & { workerName: string })[] }>('/api/desktop/status')).data;
    expect(status.permissions).toHaveLength(1); expect(status.permissions[0]!.workerName).toBe('Builder');
    expect(service.decidePermission).not.toHaveBeenCalled();
    expect((await call(`/api/desktop/permissions/${permission.id}/decision`, 'POST', { decision: 'allow-once' }, 'foreign-owner')).response.status).toBe(401);
    expect((await call(`/api/desktop/permissions/${crypto.randomUUID()}/decision`, 'POST', { decision: 'allow-once' })).response.status).toBe(404);
    expect((await call(`/api/desktop/permissions/${permission.id}/decision`, 'POST', { decision: 'allow-once' })).response.status).toBe(200);
    expect(service.decidePermission).toHaveBeenCalledWith(permission.id, 'allow-once');
    const detail = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data;
    expect(detail.tasks.find(item => item.id === task.id)!.status).toBe('done');
    expect(detail.runs[0]!.desktopJob!.processExitCode).toBe(0);
  });

  it('blocks sign-in changes during active jobs and rejects stale approvals after a native account switch', async () => {
    const { project, worker, connection } = await setup();
    const run = await startChat(project, worker);
    expect((await call('/api/desktop/login', 'POST', { provider: 'codex' })).response.status).toBe(409);
    expect(service.login).not.toHaveBeenCalled();
    jobs.get(run.providerSessionId!)!.result = { status: 'completed', providerSessionId: run.providerSessionId, output: 'Fixture complete', error: null };
    await call(`/api/projects/${project.id}`);
    const task = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks`, 'POST', { title: 'Requires original account', workerId: worker.id })).data.task;
    const proposal = (await call<{ approval: Approval }>(`/api/projects/${project.id}/tasks/${task.id}/run`, 'POST', { requestId: 'pending-before-switch' })).data.approval;
    states[0]!.account = 'different@example.test';
    const connections = (await call<{ connections: Connection[] }>('/api/connections')).data.connections;
    expect(connections.find(item => item.id === connection.id)!.status).toBe('error');
    const detail = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data;
    expect(detail.approvals.find(item => item.id === proposal.id)!.status).toBe('rejected');
    expect(detail.tasks.find(item => item.id === task.id)!.status).toBe('queued');
    expect((await call(`/api/projects/${project.id}/approvals/${proposal.id}/decision`, 'POST', { decision: 'approved' })).response.status).toBe(409);
  });

  it('refreshes installed local models and never enables Ollama without an installed model', async () => {
    states[2]!.models = [];
    expect((await call('/api/desktop/connections', 'POST', { provider: 'ollama' })).response.status).toBe(409);
    const pull = await call('/api/desktop/models/pull', 'POST', { model: 'qwen3:0.6b' });
    expect(pull.response.status).toBe(202); expect(service.pullModel).toHaveBeenCalledWith('qwen3:0.6b');
    states[2]!.models = ['qwen3:0.6b'];
    const { connection } = await setup('ollama');
    expect(connection).toMatchObject({ provider: 'ollama', desktopProvider: 'ollama', authMode: 'local' });
    states[2]!.models.push('another-local:latest');
    const connections = (await call<{ connections: Connection[] }>('/api/connections')).data.connections;
    expect(connections.find(item => item.id === connection.id)!.models).toEqual(['qwen3:0.6b', 'another-local:latest']);
  });

  it('serves the built-in catalog while native services are unavailable without installing anything', async () => {
    vi.mocked(service.status).mockRejectedValue(new Error('Native services are unavailable'));
    const catalog = await call<{ models: unknown[]; packs: unknown[]; updatedAt: string }>('/api/desktop/models/catalog');
    expect(catalog.response.status).toBe(200);
    expect(catalog.data.models.length).toBeGreaterThan(0);
    expect(catalog.data.packs.length).toBeGreaterThan(0);
    expect(catalog.data.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}/);
    expect(service.status).not.toHaveBeenCalled();
    expect(service.pullModel).not.toHaveBeenCalled();
    expect(service.pullModels).not.toHaveBeenCalled();
    expect((await call('/api/desktop/models/catalog', 'GET', undefined, null)).response.status).toBe(401);
  });

  it('protects maintenance controls, persists owner preferences and never accepts endpoint or tracked-list injection', async () => {
    const initial = (await call<DesktopMaintenanceStatus>('/api/desktop/maintenance')).data;
    expect(initial.settings).toEqual({ autoCheck: true, autoRuntimeUpdates: true, autoModelUpdates: true, trackedModels: [] });
    expect(engine.install).not.toHaveBeenCalled(); expect(engine.check).not.toHaveBeenCalled();
    expect((await call('/api/desktop/maintenance', 'GET', undefined, null)).response.status).toBe(401);
    expect((await call('/api/desktop/maintenance/settings', 'POST', { autoCheck: false }, owner, 'https://foreign.example')).response.status).toBe(403);
    expect((await call('/api/desktop/maintenance/settings', 'POST', { endpoint: 'http://external.example' })).response.status).toBe(400);
    expect((await call('/api/desktop/maintenance/settings', 'POST', { trackedModels: ['qwen3:0.6b'] })).response.status).toBe(400);
    const updated = await call<DesktopMaintenanceStatus>('/api/desktop/maintenance/settings', 'POST', { autoCheck: false, autoModelUpdates: false });
    expect(updated.response.status).toBe(200); expect(updated.data.settings.autoCheck).toBe(false);
    expect(JSON.parse(await readFile(join(directory, 'maintenance/maintenance.json'), 'utf8')).settings.autoModelUpdates).toBe(false);
    expect((await call('/api/desktop/runtime/install', 'POST', { url: 'https://untrusted.example/installer' })).response.status).toBe(400);
    expect(engine.install).not.toHaveBeenCalled();
    expect((await call('/api/desktop/runtime/install', 'POST', {})).response.status).toBe(200);
    expect(engine.install).toHaveBeenCalledOnce();
  });

  it('tracks only explicit installed or accepted curated selections and blocks Ollama work while maintenance applies', async () => {
    expect((await call('/api/desktop/models/track', 'POST', { models: ['not-in-the-catalog:latest'], enabled: true })).response.status).toBe(400);
    expect((await call('/api/desktop/models/track', 'POST', { models: ['qwen3:0.6b'], enabled: true, source: 'download' })).response.status).toBe(400);
    const tracked = await call<DesktopMaintenanceStatus>('/api/desktop/models/track', 'POST', { models: ['qwen3:0.6b'], enabled: true });
    expect(tracked.data.settings.trackedModels).toEqual(['qwen3:0.6b']);
    await call('/api/desktop/models/track', 'POST', { models: ['qwen3:0.6b'], enabled: false });
    vi.mocked(service.pullModel).mockRejectedValueOnce(new Error('Protocol fixture rejected download'));
    expect((await call('/api/desktop/models/pull', 'POST', { model: 'qwen3:0.6b' })).response.status).toBe(503);
    expect(maintenance.status().settings.trackedModels).toEqual([]);
    expect((await call('/api/desktop/models/pull-batch', 'POST', { models: ['qwen3:0.6b', 'custom-fixture:latest'] })).response.status).toBe(202);
    expect(maintenance.status().settings.trackedModels).toEqual(['qwen3:0.6b']);
    const { project, worker } = await setup('ollama');
    vi.spyOn(maintenance, 'applying').mockReturnValue(true);
    expect((await call('/api/desktop/models/pull', 'POST', { model: 'qwen3:0.6b' })).response.status).toBe(409);
    const run = await startChat(project, worker);
    expect(run.status).toBe('failed'); expect(run.error).toContain('maintenance');
    expect(service.start).not.toHaveBeenCalled();
  });

  it('allows unrelated Codex and provider API work while Ollama maintenance applies', async () => {
    const { project, worker } = await setup();
    vi.spyOn(maintenance, 'applying').mockReturnValue(true);
    const native = await startChat(project, worker);
    expect(native.status).toBe('running');
    expect(service.start).toHaveBeenCalledOnce();
    const verify = vi.spyOn(providerDependencies, 'verify').mockResolvedValue({ models: ['fixture-api-model'] });
    const start = vi.spyOn(providerDependencies, 'start').mockResolvedValue({ status: 'completed', providerSessionId: null, output: 'Explicit mocked API response; no provider request was made.', error: null });
    try {
      const connected = await call<{ connection: Connection }>('/api/connections', 'POST', { name: 'API protocol fixture', provider: 'openai', apiKey: 'fixture-only-no-credential' });
      expect(connected.response.status).toBe(201);
      const created = await call<{ worker: Worker }>(`/api/projects/${project.id}/workers`, 'POST', { name: 'API worker', role: 'Separate API fixture', connectionId: connected.data.connection.id, runtime: 'chat', model: 'fixture-api-model' });
      expect(created.response.status).toBe(201);
      const apiRun = await startChat(project, created.data.worker, 'separate-api-work');
      expect(apiRun).toMatchObject({ status: 'completed', executionSource: 'provider-api', output: 'Explicit mocked API response; no provider request was made.' });
      expect(start).toHaveBeenCalledOnce();
    } finally { verify.mockRestore(); start.mockRestore(); }
  });

  it('queues only an explicit, valid batch and scopes cancellation to a known download', async () => {
    expect(service.pullModels).not.toHaveBeenCalled();
    const batch = await call<{ downloads: DesktopModelDownload[] }>('/api/desktop/models/pull-batch', 'POST', { models: ['qwen3:0.6b', 'gemma3:1b'] });
    expect(batch.response.status).toBe(202);
    expect(service.pullModels).toHaveBeenCalledExactlyOnceWith(['qwen3:0.6b', 'gemma3:1b']);
    expect(batch.data.downloads.map(item => item.status)).toEqual(['queued', 'queued']);
    const id = batch.data.downloads[0]!.id;
    expect((await call(`/api/desktop/models/downloads/${id}/cancel`, 'POST', undefined, owner, 'https://foreign.example')).response.status).toBe(403);
    expect((await call(`/api/desktop/models/downloads/${id}/cancel`, 'POST', undefined, 'foreign-owner')).response.status).toBe(401);
    expect(service.cancelDownload).not.toHaveBeenCalled();
    expect((await call(`/api/desktop/models/downloads/${crypto.randomUUID()}/cancel`, 'POST')).response.status).toBe(404);
    expect((await call(`/api/desktop/models/downloads/${id}/cancel`, 'POST')).response.status).toBe(200);
    expect(service.cancelDownload).toHaveBeenCalledWith(id);
    expect((await call(`/api/desktop/models/downloads/${id}/cancel`, 'POST', {})).response.status).toBe(200);
    const status = (await call<{ downloads: DesktopModelDownload[]; hardware: { diskScope: string; totalMemoryBytes: number; cpuCount: number } }>('/api/desktop/status')).data;
    expect(status.downloads[0]!.status).toBe('cancelled');
    expect(status.hardware.diskScope).toBe('app-data-volume');
    expect(status.hardware.totalMemoryBytes).toBeGreaterThan(0);
    expect(status.hardware.cpuCount).toBeGreaterThan(0);
    downloads[1]!.status = 'completed';
    expect((await call(`/api/desktop/models/downloads/${downloads[1]!.id}/cancel`, 'POST')).response.status).toBe(409);
    expect(service.start).not.toHaveBeenCalled();
  });

  it.each([
    { models: [] },
    { models: ['qwen3:0.6b', 'qwen3:0.6b'] },
    { models: Array.from({ length: 9 }, (_, index) => `fixture:${index}`) },
    { models: ['model;command'] },
    { models: ['a'.repeat(201)] },
    { models: ['qwen3:0.6b'], autoUpdate: true },
  ])('rejects malformed or oversized batch requests before downloading: %j', async input => {
    expect((await call('/api/desktop/models/pull-batch', 'POST', input)).response.status).toBe(400);
    expect(service.pullModels).not.toHaveBeenCalled();
  });

  it('restores native connection and scoped job metadata after reopening the local database', async () => {
    const { project, worker, connection } = await setup();
    const run = await startChat(project, worker);
    const job = jobs.get(run.providerSessionId!)!;
    job.result = { status: 'completed', providerSessionId: job.info.id, output: 'Persisted protocol-fixture response', error: null };
    job.info.observations.push('Protocol fixture completed');
    job.info.processExitCode = 0;
    await call(`/api/projects/${project.id}`);
    await office.dispose(); database.close();
    database = openDesktopDatabase(join(directory, 'office.sqlite'), migrations);
    office = createDesktopOffice({ database, encryptionKey: key, userId: owner, dataDirectory: directory, version: 'restarted-test', platform: 'test', runtimes: service });
    const restored = (await call<{ connections: Connection[] }>('/api/connections')).data.connections;
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({ id: connection.id, authMode: 'subscription', desktopProvider: 'codex', status: 'connected' });
    const detail = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data;
    expect(detail.runs[0]).toMatchObject({ id: run.id, status: 'completed', output: 'Persisted protocol-fixture response', desktopJob: { id: job.info.id, processExitCode: 0, observations: ['Protocol fixture completed'] } });
    expect(service.start).toHaveBeenCalledTimes(1);
  });

  it('keeps an active native connection and cleans up its metadata only after the job ends', async () => {
    const { project, worker, connection } = await setup();
    const run = await startChat(project, worker);
    expect((await call(`/api/connections/${connection.id}`, 'DELETE')).response.status).toBe(409);
    expect(database.sqlite.prepare('SELECT id FROM desktop_connections WHERE id=?').get(connection.id)).toBeDefined();
    jobs.get(run.providerSessionId!)!.result = { status: 'completed', providerSessionId: run.providerSessionId, output: 'Fixture done', error: null };
    await call(`/api/projects/${project.id}`);
    const task = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks`, 'POST', { title: 'Pending before removal', workerId: worker.id })).data.task;
    const approval = (await call<{ approval: Approval }>(`/api/projects/${project.id}/tasks/${task.id}/run`, 'POST', { requestId: 'before-remove' })).data.approval;
    expect((await call(`/api/connections/${connection.id}`, 'DELETE')).response.status).toBe(200);
    expect(database.sqlite.prepare('SELECT id FROM desktop_connections WHERE id=?').get(connection.id)).toBeUndefined();
    const detail = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data;
    expect(detail.workers.find(item => item.id === worker.id)!.connectionId).toBeNull();
    expect(detail.approvals.find(item => item.id === approval.id)!.status).toBe('rejected');
    expect(detail.tasks.find(item => item.id === task.id)!.status).toBe('queued');
  });

  it.each(['owner@example.test', 'new-account@example.test'])('preserves approval history and requires fresh review after reconnection to %s', async account => {
    const { project, worker } = await setup();
    const task = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks`, 'POST', { title: 'Approved with original native account', workerId: worker.id })).data.task;
    const proposal = (await call<{ approval: Approval }>(`/api/projects/${project.id}/tasks/${task.id}/run`, 'POST', { requestId: 'proposal-original-account' })).data.approval;
    expect((await call(`/api/projects/${project.id}/approvals/${proposal.id}/decision`, 'POST', { decision: 'approved' })).response.status).toBe(200);
    states[0]!.account = account;
    expect((await call('/api/desktop/connections', 'POST', { provider: 'codex' })).response.status).toBe(201);
    const stale = await call<{ run: Run }>(`/api/projects/${project.id}/tasks/${task.id}/run`, 'POST', { requestId: 'stale-original-approval' });
    expect(stale.data.run.status).toBe('failed');
    expect(stale.data.run.error).toContain('fresh task approval');
    expect(service.start).not.toHaveBeenCalled();
    const detail = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data;
    expect(detail.approvals.find(item => item.id === proposal.id)!.status).toBe('approved');
    const renewed = await call<{ approval: Approval }>(`/api/projects/${project.id}/tasks/${task.id}/run`, 'POST', { requestId: 'proposal-new-account' });
    expect(renewed.data.approval).toMatchObject({ status: 'pending' });
    expect(renewed.data.approval.id).not.toBe(proposal.id);
    expect((await call(`/api/projects/${project.id}/approvals/${renewed.data.approval.id}/decision`, 'POST', { decision: 'approved' })).response.status).toBe(200);
    const fresh = await call<{ run: Run }>(`/api/projects/${project.id}/tasks/${task.id}/run`, 'POST', { requestId: 'fresh-account-approval' });
    expect(fresh.data.run.status).toBe('running');
    expect(service.start).toHaveBeenCalledTimes(1);
    expect(service.start).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ expectedAccount: account }));
  });
});

describe('hosted runtime boundary', () => {
  it('rejects desktop runtimes and Ollama before hosted database or provider execution', async () => {
    const database = createTestDatabase();
    try {
      const app = createApp(); const env = { DB: database.db };
      const request = (path: string, value: unknown) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', 'oai-authenticated-user-id': owner }, body: JSON.stringify(value) }, env);
      const project = (await (await request('/api/projects', { name: 'Hosted fixture' })).json() as { project: Project }).project;
      for (const runtime of ['desktop-codex', 'desktop-claude', 'ollama']) {
        const rejected = await request(`/api/projects/${project.id}/workers`, { name: 'No local process on Worker', role: 'Tester', runtime });
        expect(rejected.status).toBe(400); expect(await rejected.json()).toMatchObject({ error: { code: 'desktop_runtime_required' } });
      }
      const local = await request('/api/connections', { name: 'Not an API provider', provider: 'ollama', apiKey: 'fixture-not-a-key' });
      expect(local.status).toBe(400);
      expect((await app.request('/api/desktop/models/catalog', { headers: { 'oai-authenticated-user-id': owner } }, env)).status).toBe(404);
      expect((await request('/api/desktop/models/pull-batch', { models: ['qwen3:0.6b'] })).status).toBe(404);
      expect((await request(`/api/desktop/models/downloads/${crypto.randomUUID()}/cancel`, {})).status).toBe(404);
      expect((await app.request('/api/desktop/maintenance', { headers: { 'oai-authenticated-user-id': owner } }, env)).status).toBe(404);
      for (const route of ['/api/desktop/maintenance/check', '/api/desktop/maintenance/settings', '/api/desktop/runtime/install', '/api/desktop/runtime/start', '/api/desktop/runtime/cancel', '/api/desktop/models/track', '/api/desktop/models/update']) expect((await request(route, {})).status).toBe(404);
      await expect(startProviderRun({ provider: 'ollama', runtime: 'ollama', model: 'fixture-model', apiKey: 'fixture-not-a-key', instructions: '', messages: [{ role: 'user', content: 'Test' }], requestId: 'test' })).rejects.toMatchObject({ code: 'desktop_runtime_required' });
    } finally { database.close(); }
  });
});
