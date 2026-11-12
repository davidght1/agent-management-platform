import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Approval, Connection, Project, ProjectDetail, Run, Task, Worker } from '@amp/office-contracts';
import { createApp } from '../src/app.js';
import type { OfficeEnv } from '../src/types.js';
import { createTestDatabase } from './d1-adapter.js';

describe('durable task submission retry receipts (controlled provider fixtures)', () => {
  let database: ReturnType<typeof createTestDatabase>, env: OfficeEnv, app: ReturnType<typeof createApp>;
  let start: ReturnType<typeof vi.fn>;
  let project: Project, worker: Worker;
  function application() { return createApp({ start, poll: async () => ({ status: 'completed', providerSessionId: null, output: 'Fixture response.', error: null }), verify: async () => ({ models: ['fixture-model'] }) }); }
  beforeEach(async () => {
    database = createTestDatabase(); env = { DB: database.db, OFFICE_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' };
    start = vi.fn(async () => ({ status: 'completed' as const, providerSessionId: null, output: 'Fixture task response; no provider request.', error: null }));
    app = application();
    project = (await call<{ project: Project }>('/api/projects', 'POST', { name: 'Submission retry fixture', template: 'blank' })).data.project;
    const initial = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data.workers[0]!;
    const connection = (await call<{ connection: Connection }>('/api/connections', 'POST', { name: 'Fixture connection', provider: 'openai', apiKey: 'fixture-never-sent-to-a-provider' })).data.connection;
    worker = (await call<{ worker: Worker }>(`/api/projects/${project.id}/workers/${initial.id}`, 'PATCH', { connectionId: connection.id, model: 'fixture-model', runtime: 'chat' })).data.worker;
  });
  afterEach(() => database.close());
  async function call<T>(path: string, method = 'GET', input?: unknown, owner = 'task-owner') {
    const response = await app.request(path, { method, headers: { 'oai-authenticated-user-id': owner, ...(input === undefined ? {} : { 'content-type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) }, env);
    return { status: response.status, data: await response.json() as T };
  }
  async function createTask(requiresApproval = false) { return (await call<{ task: Task }>(`/api/projects/${project.id}/tasks`, 'POST', { title: 'Retry the exact work', description: 'Original safe fixture instructions.', workerId: worker.id, requiresApproval })).data.task; }
  function submit(task: Task, requestId: string, expectedUpdatedAt = task.updatedAt) { return call<{ run: Run; approval: Approval; error: { code: string; message: string } }>(`/api/projects/${project.id}/tasks/${task.id}/run`, 'POST', { requestId, expectedUpdatedAt }); }

  it('replays a recorded completed run after a lost response and application restart without starting twice', async () => {
    const task = await createTask(), requestId = crypto.randomUUID();
    const first = await submit(task, requestId); expect(first.status).toBe(200);
    expect((await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`)).data.task.status).toBe('done');
    app = application();
    const retry = await submit(task, requestId);
    expect(retry.status).toBe(200); expect(retry.data.run.id).toBe(first.data.run.id);
    expect(start).toHaveBeenCalledTimes(1);
    expect(database.sqlite.prepare('SELECT count(*) AS n FROM runs').get()?.n).toBe(1);
  });

  it('replays an active run after the task moves to running without another provider start', async () => {
    start.mockResolvedValueOnce({ status: 'running', providerSessionId: 'fixture-native-session', output: '', error: null });
    const task = await createTask(), requestId = crypto.randomUUID();
    const first = await submit(task, requestId), retry = await submit(task, requestId);
    expect(first.status).toBe(200); expect(first.data.run.status).toBe('running');
    expect(retry.status).toBe(200); expect(retry.data.run).toMatchObject({ id: first.data.run.id, status: 'running' });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('replays only the recorded pending or reviewed proposal and never treats retry as owner approval', async () => {
    const task = await createTask(true), requestId = crypto.randomUUID();
    const first = await submit(task, requestId); expect(first.status).toBe(200); expect(first.data.approval.status).toBe('pending');
    expect((await submit(task, requestId)).data.approval.id).toBe(first.data.approval.id);
    await call(`/api/projects/${project.id}/approvals/${first.data.approval.id}/decision`, 'POST', { decision: 'approved' });
    app = application();
    const reviewed = await submit(task, requestId);
    expect(reviewed.status).toBe(200); expect(reviewed.data.approval).toMatchObject({ id: first.data.approval.id, status: 'approved' });
    expect(database.sqlite.prepare('SELECT count(*) AS n FROM approvals').get()?.n).toBe(1);
    expect(start).not.toHaveBeenCalled();
  });

  it('rejects an old request after task editing and a different proposal, including an ABA restoration', async () => {
    const original = await createTask(true), requestId = crypto.randomUUID();
    const first = await submit(original, requestId); expect(first.status).toBe(200);
    const changed = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${original.id}`, 'PATCH', { description: 'Different task instructions.' })).data.task;
    const replacement = await submit(changed, crypto.randomUUID()); expect(replacement.status).toBe(200); expect(replacement.data.approval.id).not.toBe(first.data.approval.id);
    expect((await submit(original, requestId)).status).toBe(409);
    await call(`/api/projects/${project.id}/tasks/${original.id}`, 'PATCH', { description: original.description });
    expect((await submit(original, requestId)).status).toBe(409);
    expect(database.sqlite.prepare('SELECT count(*) AS n FROM approvals').get()?.n).toBe(2);
    expect(start).not.toHaveBeenCalled();
  });

  it('rejects conflicting task IDs and changed original request timestamps instead of reusing a recorded result', async () => {
    const a = await createTask(), requestId = crypto.randomUUID(); await submit(a, requestId);
    const b = await createTask();
    expect((await submit(b, requestId)).data.error.code).toBe('request_conflict');
    expect((await submit(a, requestId, '2000-01-01T00:00:00.000Z')).data.error.code).toBe('request_conflict');
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('protects receipt lookups from another owner and worker settings changed after the first submission', async () => {
    const task = await createTask(true), requestId = crypto.randomUUID(); await submit(task, requestId);
    expect((await call(`/api/projects/${project.id}/tasks/${task.id}/run`, 'POST', { requestId, expectedUpdatedAt: task.updatedAt }, 'other-owner')).status).toBe(404);
    await call(`/api/projects/${project.id}/workers/${worker.id}`, 'PATCH', { instructions: 'Changed execution instructions.' });
    expect((await submit(task, requestId)).status).toBe(409);
    await call(`/api/projects/${project.id}/workers/${worker.id}`, 'PATCH', { instructions: worker.instructions });
    expect((await submit(task, requestId)).status).toBe(409);
    expect(start).not.toHaveBeenCalled();
  });

  it('rejects a recorded run retry after an explicit status-only task edit', async () => {
    const task = await createTask(), requestId = crypto.randomUUID(); await submit(task, requestId);
    const current = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`)).data.task;
    expect((await call(`/api/projects/${project.id}/tasks/${task.id}`, 'PATCH', { status: 'queued', expectedUpdatedAt: current.updatedAt })).status).toBe(200);
    expect((await submit(task, requestId)).status).toBe(409);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('serializes concurrent identical submissions and permits a safe subsequent retry', async () => {
    const task = await createTask(), requestId = crypto.randomUUID();
    const attempts = await Promise.all([submit(task, requestId), submit(task, requestId)]);
    expect(attempts.some(result => result.status === 200)).toBe(true);
    expect(attempts.every(result => result.status === 200 || result.status === 409)).toBe(true);
    const final = await submit(task, requestId);
    expect(final.status).toBe(200); expect(start).toHaveBeenCalledTimes(1);
    expect(attempts.filter(result => result.status === 200).every(result => result.data.run.id === final.data.run.id)).toBe(true);
  });

  it('does not let a failed preflight permanently claim a request that never created an outcome', async () => {
    const task = await createTask(); await call(`/api/projects/${project.id}/workers/${worker.id}`, 'PATCH', { model: '' });
    const requestId = crypto.randomUUID(), failed = await submit(task, requestId);
    expect(failed.status).toBe(409); expect(failed.data.error.code).toBe('connection_required');
    expect(database.sqlite.prepare('SELECT count(*) AS n FROM task_run_requests').get()?.n).toBe(0);
    await call(`/api/projects/${project.id}/workers/${worker.id}`, 'PATCH', { model: 'fixture-model' });
    expect((await submit(task, requestId)).status).toBe(200); expect(start).toHaveBeenCalledTimes(1);
  });

  it('recovers an exact durable run when the process stopped before binding its receipt outcome', async () => {
    const task = await createTask(), requestId = crypto.randomUUID(), first = await submit(task, requestId);
    const saved = database.sqlite.prepare('SELECT * FROM task_run_requests WHERE project_id=? AND request_id=?').get(project.id, requestId)!;
    // A disposable fixture reconstructs the pre-binding crash boundary.
    database.sqlite.prepare('DELETE FROM task_run_requests WHERE project_id=? AND request_id=?').run(project.id, requestId);
    database.sqlite.prepare('INSERT INTO task_run_requests(project_id,request_id,claim_id,task_id,worker_id,expected_updated_at,input_hash) VALUES (?,?,?,?,?,?,?)').run(project.id, requestId, String(saved.claim_id), task.id, worker.id, task.updatedAt, String(saved.input_hash));
    app = application();
    const retry = await submit(task, requestId);
    expect(retry.status).toBe(200); expect(retry.data.run.id).toBe(first.data.run.id); expect(start).toHaveBeenCalledTimes(1);
    expect(database.sqlite.prepare('SELECT run_id FROM task_run_requests WHERE project_id=? AND request_id=?').get(project.id, requestId)?.run_id).toBe(first.data.run.id);
  });

  it('never adopts an arbitrary current proposal for an unfinished different request', async () => {
    const task = await createTask(true), originalId = crypto.randomUUID(); await submit(task, originalId);
    const saved = database.sqlite.prepare('SELECT * FROM task_run_requests WHERE project_id=? AND request_id=?').get(project.id, originalId)!;
    const current = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`)).data.task, unfinishedId = crypto.randomUUID();
    database.sqlite.prepare('INSERT INTO task_run_requests(project_id,request_id,claim_id,task_id,worker_id,expected_updated_at,input_hash) VALUES (?,?,?,?,?,?,?)').run(project.id, unfinishedId, crypto.randomUUID(), task.id, worker.id, current.updatedAt, String(saved.input_hash));
    const retry = await submit(current, unfinishedId);
    expect(retry.status).toBe(409); expect(retry.data.error.code).toBe('task_request_in_progress');
    expect(retry.data.error.message).toContain('review its existing approvals');
    expect(start).not.toHaveBeenCalled(); expect(database.sqlite.prepare('SELECT count(*) AS n FROM approvals').get()?.n).toBe(1);
  });
});
