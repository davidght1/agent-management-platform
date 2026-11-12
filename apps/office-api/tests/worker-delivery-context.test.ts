import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Activity, Connection, Project, ProjectDetail, ProjectResult, Run, Task, Worker } from '@amp/office-contracts';
import { createApp } from '../src/app.js';
import { contextFor, proposalHash } from '../src/runs.js';
import { LOCAL_MODEL_INPUT_BYTES, TEXT_ONLY_DELIVERY_POLICY } from '../src/delivery-workflow.js';
import { OfficeStore, identifier } from '../src/store.js';
import type { OfficeEnv } from '../src/types.js';
import { createTestDatabase } from './d1-adapter.js';

describe('worker-owned deliverable and feedback context', () => {
  let db: ReturnType<typeof createTestDatabase>, env: OfficeEnv, app: ReturnType<typeof createApp>;
  beforeEach(() => { db = createTestDatabase(); env = { DB: db.db }; app = createApp({ start: vi.fn(), poll: vi.fn(), verify: vi.fn() }); });
  afterEach(() => db.close());
  async function api<T>(path: string, method = 'GET', input?: unknown, owner = 'context-owner') {
    const response = await app.request(path, { method, headers: { 'oai-authenticated-user-id': owner, ...(input === undefined ? {} : { 'content-type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) }, env);
    expect(response.status).toBeLessThan(300);
    return await response.json() as T;
  }
  async function office(name: string, owner = 'context-owner') { return (await api<{ project: Project }>('/api/projects', 'POST', { name }, owner)).project; }
  async function builder(project: Project, name = 'Builder', owner = 'context-owner') { return (await api<{ worker: Worker }>(`/api/projects/${project.id}/workers`, 'POST', { name, role: 'Builder', instructions: 'REQUIRED-BUILDER-CONSTRAINT' }, owner)).worker; }
  async function result(project: Project, worker: Worker, title: string, content: string, owner = 'context-owner') {
    return (await api<{ result: ProjectResult }>(`/api/projects/${project.id}/results`, 'POST', { title, kind: 'code', content, workerId: worker.id }, owner)).result;
  }

  it('supplies the worker’s own artifact/owner feedback, never another worker’s result body or conversation', async () => {
    const project = await office('Own office'), worker = await builder(project), teammate = await builder(project, 'Other builder');
    const foreign = await office('Foreign office', 'another-owner'), foreignWorker = await builder(foreign, 'Foreign builder', 'another-owner');
    const own = await result(project, worker, 'Own page', '<!doctype html><p>OWN-ARTIFACT-MARKER</p>');
    await result(project, teammate, 'Other page', 'OTHER-WORKER-ARTIFACT-MARKER');
    await result(foreign, foreignWorker, 'Foreign page', 'FOREIGN-ARTIFACT-MARKER', 'another-owner');
    db.sqlite.prepare("INSERT INTO messages(id,project_id,worker_id,role,content,run_id,created_at) VALUES(?,?,?,'user',?,NULL,?)").run(identifier(), project.id, teammate.id, 'OTHER-PRIVATE-CHAT-MARKER', new Date().toISOString());
    const store = new OfficeStore(db.db, 'context-owner');
    const task = { id: identifier(), projectId: project.id, title: 'Revise owner feedback', description: 'Preserve working controls.', workerId: worker.id, status: 'queued' as const, requiresApproval: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    const before = await proposalHash(task, worker, await contextFor(store, project.id, worker));
    await api(`/api/projects/${project.id}/results/${own.id}/feedback`, 'POST', { content: 'OWN-FEEDBACK-MARKER: fix keyboard behavior.', expectedUpdatedAt: own.updatedAt, status: 'changes_requested' });
    const context = await contextFor(store, project.id, worker);
    expect(context.instructions).toContain('OWN-ARTIFACT-MARKER'); expect(context.instructions).toContain('OWN-FEEDBACK-MARKER');
    expect(context.instructions).toContain(own.id); expect(context.instructions).toContain('changes_requested');
    for (const secret of ['OTHER-WORKER-ARTIFACT-MARKER', 'FOREIGN-ARTIFACT-MARKER', 'OTHER-PRIVATE-CHAT-MARKER']) expect(JSON.stringify(context)).not.toContain(secret);
    expect(await proposalHash(task, worker, context)).not.toBe(before);
    expect(db.sqlite.prepare('SELECT count(*) AS count FROM runs').get()!.count).toBe(0);
  });

  it('prioritizes exact current artifact and feedback while bounding optional local history/shared excerpts', async () => {
    const project = await office('Local budget'), worker = await builder(project);
    const artifact = '<!doctype html><html><body>' + 'x'.repeat(11_000) + '</body></html>';
    const own = await result(project, worker, 'Saved page', artifact);
    await api(`/api/projects/${project.id}/results/${own.id}/feedback`, 'POST', { content: 'Fix the accessible name without changing storage.', expectedUpdatedAt: own.updatedAt, status: 'changes_requested' });
    await api(`/api/projects/${project.id}/memory`, 'PUT', { content: 'M'.repeat(16_000) });
    for (let i = 0; i < 5; i++) await api(`/api/projects/${project.id}/files`, 'POST', { name: `shared-${i}.txt`, content: 'F'.repeat(6_000) });
    for (let i = 0; i < 5; i++) db.sqlite.prepare("INSERT INTO messages(id,project_id,worker_id,role,content,run_id,created_at) VALUES(?,?,?,'assistant',?,NULL,?)").run(identifier(), project.id, worker.id, i === 0 ? artifact : 'old'.repeat(4_000), new Date().toISOString());
    const latest = `Repair this complete source; preserve required behavior:\n${artifact}`;
    const context = await contextFor(new OfficeStore(db.db, 'context-owner'), project.id, { ...worker, runtime: 'ollama' }, latest);
    const input = [context.instructions, ...context.messages.map(message => message.content), latest].join('\n\n');
    expect(new TextEncoder().encode(input).length).toBeLessThanOrEqual(LOCAL_MODEL_INPUT_BYTES);
    expect(context.instructions).toContain('REQUIRED-BUILDER-CONSTRAINT');
    expect(context.instructions).toContain(TEXT_ONLY_DELIVERY_POLICY);
    expect(context.instructions).toContain('Exact artifact already included in current request');
    expect(context.instructions).toContain('Fix the accessible name');
    expect(context.messages.every(message => message.content !== artifact)).toBe(true);
    expect(context.instructions).toContain('Excerpt ends');
  });

  it('rejects oversized required local context instead of silently removing the task or constraints', async () => {
    const project = await office('Required context'), worker = await builder(project);
    await expect(contextFor(new OfficeStore(db.db, 'context-owner'), project.id, { ...worker, runtime: 'ollama' }, 'x'.repeat(LOCAL_MODEL_INPUT_BYTES))).rejects.toMatchObject({ code: 'worker_context_too_large' });
  });

  it('safely stores a bounded partial response and labels completion without accepting a product', async () => {
    env.OFFICE_ENCRYPTION_KEY = btoa('isolated-context-test-key'.padEnd(32, '!'));
    const start = vi.fn(async () => ({ status: 'completed' as const, providerSessionId: null, output: '<!doctype html>' + 'ש🙂'.repeat(30_000), error: null }));
    app = createApp({ start, poll: start, verify: vi.fn(async () => ({ models: ['fixture'] })) });
    const project = await office('Output integrity'), initial = await builder(project);
    const connection = (await api<{ connection: Connection }>('/api/connections', 'POST', { name: 'Protocol fixture', provider: 'openai', apiKey: 'isolated-fixture-not-a-real-key' })).connection;
    const worker = (await api<{ worker: Worker }>(`/api/projects/${project.id}/workers/${initial.id}`, 'PATCH', { connectionId: connection.id, model: 'fixture' })).worker;
    const task = (await api<{ task: Task }>(`/api/projects/${project.id}/tasks`, 'POST', { title: 'Generate a page', workerId: worker.id, requiresApproval: false })).task;
    const response = await api<{ run: Run }>(`/api/projects/${project.id}/tasks/${task.id}/run`, 'POST', { requestId: identifier() });
    expect(response.run.status).toBe('completed'); expect(response.run.error).toMatch(/^Output incomplete:/);
    expect(response.run.output.startsWith('<!doctype html>')).toBe(true);
    expect(new TextEncoder().encode(response.run.output).length).toBeLessThanOrEqual(80_000);
    const detail = await api<ProjectDetail>(`/api/projects/${project.id}`);
    expect(detail.tasks.find(item => item.id === task.id)?.status).toBe('done');
    const activity = detail.activity as Activity[];
    expect(activity.find(item => item.kind === 'run.completed')?.title).toBe('Response completed');
    expect(db.sqlite.prepare('SELECT count(*) AS count FROM project_results').get()!.count).toBe(0);
  });
});
