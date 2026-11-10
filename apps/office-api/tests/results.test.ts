import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, ProjectDetail, ProjectResult, ResultFeedback, ResultsResponse, Task } from '@amp/office-contracts';
import { createApp } from '../src/app.js';
import type { OfficeEnv } from '../src/types.js';
import { createTestDatabase } from './d1-adapter.js';

describe('durable result delivery and feedback workflow', () => {
  let database: ReturnType<typeof createTestDatabase>;
  let env: OfficeEnv;
  let app: ReturnType<typeof createApp>;
  beforeEach(() => {
    database = createTestDatabase();
    env = { DB: database.db };
    app = createApp({ start: vi.fn(async () => { throw new Error('A result request must not start a model'); }), poll: vi.fn(async () => { throw new Error('No provider run should be active in these result fixtures'); }) });
  });
  afterEach(() => database.close());
  async function call<T>(path: string, method = 'GET', input?: unknown, owner = 'owner-a') {
    const response = await app.request(`https://office.test${path}`, { method, headers: { 'oai-authenticated-user-id': owner, ...(input === undefined ? {} : { 'content-type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) }, env);
    return { status: response.status, data: await response.json() as T };
  }
  async function office(name = 'Delivery QA', owner = 'owner-a') {
    const created = await call<{ project: Project }>('/api/projects', 'POST', { name, template: 'blank' }, owner);
    expect(created.status).toBe(201);
    return (await call<ProjectDetail>(`/api/projects/${created.data.project.id}`, 'GET', undefined, owner)).data;
  }
  async function task(project: ProjectDetail, owner = 'owner-a') {
    const created = await call<{ task: Task }>(`/api/projects/${project.project.id}/tasks`, 'POST', { title: 'Build a small website', workerId: project.workers[0]!.id }, owner);
    expect(created.status).toBe(201); return created.data.task;
  }
  function sourceRun(project: ProjectDetail, output = 'A usable source output.', taskId: string | null = null, status: 'completed' | 'running' = 'completed') {
    const id = crypto.randomUUID(), now = new Date().toISOString();
    database.sqlite.prepare(`INSERT INTO runs (id,project_id,worker_id,task_id,request_id,provider,runtime,model,status,output,error,created_at,finished_at) VALUES (?,?,?,?,?,'openai','chat','test-model',?,?,NULL,?,?)`).run(id, project.project.id, project.workers[0]!.id, taskId, crypto.randomUUID(), status, output, now, status === 'completed' ? now : null);
    return id;
  }
  it('adopts a completed source only on request, previews a real URL, and records a complete review cycle', async () => {
    const project = await office(), assigned = await task(project);
    const runId = sourceRun(project, 'Website implementation source from the selected worker.', assigned.id);
    expect((await call<ResultsResponse>(`/api/projects/${project.project.id}/results`)).data).toEqual({ results: [], feedback: [] });
    const created = await call<{ result: ProjectResult }>(`/api/projects/${project.project.id}/results`, 'POST', { title: 'Project preview', kind: 'website', status: 'ready_for_review', url: 'https://example.test/demo', runId });
    expect(created.status).toBe(201);
    expect(created.data.result).toMatchObject({ projectId: project.project.id, workerId: project.workers[0]!.id, taskId: assigned.id, runId, content: 'Website implementation source from the selected worker.', status: 'ready_for_review', url: 'https://example.test/demo' });
    const result = created.data.result, path = `/api/projects/${project.project.id}/results/${result.id}`;
    const changes = await call<{ result: ProjectResult; feedback: ResultFeedback }>(`${path}/feedback`, 'POST', { content: 'The navigation needs a clearer back button.', status: 'changes_requested', expectedUpdatedAt: result.updatedAt });
    expect(changes.status).toBe(201);
    expect(changes.data.result.status).toBe('changes_requested');
    expect(changes.data.feedback).toMatchObject({ projectId: project.project.id, resultId: result.id, content: 'The navigation needs a clearer back button.' });
    expect(Date.parse(changes.data.result.updatedAt)).toBeGreaterThan(Date.parse(result.updatedAt));
    const stale = await call(path, 'PATCH', { title: 'Stale overwrite', expectedUpdatedAt: result.updatedAt });
    expect(stale.status).toBe(409);
    const accepted = await call<{ result: ProjectResult }>(`${path}/feedback`, 'POST', { content: 'Reviewed the new navigation; this version is accepted.', status: 'accepted', expectedUpdatedAt: changes.data.result.updatedAt });
    expect(accepted.status).toBe(201); expect(accepted.data.result.status).toBe('accepted');
    const revised = await call<{ result: ProjectResult }>(path, 'PATCH', { content: 'A materially different website implementation.', status: 'accepted', expectedUpdatedAt: accepted.data.result.updatedAt });
    expect(revised.status).toBe(200); expect(revised.data.result.status).toBe('draft');
    const saved = (await call<ResultsResponse>(`/api/projects/${project.project.id}/results`)).data;
    expect(saved.results).toHaveLength(1); expect(saved.feedback).toHaveLength(2);
    expect(saved.results[0]!.content).toBe('A materially different website implementation.');
    const feed = (await call<ProjectDetail>(`/api/projects/${project.project.id}`)).data.activity;
    expect(JSON.stringify(feed)).not.toContain('A materially different website implementation.');
    expect(JSON.stringify(feed)).not.toContain('The navigation needs a clearer back button.');
  });
  it('keeps result, feedback and every source association inside their owner and office', async () => {
    const a = await office('Office A'), b = await office('Office B'), other = await office('Other owner', 'owner-b');
    const foreignTask = await task(b), foreignRun = sourceRun(b, 'FOREIGN PRIVATE OUTPUT', foreignTask.id);
    const foreignFile = await call<{ file: { id: string } }>(`/api/projects/${b.project.id}/files`, 'POST', { name: 'foreign.txt', content: 'FOREIGN FILE' });
    const root = `/api/projects/${a.project.id}/results`;
    for (const relation of [{ workerId: b.workers[0]!.id }, { taskId: foreignTask.id }, { runId: foreignRun }, { fileId: foreignFile.data.file.id }]) {
      const rejected = await call(root, 'POST', { title: 'Wrong office', kind: 'report', ...relation });
      expect(rejected.status).toBe(404);
      expect(JSON.stringify(rejected.data)).not.toMatch(/FOREIGN PRIVATE OUTPUT|FOREIGN FILE/);
    }
    expect((await call(`/api/projects/${other.project.id}/results`)).status).toBe(404);
    const local = await call<{ result: ProjectResult }>(root, 'POST', { title: 'Local report', kind: 'report', content: 'OWN RESULT' });
    expect(local.status).toBe(201);
    const foreignPath = `/api/projects/${b.project.id}/results/${local.data.result.id}`;
    expect((await call(foreignPath, 'PATCH', { status: 'accepted', expectedUpdatedAt: local.data.result.updatedAt })).status).toBe(404);
    expect((await call(`${foreignPath}/feedback`, 'POST', { content: 'Wrong result', expectedUpdatedAt: local.data.result.updatedAt })).status).toBe(404);
    expect((await call(`${root}/${local.data.result.id}/feedback`, 'POST', { content: 'Other owner', expectedUpdatedAt: local.data.result.updatedAt }, 'owner-b')).status).toBe(404);
    expect((await call<ResultsResponse>(`/api/projects/${b.project.id}/results`)).data).toEqual({ results: [], feedback: [] });
  });
  it('rejects unsafe website URLs and never fetches a submitted external website server-side', async () => {
    const project = await office(), root = `/api/projects/${project.project.id}/results`;
    const fetcher = vi.spyOn(globalThis, 'fetch');
    try {
      for (const url of [undefined, '', 'http://example.test', 'javascript:alert(1)', 'data:text/html,test', 'https://user:password@example.test', 'https://office.test/#/office/x', 'https://OFFICE.TEST.:8443/#/office/x']) {
        expect((await call(root, 'POST', { title: 'Preview', kind: 'website', url })).status).toBe(400);
      }
      expect((await call(root, 'POST', { title: 'Working preview URL', kind: 'website', url: 'https://example.test/#/app' })).status).toBe(201);
      expect(fetcher).not.toHaveBeenCalled();
    } finally { fetcher.mockRestore(); }
  });
  it('requires coherent finished sources and refuses silent UTF-8 truncation', async () => {
    const project = await office(), assigned = await task(project), another = await task(project);
    const runId = sourceRun(project, 'Source result', assigned.id), root = `/api/projects/${project.project.id}/results`;
    expect((await call(root, 'POST', { title: 'Mismatched task', kind: 'code', runId, taskId: another.id })).status).toBe(409);
    const otherWorker = await call<{ worker: { id: string } }>(`/api/projects/${project.project.id}/workers`, 'POST', { name: 'Another worker', role: 'Review' });
    expect((await call(root, 'POST', { title: 'Mismatched worker', kind: 'code', runId, workerId: otherWorker.data.worker.id })).status).toBe(409);
    const oversized = sourceRun(project, '🙂'.repeat(20_001));
    expect((await call(root, 'POST', { title: 'Too much source', kind: 'code', runId: oversized })).status).toBe(413);
    const explicit = await call<{ result: ProjectResult }>(root, 'POST', { title: 'Explicit bounded excerpt', kind: 'code', runId: oversized, content: 'Reviewed excerpt' });
    expect(explicit.status).toBe(201); expect(explicit.data.result.content).toBe('Reviewed excerpt');
    const active = sourceRun(project, 'Incomplete output', null, 'running');
    expect((await call(root, 'POST', { title: 'Active source', kind: 'code', runId: active })).status).toBe(409);
  });
  it('serializes feedback decisions without duplicate or stale writes', async () => {
    const project = await office(), root = `/api/projects/${project.project.id}/results`;
    const created = (await call<{ result: ProjectResult }>(root, 'POST', { title: 'Decision target', kind: 'document', content: 'Review this version' })).data.result;
    const path = `${root}/${created.id}/feedback`;
    const responses = await Promise.all([
      call(path, 'POST', { content: 'First review', status: 'accepted', expectedUpdatedAt: created.updatedAt }),
      call(path, 'POST', { content: 'Concurrent old review', status: 'changes_requested', expectedUpdatedAt: created.updatedAt }),
    ]);
    expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
    const saved = (await call<ResultsResponse>(root)).data;
    expect(saved.feedback).toHaveLength(1);
    expect(['accepted', 'changes_requested']).toContain(saved.results[0]!.status);
  });
  it('retains adopted file snapshots and feedback after source deletion, and makes archives read-only', async () => {
    const project = await office(), root = `/api/projects/${project.project.id}/results`;
    const file = (await call<{ file: { id: string } }>(`/api/projects/${project.project.id}/files`, 'POST', { name: 'product.md', content: '# An adopted product specification' })).data.file;
    const created = (await call<{ result: ProjectResult }>(root, 'POST', { title: 'Specification', kind: 'document', fileId: file.id })).data.result;
    expect(created.content).toBe('# An adopted product specification');
    const feedback = await call<{ result: ProjectResult }>(`${root}/${created.id}/feedback`, 'POST', { content: 'This is useful', expectedUpdatedAt: created.updatedAt });
    expect(feedback.status).toBe(201);
    expect((await call(`/api/projects/${project.project.id}/files/${file.id}`, 'DELETE')).status).toBe(200);
    const saved = (await call<ResultsResponse>(root)).data;
    expect(saved.results[0]).toMatchObject({ fileId: null, content: '# An adopted product specification' });
    expect(saved.feedback).toHaveLength(1);
    expect((await call(`/api/projects/${project.project.id}`, 'PATCH', { archived: true })).status).toBe(200);
    expect((await call(root, 'POST', { title: 'No archived write', kind: 'report' })).status).toBe(409);
    expect((await call(`${root}/${created.id}`, 'PATCH', { status: 'accepted', expectedUpdatedAt: saved.results[0]!.updatedAt })).status).toBe(409);
    expect((await call(`${root}/${created.id}/feedback`, 'POST', { content: 'No archived feedback', expectedUpdatedAt: saved.results[0]!.updatedAt })).status).toBe(409);
    expect((await call<ResultsResponse>(root)).data.feedback).toHaveLength(1);
  });
});
