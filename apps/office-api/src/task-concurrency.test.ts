import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, Task, TaskPatchRequest } from '@amp/office-contracts';
import { createApp } from './app.js';
import { OfficeStore } from './store.js';
import { createTestDatabase } from '../tests/d1-adapter.js';

describe('task editor optimistic concurrency with real SQLite', () => {
  let database: ReturnType<typeof createTestDatabase>, app: ReturnType<typeof createApp>;
  const env = () => ({ DB: database.db });
  beforeEach(() => { database = createTestDatabase(); app = createApp(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-12T09:00:00.000Z')); });
  afterEach(() => { database.close(); vi.useRealTimers(); vi.restoreAllMocks(); });
  async function call<T>(path: string, method = 'GET', input?: unknown, owner = 'task-owner') {
    const response = await app.request(path, { method, headers: { 'oai-authenticated-user-id': owner, ...(input === undefined ? {} : { 'content-type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) }, env());
    return { status: response.status, data: await response.json() as T };
  }
  async function fixture() {
    const created = await call<{ project: Project }>('/api/projects', 'POST', { name: 'Concurrent task edits', template: 'blank' });
    expect(created.status).toBe(201);
    const base = `/api/projects/${created.data.project.id}/tasks`;
    const response = await call<{ task: Task }>(base, 'POST', { title: 'Original title', description: 'Original instructions', requiresApproval: true });
    expect(response.status).toBe(201);
    return { projectId: created.data.project.id, task: response.data.task, path: `${base}/${response.data.task.id}` };
  }
  const snapshot = (task: Task, changes: TaskPatchRequest = {}): TaskPatchRequest => ({ title: task.title, description: task.description, workerId: task.workerId, requiresApproval: task.requiresApproval, expectedUpdatedAt: task.updatedAt, ...changes });

  it('rejects a stale full form snapshot and preserves the other client’s instructions even within one millisecond', async () => {
    const { task, path, projectId } = await fixture();
    const tabA = await call<{ task: Task }>(path, 'PATCH', snapshot(task, { description: 'Tab A corrected instructions' }));
    expect(tabA.status).toBe(200); expect(Date.parse(tabA.data.task.updatedAt)).toBe(Date.parse(task.updatedAt) + 1);
    const proposalId = crypto.randomUUID();
    database.sqlite.prepare("INSERT INTO approvals(id,project_id,task_id,worker_id,title,description,proposal_hash,status,created_at) VALUES(?,?,?,NULL,?,?,?,'pending',?)").run(proposalId, projectId, task.id, tabA.data.task.title, tabA.data.task.description, 'a'.repeat(64), tabA.data.task.updatedAt);
    const tabB = await call<{ error: { code: string } }>(path, 'PATCH', snapshot(task, { title: 'Tab B title draft' }));
    expect(tabB.status).toBe(409); expect(tabB.data.error.code).toBe('task_changed');
    expect(database.sqlite.prepare('SELECT status,decided_at FROM approvals WHERE id=?').get(proposalId)).toMatchObject({ status: 'pending', decided_at: null });
    expect((await call<{ task: Task }>(path)).data.task).toMatchObject({ title: 'Original title', description: 'Tab A corrected instructions', updatedAt: tabA.data.task.updatedAt });
    expect(database.sqlite.prepare("SELECT count(*) total FROM activity WHERE project_id=? AND kind='task.updated'").get(projectId)?.total).toBe(1);
    const reviewed = await call<{ task: Task }>(path, 'PATCH', snapshot(tabA.data.task, { title: 'Tab B title after review' }));
    expect(reviewed.status).toBe(200);
    expect(reviewed.data.task).toMatchObject({ title: 'Tab B title after review', description: 'Tab A corrected instructions' });
    expect(Date.parse(reviewed.data.task.updatedAt)).toBe(Date.parse(tabA.data.task.updatedAt) + 1);
  });

  it('lets only one simultaneous edit win and records no losing approval/activity side effects', async () => {
    const { task, path, projectId } = await fixture();
    const original = OfficeStore.prototype.task;
    let reads = 0, release: () => void = () => {};
    const bothRead = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(OfficeStore.prototype, 'task').mockImplementation(async function (this: OfficeStore, officeId, taskId) {
      const value = await original.call(this, officeId, taskId);
      if (taskId === task.id && ++reads <= 2) { if (reads === 2) release(); await bothRead; }
      return value;
    });
    const results = await Promise.all([
      call<{ task: Task }>(path, 'PATCH', snapshot(task, { title: 'Client A', description: 'Instructions A' })),
      call<{ task: Task }>(path, 'PATCH', snapshot(task, { title: 'Client B', description: 'Instructions B' })),
    ]);
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    const saved = (await call<{ task: Task }>(path)).data.task;
    expect(saved.title === 'Client A' ? saved.description : saved.title === 'Client B' ? saved.description : '').toBe(saved.title === 'Client A' ? 'Instructions A' : 'Instructions B');
    expect(database.sqlite.prepare("SELECT count(*) total FROM activity WHERE project_id=? AND kind='task.updated'").get(projectId)?.total).toBe(1);
  });

  it('keeps legacy partial patches compatible while versioned no-op and stale edits remain distinguishable', async () => {
    const { task, path } = await fixture();
    const legacy = await call<{ task: Task }>(path, 'PATCH', { description: 'Legacy partial API caller' });
    expect(legacy.status).toBe(200); expect(legacy.data.task.title).toBe(task.title);
    const noChange = await call<{ task: Task }>(path, 'PATCH', snapshot(legacy.data.task));
    expect(noChange.status).toBe(200); expect(noChange.data.task.updatedAt).toBe(legacy.data.task.updatedAt);
    expect((await call(path, 'PATCH', { expectedUpdatedAt: task.updatedAt })).status).toBe(409);
    expect((await call(path, 'PATCH', { expectedUpdatedAt: 'not-a-version', title: 'Invalid token' })).status).toBe(400);
  });

  it('retains owner and project isolation even with a valid version token', async () => {
    const { task, path } = await fixture();
    expect((await call(path, 'PATCH', snapshot(task, { title: 'Foreign edit' }), 'another-owner')).status).toBe(404);
    expect((await call<{ task: Task }>(path)).data.task.title).toBe(task.title);
  });
});
