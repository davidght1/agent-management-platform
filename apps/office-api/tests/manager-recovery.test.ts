import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Approval, Connection, Project, ProjectDetail, Run, Task, Worker } from '@amp/office-contracts';
import { OUTPUT_TOKEN_LIMIT_WARNING } from '@amp/office-contracts';
import { openDesktopDatabase } from '../../desktop/src/database.js';
import { createApp } from '../src/app.js';
import type { OfficeEnv } from '../src/types.js';
import type { ProviderRunInput, ProviderRunResult } from '../src/providers/index.js';
import { managerSnapshot } from '../src/manager.js';
import { OfficeStore } from '../src/store.js';

const migrations = fileURLToPath(new URL('../drizzle/', import.meta.url));
const complete = (): ProviderRunResult => ({ status: 'completed', providerSessionId: null, output: 'Explicit recovery protocol fixture, no provider was called.', error: null });

describe('manager failure and approval recovery through the office API (controlled provider fixtures)', () => {
  let database: ReturnType<typeof openDesktopDatabase>;
  let env: OfficeEnv;
  let app: ReturnType<typeof createApp>;
  let start: ReturnType<typeof vi.fn<(input: ProviderRunInput) => Promise<ProviderRunResult>>>;
  let poll: ReturnType<typeof vi.fn>;
  let project: Project;
  let manager: Worker;
  let worker: Worker;
  let connection: Connection;
  beforeEach(async () => {
    database = openDesktopDatabase(':memory:', migrations);
    env = { DB: database.db, OFFICE_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', DESKTOP_MODE: true };
    start = vi.fn<(input: ProviderRunInput) => Promise<ProviderRunResult>>(async () => complete()); poll = vi.fn(async () => complete());
    app = createApp({ start, poll, verify: async () => ({ models: ['fixture-model'] }) });
    project = (await call<{ project: Project }>('/api/projects', 'POST', { name: 'Recovery office', template: 'blank' })).data.project;
    connection = await connect('Manager fixture');
    const initial = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data.workers[0]!;
    manager = (await call<{ worker: Worker }>(`/api/projects/${project.id}/workers/${initial.id}`, 'PATCH', { connectionId: connection.id, runtime: 'chat', model: 'fixture-model' })).data.worker;
    worker = (await call<{ worker: Worker }>(`/api/projects/${project.id}/workers`, 'POST', { name: 'Recovery analyst', role: 'Task recovery', connectionId: connection.id, runtime: 'chat', model: 'fixture-model' })).data.worker;
  });
  afterEach(() => { database.close(); });
  async function call<T>(path: string, method = 'GET', input?: unknown, owner = 'recovery-owner') {
    const response = await app.request(path, { method, headers: { 'oai-authenticated-user-id': owner, ...(input === undefined ? {} : { 'content-type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) }, env);
    return { status: response.status, data: await response.json() as T };
  }
  async function connect(name: string) {
    return (await call<{ connection: Connection }>('/api/connections', 'POST', { name, provider: 'openai', apiKey: 'fixture-credential-never-sent-to-provider' })).data.connection;
  }
  async function task(requiresApproval = false) {
    return (await call<{ task: Task }>(`/api/projects/${project.id}/tasks`, 'POST', { title: 'RECOVERY-TASK-MARKER', description: 'A controlled API fixture task.', workerId: worker.id, requiresApproval })).data.task;
  }
  function runTask(task: Task, requestId: string) { return call<{ run: Run; approval: Approval }>(`/api/projects/${project.id}/tasks/${task.id}/run`, 'POST', { requestId }); }
  async function briefing(route: 'briefing' | 'chat' = 'briefing') {
    const path = route === 'briefing' ? `/api/projects/${project.id}/manager/briefing` : `/api/projects/${project.id}/workers/${manager.id}/messages`;
    const result = await call<{ run: Run }>(path, 'POST', { requestId: crypto.randomUUID(), ...(route === 'chat' ? { content: 'What is blocking the office?' } : {}) });
    expect(result.status).toBe(200);
    const input = start.mock.calls.at(-1)![0];
    return input.instructions + '\n' + input.messages.map(message => message.content).join('\n');
  }

  it('reports an idle worker with a disconnected connection without sharing private transcripts or keys', async () => {
    const unavailable = await connect('Private connection label');
    await call(`/api/projects/${project.id}/workers/${worker.id}`, 'PATCH', { connectionId: unavailable.id });
    database.sqlite.prepare("UPDATE provider_connections SET status='error' WHERE id=?").run(unavailable.id);
    database.sqlite.prepare("INSERT INTO messages(id,project_id,worker_id,role,content) VALUES (?,?,?,'user','PRIVATE-WORKER-TRANSCRIPT')").run(crypto.randomUUID(), project.id, worker.id);
    const foreign = (await call<{ project: Project }>('/api/projects', 'POST', { name: 'FOREIGN-OFFICE-MARKER' }, 'another-owner')).data.project;
    const input = await briefing();
    expect(input).toContain('connection_needs_attention'); expect(input).toContain(worker.id);
    for (const marker of ['PRIVATE-WORKER-TRANSCRIPT', 'fixture-credential-never-sent-to-provider', 'Private connection label', 'FOREIGN-OFFICE-MARKER', foreign.id]) expect(input).not.toContain(marker);
  });

  it('reports a missing native model while allowing custom API model IDs outside an advertised catalog', async () => {
    await call(`/api/projects/${project.id}/workers/${worker.id}`, 'PATCH', { runtime: 'desktop-codex', model: 'removed-native-model' });
    const api = (await call<{ worker: Worker }>(`/api/projects/${project.id}/workers`, 'POST', { name: 'Custom API model', role: 'API fixture', connectionId: connection.id, runtime: 'chat', model: 'custom-api-model' })).data.worker;
    const input = await briefing();
    expect(input).toContain('model_not_in_native_inventory'); expect(input).toContain(worker.id);
    // IDs occur in attention entries; the full roster deliberately excludes IDs.
    expect(input).not.toContain(api.id);
  });

  it.each(['[]', '[7]', '[""]', '["not a native id"]'])('reports an unknown native inventory safely for %s without claiming a selected model is absent', async catalog => {
    await call(`/api/projects/${project.id}/workers/${worker.id}`, 'PATCH', { runtime: 'desktop-codex' });
    database.sqlite.prepare('UPDATE provider_connections SET models_json=? WHERE id=?').run(catalog, connection.id);
    const input = await briefing();
    expect(input).toContain('native_model_inventory_unavailable'); expect(input).toContain(worker.id);
    expect(input).not.toContain('model_not_in_native_inventory');
    expect(start).toHaveBeenCalledOnce();
  });

  it.each(['briefing', 'chat'] as const)('refreshes actual run state before a manager %s snapshot', async route => {
    const pending = await task();
    start.mockResolvedValueOnce({ status: 'running', providerSessionId: 'recovery-session', output: '', error: null });
    const run = (await runTask(pending, 'before-offline')).data.run;
    poll.mockResolvedValueOnce({ status: 'failed', providerSessionId: 'recovery-session', output: '', error: 'OFFLINE-FAILURE-MARKER: local execution stopped.' });
    const input = await briefing(route);
    expect(poll).toHaveBeenCalledOnce(); expect(input).toContain('OFFLINE-FAILURE-MARKER'); expect(input).toContain(run.id);
    const detail = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data;
    expect(detail.tasks.find(item => item.id === pending.id)!.status).toBe('failed');
  });

  it('keeps a cancelled task and its run reason in manager attention until a fresh retry succeeds', async () => {
    const pending = await task();
    start.mockResolvedValueOnce({ status: 'cancelled', providerSessionId: 'cancelled-session', output: '', error: 'APP-STOPPED-MARKER: the desktop app closed.' });
    const run = (await runTask(pending, 'cancelled-task')).data.run;
    const input = await briefing();
    expect(input).toContain('APP-STOPPED-MARKER'); expect(input).toContain(run.id);
    const detail = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data;
    expect(detail.tasks.find(item => item.id === pending.id)!.status).toBe('failed');
    expect((await runTask(pending, 'fresh-retry')).data.run.status).toBe('completed');
  });

  it('reports completed-but-incomplete output as current attention, retaining raw status and excluding private artifact bodies', async () => {
    const pending = await task();
    start.mockResolvedValueOnce({ status: 'completed', providerSessionId: null, output: 'PRIVATE-PARTIAL-HTML-BODY', error: OUTPUT_TOKEN_LIMIT_WARNING });
    const run = (await runTask(pending, 'incomplete-response')).data.run;
    expect(run).toMatchObject({ status: 'completed', error: OUTPUT_TOKEN_LIMIT_WARNING });
    const input = await briefing();
    expect(input).toContain('output_incomplete'); expect(input).toContain(run.id); expect(input).toContain('"outputIncomplete":true');
    expect(input).not.toContain('PRIVATE-PARTIAL-HTML-BODY');
    const store = new OfficeStore(env.DB, 'recovery-owner');
    const snapshot = JSON.parse(await managerSnapshot(store, project.id, await store.project(project.id), await store.workers(project.id)));
    expect(snapshot.incompleteOutputCurrentWorkerCount).toBe(1);
    expect(snapshot.incompleteOutputHistoryCount).toBe(1);
    expect(snapshot.incompleteOutputRunsExcerptFirst8[0]).toMatchObject({ runId: run.id, status: 'completed', outputIncomplete: true, attentionScope: 'current_attention' });
    expect(snapshot.recentFailedRunsExcerptFirst8.some((item: { runId: string }) => item.runId === run.id)).toBe(false);
    // A successful deliberate follow-up clears current warning attention; the
    // old bounded diagnostic must not pretend the fresh response is incomplete.
    expect((await runTask(await task(), 'complete-followup')).data.run.status).toBe('completed');
    const fresh = JSON.parse(await managerSnapshot(store, project.id, await store.project(project.id), await store.workers(project.id)));
    expect(fresh.incompleteOutputCurrentWorkerCount).toBe(0);
    expect(fresh.incompleteOutputRunsExcerptFirst8[0]).toMatchObject({ runId: run.id, attentionScope: 'historical_diagnostic' });
  });

  it('does not label an ordinary completed response or a generic non-prefix message as incomplete output', async () => {
    const pending = await task();
    const run = (await runTask(pending, 'ordinary-response')).data.run;
    expect(run.status).toBe('completed');
    const store = new OfficeStore(env.DB, 'recovery-owner');
    for (const error of ['Ordinary metadata without a trusted output warning prefix', 'output incomplete: this is not the canonical trusted prefix']) {
      database.sqlite.prepare('UPDATE runs SET error=? WHERE id=?').run(error, run.id);
      const snapshot = JSON.parse(await managerSnapshot(store, project.id, await store.project(project.id), await store.workers(project.id)));
      expect(snapshot.incompleteOutputCurrentWorkerCount).toBe(0);
      expect(snapshot.incompleteOutputHistoryCount).toBe(0);
      expect(snapshot.incompleteOutputRunsExcerptFirst8).toEqual([]);
      expect(snapshot.workersNeedingAttentionExcerptFirst12.some((item: { reasons: string[] }) => item.reasons.includes('output_incomplete'))).toBe(false);
    }
  });

  it('requires a new owner decision after denial and after a failed approved run', async () => {
    const pending = await task(true), rejected = (await runTask(pending, 'first-proposal')).data.approval;
    await call(`/api/projects/${project.id}/approvals/${rejected.id}/decision`, 'POST', { decision: 'rejected' });
    const retried = (await runTask(pending, 'after-denial')).data.approval;
    expect(retried.id).not.toBe(rejected.id); expect(retried.status).toBe('pending'); expect(start).not.toHaveBeenCalled();
    await call(`/api/projects/${project.id}/approvals/${retried.id}/decision`, 'POST', { decision: 'approved' });
    start.mockResolvedValueOnce({ status: 'failed', providerSessionId: null, output: '', error: 'Controlled offline fixture' });
    expect((await runTask(pending, 'approved-offline')).data.run.status).toBe('failed');
    const renewed = (await runTask(pending, 'after-failure')).data.approval;
    expect(renewed.status).toBe('pending'); expect(renewed.id).not.toBe(retried.id); expect(start).toHaveBeenCalledOnce();
    expect((await call(`/api/projects/${project.id}/approvals/${rejected.id}/decision`, 'POST', { decision: 'approved' })).status).toBe(409);
  });
});
