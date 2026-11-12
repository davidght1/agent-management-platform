import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, ProjectDetail, Task, Worker, WorkerPatchRequest } from '@amp/office-contracts';
import { createApp } from '../src/app.js';
import { OfficeStore } from '../src/store.js';
import { createTestDatabase } from './d1-adapter.js';

describe('worker profile optimistic concurrency (real SQLite, no provider calls)', () => {
  let database: ReturnType<typeof createTestDatabase>, app: ReturnType<typeof createApp>;
  beforeEach(() => { database = createTestDatabase(); app = createApp(); });
  afterEach(() => { database.close(); vi.restoreAllMocks(); });
  async function call<T>(path: string, method = 'GET', input?: unknown, owner = 'worker-owner') {
    const response = await app.request(path, { method, headers: { 'oai-authenticated-user-id': owner, ...(input === undefined ? {} : { 'content-type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) }, { DB: database.db });
    return { status: response.status, data: await response.json() as T };
  }
  async function fixture() {
    const created = await call<{ project: Project }>('/api/projects', 'POST', { name: 'Worker edit concurrency', template: 'blank' });
    const projectId = created.data.project.id;
    const detail = (await call<ProjectDetail>(`/api/projects/${projectId}`)).data;
    const worker = detail.workers[0]!;
    expect(worker.editRevision).toBe(0);
    return { projectId, worker, path: `/api/projects/${projectId}/workers/${worker.id}` };
  }
  const snapshot = (worker: Worker, changes: WorkerPatchRequest = {}): WorkerPatchRequest => ({ name: worker.name, role: worker.role, jobTitle: worker.jobTitle, department: worker.department, reportingManagerId: worker.reportingManagerId, workspace: worker.workspace, instructions: worker.instructions, connectionId: worker.connectionId, runtime: worker.runtime, model: worker.model, color: worker.color, avatar: worker.avatar, isManager: worker.isManager, expectedEditRevision: worker.editRevision, ...changes });

  it('rejects a stale profile snapshot without restoring old instructions/model or cancelling a newer approval/receipt', async () => {
    const { worker, path, projectId } = await fixture();
    const tabA = await call<{ worker: Worker }>(path, 'PATCH', snapshot(worker, { instructions: 'Tab A instructions', model: 'fixture-new-model' }));
    expect(tabA.status).toBe(200); expect(tabA.data.worker.editRevision).toBe(1);
    const task = (await call<{ task: Task }>(`/api/projects/${projectId}/tasks`, 'POST', { title: 'Keep this current proposal', workerId: worker.id })).data.task;
    const approvalId = crypto.randomUUID(), claimId = crypto.randomUUID();
    database.sqlite.prepare("INSERT INTO approvals(id,project_id,task_id,worker_id,title,description,proposal_hash,status) VALUES(?,?,?,?,?,?,?,'pending')").run(approvalId, projectId, task.id, worker.id, task.title, 'Explicit protocol fixture proposal; no owner decision.', 'b'.repeat(64));
    database.sqlite.prepare("UPDATE tasks SET status='needs_approval' WHERE id=?").run(task.id);
    database.sqlite.prepare("UPDATE workers SET status='waiting_approval' WHERE id=?").run(worker.id);
    database.sqlite.prepare('INSERT INTO task_run_requests(project_id,request_id,claim_id,task_id,worker_id,input_hash,approval_id) VALUES(?,?,?,?,?,?,?)').run(projectId, 'fixture-receipt', claimId, task.id, worker.id, 'c'.repeat(64), approvalId);
    const tabB = await call<{ error: { code: string } }>(path, 'PATCH', snapshot(worker, { department: 'Tab B draft department', avatar: 11 }));
    expect(tabB.status).toBe(409); expect(tabB.data.error.code).toBe('worker_changed');
    expect((await call<{ worker: Worker }>(path)).data.worker).toMatchObject({ instructions: 'Tab A instructions', model: 'fixture-new-model', department: worker.department, editRevision: 1 });
    expect(database.sqlite.prepare('SELECT status,decided_at FROM approvals WHERE id=?').get(approvalId)).toMatchObject({ status: 'pending', decided_at: null });
    expect(database.sqlite.prepare('SELECT status FROM tasks WHERE id=?').get(task.id)?.status).toBe('needs_approval');
    expect(database.sqlite.prepare('SELECT invalidated_at FROM task_run_requests WHERE claim_id=?').get(claimId)?.invalidated_at).toBeNull();
    expect(database.sqlite.prepare("SELECT count(*) total FROM activity WHERE project_id=? AND kind='worker.updated'").get(projectId)?.total).toBe(1);
    const reviewed = await call<{ worker: Worker }>(path, 'PATCH', snapshot(tabA.data.worker, { department: 'Reviewed profile change' }));
    expect(reviewed.status).toBe(200); expect(reviewed.data.worker.editRevision).toBe(2);
    expect(reviewed.data.worker).toMatchObject({ instructions: 'Tab A instructions', model: 'fixture-new-model', department: 'Reviewed profile change' });
    expect(database.sqlite.prepare('SELECT status FROM approvals WHERE id=?').get(approvalId)?.status).toBe('pending');
    expect(database.sqlite.prepare('SELECT invalidated_at FROM task_run_requests WHERE claim_id=?').get(claimId)?.invalidated_at).toBeNull();
  });

  it('allows exactly one simultaneous writer and records only its winning side effects', async () => {
    const { worker, path, projectId } = await fixture(), original = OfficeStore.prototype.worker;
    let reads = 0, release: () => void = () => {};
    const bothRead = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(OfficeStore.prototype, 'worker').mockImplementation(async function (this: OfficeStore, officeId, workerId) {
      const result = await original.call(this, officeId, workerId);
      if (workerId === worker.id && ++reads <= 2) { if (reads === 2) release(); await bothRead; }
      return result;
    });
    const results = await Promise.all([call(path, 'PATCH', snapshot(worker, { department: 'Department A' })), call(path, 'PATCH', snapshot(worker, { department: 'Department B' }))]);
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    const saved = (await call<{ worker: Worker }>(path)).data.worker;
    expect(saved.editRevision).toBe(1); expect(['Department A', 'Department B']).toContain(saved.department);
    expect(database.sqlite.prepare("SELECT count(*) total FROM activity WHERE project_id=? AND kind='worker.updated'").get(projectId)?.total).toBe(1);
  });

  it('does not invalidate an editor for automatic runtime statuses but versions deliberate pause/reactivation', async () => {
    const { worker, path } = await fixture();
    for (const status of ['working', 'waiting_approval', 'error', 'idle']) database.sqlite.prepare('UPDATE workers SET status=?,current_task=? WHERE id=?').run(status, 'Operational fixture state only', worker.id);
    expect((await call<{ worker: Worker }>(path)).data.worker.editRevision).toBe(0);
    const edited = await call<{ worker: Worker }>(path, 'PATCH', { department: 'Profile still current', expectedEditRevision: 0 });
    expect(edited.status).toBe(200); expect(edited.data.worker.editRevision).toBe(1);
    const paused = await call<{ worker: Worker }>(path, 'PATCH', { status: 'paused', expectedEditRevision: 1 });
    expect(paused.status).toBe(200); expect(paused.data.worker).toMatchObject({ status: 'paused', editRevision: 2 });
    expect((await call(path, 'PATCH', { status: 'idle', expectedEditRevision: 1 })).status).toBe(409);
    expect((await call(path, 'PATCH', { status: 'idle', expectedEditRevision: 2 })).data).toMatchObject({ worker: { status: 'idle', editRevision: 3 } });
  });

  it('keeps legacy partial callers compatible and unchanged versioned saves free of invalidation/activity', async () => {
    const { worker, path, projectId } = await fixture();
    expect((await call<{ worker: Worker }>(path, 'PATCH', snapshot(worker))).data.worker.editRevision).toBe(0);
    expect(database.sqlite.prepare("SELECT count(*) total FROM activity WHERE project_id=? AND kind='worker.updated'").get(projectId)?.total).toBe(0);
    expect((await call<{ worker: Worker }>(path, 'PATCH', { department: 'Legacy partial caller' })).data.worker.editRevision).toBe(1);
    expect((await call(path, 'PATCH', { expectedEditRevision: -1, department: 'Invalid token' })).status).toBe(400);
    expect((await call(path, 'PATCH', { editRevision: 9, department: 'Cannot force a revision' })).status).toBe(400);
  });

  it('retains owner/project guards on current-profile reads and versioned writes', async () => {
    const { worker, path } = await fixture();
    expect((await call(path, 'GET', undefined, 'another-owner')).status).toBe(404);
    expect((await call(path, 'PATCH', snapshot(worker, { department: 'Foreign edit' }), 'another-owner')).status).toBe(404);
    expect((await call<{ worker: Worker }>(path)).data.worker.editRevision).toBe(0);
  });
});
