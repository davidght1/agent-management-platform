import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Approval, Connection, Project, ProjectDetail, Run, Task, Worker } from '@amp/office-contracts';
import { createApp } from '../src/app.js';
import { contextFor, proposalHash } from '../src/runs.js';
import { DELIVERY_WORKFLOW_POLICY, TEXT_ONLY_DELIVERY_POLICY } from '../src/delivery-workflow.js';
import { callExternalTestTool } from '../src/external-test.js';
import { OfficeStore, identifier, stamp } from '../src/store.js';
import type { OfficeEnv } from '../src/types.js';
import { createTestDatabase } from './d1-adapter.js';

describe('shared evidence-based delivery workflow', () => {
  let database: ReturnType<typeof createTestDatabase>;
  let env: OfficeEnv;
  let app: ReturnType<typeof createApp>;
  let start: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    database = createTestDatabase(); env = { DB: database.db, OFFICE_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(53))) };
    start = vi.fn(async () => ({ status: 'completed' as const, providerSessionId: null, output: 'Adapter fixture; no actual target execution is claimed.', error: null }));
    app = createApp({ start, poll: start, verify: vi.fn(async () => ({ models: ['test-model'] })) });
  });
  afterEach(() => database.close());
  async function api<T>(path: string, method = 'GET', input?: unknown, owner = 'delivery-owner') {
    const response = await app.request(path, { method, headers: { 'oai-authenticated-user-id': owner, ...(input === undefined ? {} : { 'content-type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) }, env);
    return { status: response.status, data: await response.json() as T };
  }
  async function office(name: string) {
    const created = await api<{ project: Project }>('/api/projects', 'POST', { name });
    return (await api<ProjectDetail>(`/api/projects/${created.data.project.id}`)).data;
  }
  async function configure(project: ProjectDetail) {
    const connection = (await api<{ connection: Connection }>('/api/connections', 'POST', { name: 'Isolated adapter fixture', provider: 'openai', apiKey: 'local-test-provider-key' })).data.connection;
    return (await api<{ worker: Worker }>(`/api/projects/${project.project.id}/workers/${project.workers[0]!.id}`, 'PATCH', { connectionId: connection.id, model: 'test-model', instructions: 'Keep all required owner constraints.' })).data.worker;
  }

  it('sends the same complete workflow through normal chat and managed-runtime requests without crossing offices', async () => {
    const selected = await office('Selected office'), foreign = await office('FOREIGN-OFFICE-MARKER');
    const worker = await configure(selected);
    await api(`/api/projects/${selected.project.id}/memory`, 'PUT', { content: 'OWN-EXPLICIT-SHARED-CONTEXT' });
    await api(`/api/projects/${foreign.project.id}/memory`, 'PUT', { content: 'FOREIGN-MEMORY-MARKER' });
    await api(`/api/projects/${foreign.project.id}/files`, 'POST', { name: 'private.txt', content: 'FOREIGN-FILE-MARKER' });
    const request = `/api/projects/${selected.project.id}/workers/${worker.id}/messages`;
    expect((await api<{ run: Run }>(request, 'POST', { content: 'Build and verify the requested deliverable.', requestId: 'chat-delivery' })).data.run.status).toBe('completed');
    await api(`/api/projects/${selected.project.id}/workers/${worker.id}`, 'PATCH', { runtime: 'codex' });
    expect((await api<{ run: Run }>(request, 'POST', { content: 'Inspect the actual target checks available.', requestId: 'managed-delivery' })).data.run.status).toBe('completed');
    expect(start).toHaveBeenCalledTimes(2);
    expect(start.mock.calls.map(([input]) => input.runtime)).toEqual(['chat', 'codex']);
    for (const [input] of start.mock.calls) {
      expect(input.instructions).toContain(DELIVERY_WORKFLOW_POLICY);
      expect(input.instructions).toContain('Keep all required owner constraints.');
      expect(input.instructions).toContain('OWN-EXPLICIT-SHARED-CONTEXT');
      for (const marker of ['FOREIGN-OFFICE-MARKER', 'FOREIGN-MEMORY-MARKER', 'FOREIGN-FILE-MARKER']) expect(JSON.stringify(input)).not.toContain(marker);
    }
    // Only the two explicit foreground requests invoked the adapter.
    await api(`/api/projects/${selected.project.id}`);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('provides the same bounded-capability policy to isolated assisted workers without calling any provider', async () => {
    const store = new OfficeStore(database.db, 'delivery-owner');
    const created = await callExternalTestTool(store, 'office_test_create', { name: 'Assisted delivery', requestId: 'assisted-delivery' }) as { project: Project; workers: Worker[] };
    for (const worker of created.workers) {
      const supplied = await callExternalTestTool(store, 'office_test_read_worker_context', { projectId: created.project.id, workerId: worker.id }) as { instructions: string; modelId: null };
      const serverContext = await contextFor(store, created.project.id, worker);
      expect(supplied.instructions).toBe(serverContext.instructions);
      expect(supplied.instructions).toContain(DELIVERY_WORKFLOW_POLICY);
      expect(supplied.instructions).not.toContain(TEXT_ONLY_DELIVERY_POLICY);
      expect(supplied.instructions).toContain('approval, credential, connected machine runner');
      expect(supplied.instructions).toContain('exit code or explicit runtime completion outcome');
      expect(supplied.modelId).toBeNull();
    }
    expect(start).not.toHaveBeenCalled();
    expect(database.sqlite.prepare('SELECT count(*) AS count FROM runs').get()!.count).toBe(0);
  });

  it('safely rejects a pre-policy pending proposal and refreshes it without automatic approval or execution', async () => {
    const project = await office('Approval policy migration'), worker = await configure(project);
    const task = (await api<{ task: Task }>(`/api/projects/${project.project.id}/tasks`, 'POST', { title: 'Run approved target script', description: 'Use an actually connected authorized target.', workerId: worker.id })).data.task;
    const store = new OfficeStore(database.db, 'delivery-owner');
    const current = await contextFor(store, project.project.id, worker);
    const oldContext = { ...current, instructions: current.instructions.slice(0, -(`\n\n${DELIVERY_WORKFLOW_POLICY}`).length) };
    const oldHash = await proposalHash(task, worker, oldContext), newHash = await proposalHash(task, worker, current);
    expect(oldHash).not.toBe(newHash);
    const approvalId = identifier(), now = stamp();
    database.sqlite.prepare("INSERT INTO approvals(id,project_id,task_id,worker_id,title,description,proposal_hash,status,created_at,decided_at,consumed_run_id) VALUES(?,?,?,?,?,?,?,'pending',?,NULL,NULL)").run(approvalId, project.project.id, task.id, worker.id, task.title, task.description, oldHash, now);
    const decision = await api<{ error: { code: string } }>(`/api/projects/${project.project.id}/approvals/${approvalId}/decision`, 'POST', { decision: 'approved' });
    expect(decision.status).toBe(409); expect(decision.data.error.code).toBe('approval_changed');
    const refreshed = await api<{ approval: Approval }>(`/api/projects/${project.project.id}/approvals/${approvalId}/refresh`, 'POST');
    expect(refreshed.status).toBe(200); expect(refreshed.data.approval.id).not.toBe(approvalId); expect(refreshed.data.approval.status).toBe('pending');
    expect(database.sqlite.prepare('SELECT status FROM approvals WHERE id=?').get(approvalId)!.status).toBe('rejected');
    expect(database.sqlite.prepare('SELECT proposal_hash FROM approvals WHERE id=?').get(refreshed.data.approval.id)!.proposal_hash).toBe(newHash);
    expect(start).not.toHaveBeenCalled();
    expect(database.sqlite.prepare('SELECT count(*) AS count FROM runs').get()!.count).toBe(0);
  });
});
