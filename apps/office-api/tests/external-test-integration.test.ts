import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Approval, ExternalTestRunView, Project, ProjectDetail, Task, Worker } from '@amp/office-contracts';
import { createApp } from '../src/app.js';
import { OfficeStore } from '../src/store.js';
import { managerSnapshot } from '../src/manager.js';
import type { OfficeEnv } from '../src/types.js';
import { createTestDatabase } from './d1-adapter.js';

describe('assisted-test integration with the normal office API', () => {
  let database: ReturnType<typeof createTestDatabase>;
  let app: ReturnType<typeof createApp>;
  let env: OfficeEnv;
  let start: ReturnType<typeof vi.fn>;
  let poll: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    database = createTestDatabase();
    env = { DB: database.db, OFFICE_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(21))) };
    start = vi.fn(async () => ({ status: 'completed' as const, providerSessionId: null, output: 'A real provider-adapter fixture response.', error: null }));
    poll = vi.fn(async () => ({ status: 'completed' as const, providerSessionId: null, output: 'A provider-poll fixture response.', error: null }));
    app = createApp({ start, poll, verify: vi.fn(async () => ({ models: ['fixture-model'] })) });
  });
  afterEach(() => { vi.useRealTimers(); database.close(); });
  async function api<T>(path: string, method = 'GET', input?: unknown, owner = 'owner-one') {
    const response = await app.request(`https://office.test${path}`, { method, headers: { 'oai-authenticated-user-id': owner, ...(input === undefined ? {} : { 'content-type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) }, env);
    return { status: response.status, data: await response.json() as T };
  }
  async function tool<T>(name: string, arguments_: unknown, owner = 'owner-one') {
    const response = await app.request('https://office.test/mcp', { method: 'POST', headers: { 'oai-authenticated-user-id': owner, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: crypto.randomUUID(), method: 'tools/call', params: { name, arguments: arguments_ } }) }, env);
    const rpc = await response.json() as { result: { isError?: boolean; structuredContent: T } };
    return { status: response.status, isError: rpc.result?.isError ?? false, data: rpc.result?.structuredContent };
  }
  async function lab(name = 'Current ChatGPT QA', owner = 'owner-one') {
    const result = await tool<{ project: Project; workers: Worker[] }>('office_test_create', { name, requestId: crypto.randomUUID() }, owner);
    expect(result.status).toBe(200); expect(result.isError, JSON.stringify(result.data)).toBe(false);
    expect(result.data.project.isTestOffice).toBe(true);
    return result.data;
  }
  async function newTask(projectId: string, workerId: string, title = 'Prepare a small test product', requiresApproval = false) {
    const result = await api<{ task: Task }>(`/api/projects/${projectId}/tasks`, 'POST', { title, description: 'Use only this test office context.', workerId, requiresApproval });
    expect(result.status).toBe(201); return result.data.task;
  }
  async function claim(projectId: string, taskId: string) {
    const result = await tool<{ run: ExternalTestRunView; leaseToken: string }>('office_test_claim_task', { projectId, taskId, requestId: crypto.randomUUID() });
    expect(result.isError, JSON.stringify(result.data)).toBe(false); return result.data;
  }
  it('mounts discovery through createApp but never permits identity-less tool calls', async () => {
    for (const method of ['server/discover', 'initialize', 'tools/list']) {
      const response = await app.request('https://office.test/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method }) }, env);
      expect(response.status).toBe(200);
      expect(await response.text()).not.toContain('owner-one');
    }
    const denied = await app.request('https://office.test/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'office_test_list', arguments: {} } }) }, env);
    expect(denied.status).toBe(401);
    expect(database.sqlite.prepare('SELECT count(*) AS total FROM projects').get()!.total).toBe(0);
  });
  it('keeps normal offices and provider execution unchanged while lab provider routes are disabled', async () => {
    const normal = (await api<{ project: Project }>('/api/projects', 'POST', { name: 'Production reference', goal: 'Preserve this normal office', template: 'blank' })).data.project;
    const before = (await api<ProjectDetail>(`/api/projects/${normal.id}`)).data;
    const test = await lab(), worker = test.workers.find(item => !item.isManager)!;
    const task = await newTask(test.project.id, worker.id);
    for (const [path, input] of [
      [`/api/projects/${test.project.id}/workers/${worker.id}/messages`, { content: 'Do not call a paid API', requestId: crypto.randomUUID() }],
      [`/api/projects/${test.project.id}/tasks/${task.id}/run`, { requestId: crypto.randomUUID() }],
      [`/api/projects/${test.project.id}/manager/briefing`, { requestId: crypto.randomUUID() }],
    ] as const) {
      const denied = await api<{ error: { code: string } }>(path, 'POST', input);
      expect(denied.status).toBe(409); expect(denied.data.error.code).toBe('external_test_office');
    }
    expect(start).not.toHaveBeenCalled(); expect(poll).not.toHaveBeenCalled();
    expect((await api<ProjectDetail>(`/api/projects/${normal.id}`)).data).toEqual(before);
    const connection = (await api<{ connection: { id: string } }>('/api/connections', 'POST', { name: 'Normal provider connection', provider: 'openai', apiKey: 'fixture-provider-secret-only' })).data.connection;
    expect((await api(`/api/projects/${normal.id}/workers/${before.workers[0]!.id}`, 'PATCH', { connectionId: connection.id, model: 'fixture-model' })).status).toBe(200);
    const completed = await api<{ run: { status: string } }>(`/api/projects/${normal.id}/workers/${before.workers[0]!.id}/messages`, 'POST', { content: 'Normal provider work', requestId: crypto.randomUUID() });
    expect(completed.status).toBe(200); expect(completed.data.run.status).toBe('completed'); expect(start).toHaveBeenCalledTimes(1);
    const binding = await api<{ error: { code: string } }>(`/api/projects/${test.project.id}/workers/${worker.id}`, 'PATCH', { connectionId: connection.id });
    expect(binding.status).toBe(409); expect(binding.data.error.code).toBe('external_test_office');
    expect((await api(`/api/projects/${test.project.id}/workers/${worker.id}`, 'PATCH', { runtime: 'codex' })).status).toBe(409);
    expect((await api(`/api/projects/${test.project.id}/workers`, 'POST', { name: 'No paid lab worker', role: 'Build', connectionId: connection.id })).status).toBe(409);
  });
  it('shows actual external working counts and safe task labels without exposing claim proofs', async () => {
    const test = await lab(), worker = test.workers.find(item => !item.isManager)!;
    const task = await newTask(test.project.id, worker.id, 'Build the requested preview');
    const held = await claim(test.project.id, task.id);
    const detail = (await api<ProjectDetail>(`/api/projects/${test.project.id}`)).data;
    expect(detail.project.runningCount).toBe(1); expect(detail.project.isTestOffice).toBe(true);
    expect(detail.workers.find(item => item.id === worker.id)).toMatchObject({ status: 'working', currentTask: task.title, model: 'ChatGPT-assisted test', connectionId: null, provider: null, runtime: 'chat' });
    expect(detail.runs).toEqual([]);
    expect(detail.externalTest?.runs).toHaveLength(1);
    expect(detail.externalTest?.runs[0]).toMatchObject({ id: held.run.id, status: 'working', modelId: null, executionSource: 'chatgpt_assisted_test' });
    const proof = String(database.sqlite.prepare('SELECT lease_token_hash FROM external_test_runs WHERE id=?').get(held.run.id)!.lease_token_hash);
    expect(JSON.stringify(detail)).not.toContain(proof);
    expect(JSON.stringify(detail)).not.toMatch(/lease_token_hash|context_hash|input_content|submission_hash/);
    expect((await api<ProjectDetail>(`/api/projects/${test.project.id}`, 'GET', undefined, 'another-owner')).status).toBe(404);
    expect((await api(`/api/projects/${test.project.id}`, 'PATCH', { archived: true })).status).toBe(409);
    expect((await api(`/api/projects/${test.project.id}/workers/${worker.id}`, 'PATCH', { instructions: 'Replace active instructions' })).status).toBe(409);
    expect((await api(`/api/projects/${test.project.id}/tasks/${task.id}`, 'PATCH', { title: 'Replace active task' })).status).toBe(409);
    expect((await api(`/api/projects/${test.project.id}/workers/${worker.id}`, 'PATCH', { department: 'Lab QA' })).status).toBe(200);
    expect((await api(`/api/projects/${test.project.id}/workers/${worker.id}`, 'PATCH', { status: 'paused' })).status).toBe(200);
    const paused = (await api<ProjectDetail>(`/api/projects/${test.project.id}`)).data;
    expect(paused.workers.find(item => item.id === worker.id)!.status).toBe('paused'); expect(paused.project.runningCount).toBe(1);
    const submitted = await tool('office_test_submit_reply', { projectId: test.project.id, runId: held.run.id, leaseToken: held.leaseToken, status: 'completed', content: 'A response actually supplied by this test actor.' });
    expect(submitted.isError, JSON.stringify(submitted.data)).toBe(false);
    const done = (await api<ProjectDetail>(`/api/projects/${test.project.id}`)).data;
    expect(done.project.runningCount).toBe(0); expect(done.workers.find(item => item.id === worker.id)!.status).toBe('paused'); expect(done.tasks.find(item => item.id === task.id)!.status).toBe('done');
    expect(start).not.toHaveBeenCalled(); expect(poll).not.toHaveBeenCalled();
  });
  it('keeps owner approval and proposal refresh usable without provider keys in a test office', async () => {
    const test = await lab(), worker = test.workers.find(item => !item.isManager)!;
    const task = await newTask(test.project.id, worker.id, 'Approval controlled test task', true);
    const prepared = await tool<{ approval: Approval }>('office_test_prepare_approval', { projectId: test.project.id, taskId: task.id });
    expect(prepared.isError, JSON.stringify(prepared.data)).toBe(false);
    expect(prepared.data.approval.description).toContain('Provider: ChatGPT-assisted test (no provider API)');
    expect(prepared.data.approval.description).not.toContain('Provider: null');
    const refreshed = await api<{ approval: Approval }>(`/api/projects/${test.project.id}/approvals/${prepared.data.approval.id}/refresh`, 'POST', {});
    expect(refreshed.status).toBe(200); expect(refreshed.data.approval.status).toBe('pending');
    const approved = await api<{ approval: Approval }>(`/api/projects/${test.project.id}/approvals/${refreshed.data.approval.id}/decision`, 'POST', { decision: 'approved' });
    expect(approved.status).toBe(200); expect(approved.data.approval.status).toBe('approved');
    const held = await claim(test.project.id, task.id);
    expect(held.run.approvalId).toBe(refreshed.data.approval.id);
    expect(start).not.toHaveBeenCalled();
  });
  it('expires only owned test leases on the office list and gives the Manager safe source-aware causes', async () => {
    const test = await lab(), worker = test.workers.find(item => !item.isManager)!;
    const task = await newTask(test.project.id, worker.id, 'Lease-bound task');
    const held = await claim(test.project.id, task.id);
    const other = await lab('Foreign test office', 'owner-two');
    const foreignTask = await api<{ task: Task }>(`/api/projects/${other.project.id}/tasks`, 'POST', { title: 'Foreign lease', workerId: other.workers[1]!.id, requiresApproval: false }, 'owner-two');
    const foreign = await tool<{ run: ExternalTestRunView }>('office_test_claim_task', { projectId: other.project.id, taskId: foreignTask.data.task.id, requestId: crypto.randomUUID() }, 'owner-two');
    expect(foreign.isError, JSON.stringify(foreign.data)).toBe(false);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.now() + 11 * 60_000));
    const list = await api<{ projects: Project[] }>('/api/projects');
    expect(list.data.projects.find(project => project.id === test.project.id)!.runningCount).toBe(0);
    expect(database.sqlite.prepare('SELECT status FROM external_test_runs WHERE id=?').get(held.run.id)!.status).toBe('expired');
    expect(database.sqlite.prepare('SELECT status FROM external_test_runs WHERE id=?').get(foreign.data.run.id)!.status).toBe('working');
    const store = new OfficeStore(database.db, 'owner-one'), project = await store.project(test.project.id);
    const snapshot = await managerSnapshot(store, project.id, project, await store.workers(project.id));
    expect(snapshot).toContain('chatgpt_assisted_test'); expect(snapshot).toContain('expired'); expect(snapshot).toContain('No completion is claimed');
    expect(snapshot).not.toContain('provider_or_model_not_configured');
    expect(snapshot).not.toContain('Foreign lease');
    expect(snapshot).not.toMatch(/lease_token_hash|context_hash|input_content/);
    expect(start).not.toHaveBeenCalled(); expect(poll).not.toHaveBeenCalled();
  });
});
