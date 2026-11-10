import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Approval, ExternalTestRunView, Project, ProjectDetail, Task, Worker } from '@amp/office-contracts';
import { createApp } from '../src/app.js';
import { registerMcpRoutes } from '../src/mcp.js';
import type { OfficeEnv, OfficeHonoEnv } from '../src/types.js';
import { createTestDatabase } from './d1-adapter.js';

interface ToolResponse<T> { jsonrpc: '2.0'; result?: { isError?: boolean; structuredContent: T; content: { type: string; text: string }[] }; error?: { code: number; message: string }; }
interface ToolError { error: { code: string; status: number; message: string }; }
interface TestCreated { project: Project; workers: Worker[]; }
interface Claimed { run: ExternalTestRunView; leaseToken: string; replay?: boolean; context: { instructions: string; messages: { role: string; content: string }[]; managerStatus: unknown }; }

describe('stateless MCP assisted-test workflow', () => {
  let database: ReturnType<typeof createTestDatabase>;
  let env: OfficeEnv;
  let app: Hono<OfficeHonoEnv>;
  let api: ReturnType<typeof createApp>;
  let start: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    database = createTestDatabase(); env = { DB: database.db };
    start = vi.fn(async () => { throw new Error('MCP must never invoke a provider'); });
    api = createApp({ start, poll: start, verify: start });
    app = new Hono<OfficeHonoEnv>(); registerMcpRoutes(app);
  });
  afterEach(() => { vi.useRealTimers(); database.close(); });
  async function rpc<T>(method: string, params?: unknown, owner: string | null = 'test-owner') {
    const response = await app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', ...(owner ? { 'oai-authenticated-user-id': owner } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 'test-request', method, ...(params === undefined ? {} : { params }) }) }, env);
    return { status: response.status, data: await response.json() as ToolResponse<T> };
  }
  async function tool<T>(name: string, args: unknown = {}, owner: string | null = 'test-owner') { return rpc<T>('tools/call', { name, arguments: args }, owner); }
  async function action<T>(name: string, args: unknown = {}, owner = 'test-owner') {
    const response = await tool<T>(name, args, owner);
    expect(response.status).toBe(200); expect(response.data.result?.isError, JSON.stringify(response.data)).not.toBe(true);
    return response.data.result!.structuredContent;
  }
  async function apiCall<T>(path: string, method = 'GET', input?: unknown, owner = 'test-owner') {
    const response = await api.request(path, { method, headers: { 'oai-authenticated-user-id': owner, ...(input === undefined ? {} : { 'content-type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) }, env);
    return { status: response.status, data: await response.json() as T };
  }
  const create = (name = 'MCP test office', owner = 'test-owner') => action<TestCreated>('office_test_create', { name, requestId: `create-${name}`, goal: `Goal for ${name}` }, owner);
  const createTask = (office: TestCreated, worker: Worker, requiresApproval = false, title = 'Build a test artifact') => action<{ task: Task }>('office_test_create_task', { projectId: office.project.id, workerId: worker.id, title, description: 'Use only the isolated supplied context.', requiresApproval });
  const claim = (office: TestCreated, task: Task, requestId = 'claim-one') => action<Claimed>('office_test_claim_task', { projectId: office.project.id, taskId: task.id, requestId });
  const errorCode = (response: Awaited<ReturnType<typeof tool<ToolError>>>) => response.data.result?.structuredContent.error.code;

  it('exposes static discovery without identity but requires trusted user identity before every data tool', async () => {
    const discovered = await rpc<{ supportedVersions: string[] }>('server/discover', undefined, null);
    expect(discovered.status).toBe(200); expect((discovered.data.result as unknown as { supportedVersions: string[] }).supportedVersions).toEqual(['2026-07-28']);
    const catalog = await rpc<{ tools: { name: string; inputSchema: unknown }[] }>('tools/list', undefined, null);
    const names = (catalog.data.result as unknown as { tools: { name: string }[] }).tools.map((tool) => tool.name);
    expect(names).toContain('office_test_list'); expect(names).not.toContain('office_test_approve');
    expect((await tool('office_test_list', {}, null)).status).toBe(401);
    expect((await tool('office_test_create', { name: 'No identity', requestId: 'no-auth', ownerId: 'test-owner' }, null)).status).toBe(401);
    expect((await action<{ offices: unknown[] }>('office_test_list')).offices).toEqual([]);
    expect(database.sqlite.prepare('SELECT count(*) AS total FROM projects').get()!.total).toBe(0);
    expect(start).not.toHaveBeenCalled();
  });

  it('creates recoverable isolated offices and rejects real-office, foreign-owner and cross-office identifiers', async () => {
    const real = (await apiCall<{ project: Project }>('/api/projects', 'POST', { name: 'REAL-OFFICE-MARKER' })).data.project;
    const first = await create(), second = await create('Different test');
    expect(first.workers.map((worker) => worker.name).sort()).toEqual(['Builder', 'Manager', 'Tester']);
    expect(first.workers.every((worker) => worker.connectionId === null && worker.model === 'ChatGPT-assisted test')).toBe(true);
    expect((await create()).project.id).toBe(first.project.id);
    expect((await action<{ offices: { projectId: string }[] }>('office_test_list')).offices.map((office) => office.projectId).sort()).toEqual([first.project.id, second.project.id].sort());
    expect((await action<{ offices: unknown[] }>('office_test_list', {}, 'another-owner')).offices).toEqual([]);
    expect(errorCode(await tool<ToolError>('office_test_get_status', { projectId: real.id }))).toBe('test_office_not_found');
    expect(errorCode(await tool<ToolError>('office_test_get_status', { projectId: first.project.id }, 'another-owner'))).toBe('test_office_not_found');
    expect(errorCode(await tool<ToolError>('office_test_read_worker_context', { projectId: first.project.id, workerId: second.workers[0]!.id }))).toBe('not_found');
    expect(errorCode(await tool<ToolError>('office_test_create_task', { projectId: real.id, workerId: first.workers[0]!.id, title: 'Attempt real mutation' }))).toBe('test_office_not_found');
    const realDetail = (await apiCall<ProjectDetail>(`/api/projects/${real.id}`)).data;
    expect(realDetail.tasks).toEqual([]); expect(realDetail.runs).toEqual([]);
    expect(start).not.toHaveBeenCalled();
  });

  it('requires a current human decision, never approves, and consumes an immutable approval only once', async () => {
    const office = await create(), worker = office.workers.find((worker) => worker.name === 'Builder')!;
    const pending = await action<{ task: Task }>('office_test_create_task', { projectId: office.project.id, workerId: worker.id, title: 'Human decision required' });
    expect(pending.task.requiresApproval).toBe(true);
    expect(errorCode(await tool<ToolError>('office_test_claim_task', { projectId: office.project.id, taskId: pending.task.id, requestId: 'not-approved' }))).toBe('owner_approval_required');
    const proposal = await action<{ approval: Approval }>('office_test_prepare_approval', { projectId: office.project.id, taskId: pending.task.id });
    expect(proposal.approval.status).toBe('pending');
    expect((await tool('office_test_approve', { projectId: office.project.id, approvalId: proposal.approval.id })).data.error?.code).toBe(-32602);
    expect((await apiCall(`/api/projects/${office.project.id}/approvals/${proposal.approval.id}/decision`, 'POST', { decision: 'approved' })).status).toBe(200);
    const claimed = await claim(office, pending.task, 'owner-approved');
    expect(claimed.run.approvalId).toBe(proposal.approval.id);
    expect(database.sqlite.prepare('SELECT consumed_run_id FROM approvals WHERE id=?').get(proposal.approval.id)!.consumed_run_id).toBeNull();
    await action('office_test_submit_reply', { projectId: office.project.id, runId: claimed.run.id, leaseToken: claimed.leaseToken, status: 'completed', content: 'Actual current assistant reply in the local integration scenario.' });
    await apiCall(`/api/projects/${office.project.id}/tasks/${pending.task.id}`, 'PATCH', { status: 'queued' });
    expect(errorCode(await tool<ToolError>('office_test_claim_task', { projectId: office.project.id, taskId: pending.task.id, requestId: 'cannot-reuse-approval' }))).toBe('owner_approval_required');
    const newProposal = await action<{ approval: Approval }>('office_test_prepare_approval', { projectId: office.project.id, taskId: pending.task.id });
    expect(newProposal.approval.id).not.toBe(proposal.approval.id); expect(newProposal.approval.status).toBe('pending');
    expect(database.sqlite.prepare('SELECT count(*) AS total FROM runs').get()!.total).toBe(0);
    expect(start).not.toHaveBeenCalled();
  });

  it('protects task snapshots from stale approval and never starts a configured normal provider path for test offices', async () => {
    const office = await create(), worker = office.workers[1]!;
    const planned = await createTask(office, worker, true);
    const proposal = await action<{ approval: Approval }>('office_test_prepare_approval', { projectId: office.project.id, taskId: planned.task.id });
    await apiCall(`/api/projects/${office.project.id}/approvals/${proposal.approval.id}/decision`, 'POST', { decision: 'approved' });
    await apiCall(`/api/projects/${office.project.id}/memory`, 'PUT', { content: 'Shared context changed after approval.' });
    expect(errorCode(await tool<ToolError>('office_test_claim_task', { projectId: office.project.id, taskId: planned.task.id, requestId: 'stale-approval' }))).toBe('owner_approval_required');
    expect((await apiCall(`/api/projects/${office.project.id}/tasks/${planned.task.id}/run`, 'POST', { requestId: 'normal-run-blocked' })).status).toBe(409);
    expect((await apiCall(`/api/projects/${office.project.id}/workers/${worker.id}/messages`, 'POST', { content: 'Normal provider path blocked', requestId: 'normal-message-blocked' })).status).toBe(409);
    expect((await apiCall(`/api/projects/${office.project.id}/manager/briefing`, 'POST', { requestId: 'normal-briefing-blocked' })).status).toBe(409);
    expect(start).not.toHaveBeenCalled();
  });

  it('returns the exact approved context even if shared memory changes immediately after the atomic claim', async () => {
    const office = await create(), worker = office.workers[1]!;
    await apiCall(`/api/projects/${office.project.id}/memory`, 'PUT', { content: 'APPROVED-FROZEN-SHARED-CONTEXT' });
    const planned = await createTask(office, worker, true);
    const proposal = await action<{ approval: Approval }>('office_test_prepare_approval', { projectId: office.project.id, taskId: planned.task.id });
    await apiCall(`/api/projects/${office.project.id}/approvals/${proposal.approval.id}/decision`, 'POST', { decision: 'approved' });
    const batch = env.DB.batch.bind(env.DB);
    let changed = false;
    env.DB.batch = async <T>(statements: D1PreparedStatement[]) => {
      const result = await batch<T>(statements);
      if (!changed && (statements[0] as unknown as { sql: string }).sql.startsWith('INSERT INTO external_test_runs')) {
        changed = true;
        database.sqlite.prepare('UPDATE project_memory SET content=? WHERE project_id=?').run('NEW-CONTEXT-AFTER-CLAIM', office.project.id);
      }
      return result;
    };
    const claimed = await claim(office, planned.task);
    expect(claimed.context.instructions).toContain('APPROVED-FROZEN-SHARED-CONTEXT');
    expect(claimed.context.instructions).not.toContain('NEW-CONTEXT-AFTER-CLAIM');
    expect(errorCode(await tool<ToolError>('office_test_claim_task', { projectId: office.project.id, taskId: planned.task.id, requestId: 'claim-one' }))).toBe('test_context_changed');
    const result = await action<{ run: ExternalTestRunView }>('office_test_submit_reply', { projectId: office.project.id, runId: claimed.run.id, leaseToken: claimed.leaseToken, status: 'completed', content: 'Actual reply using the originally supplied approved context.' });
    expect(result.run.status).toBe('completed'); expect(start).not.toHaveBeenCalled();
  });

  it('claims once, stores only token hashes, rotates retry leases and persists one actual reply/result without normal runs', async () => {
    const office = await create(), builder = office.workers.find((worker) => worker.name === 'Builder')!;
    const planned = await createTask(office, builder), original = await claim(office, planned.task);
    expect(original.run.status).toBe('working'); expect(original.run.modelId).toBeNull();
    expect(JSON.stringify(database.sqlite.prepare('SELECT * FROM external_test_runs WHERE id=?').get(original.run.id))).not.toContain(original.leaseToken);
    const replay = await claim(office, planned.task);
    expect(replay.run.id).toBe(original.run.id); expect(replay.leaseToken).not.toBe(original.leaseToken);
    expect(errorCode(await tool<ToolError>('office_test_submit_reply', { projectId: office.project.id, runId: original.run.id, leaseToken: original.leaseToken, status: 'completed', content: 'Old token must fail.' }))).toBe('lease_token_invalid');
    expect(errorCode(await tool<ToolError>('office_test_finish', { projectId: office.project.id }))).toBe('test_runs_active');
    const payload = { projectId: office.project.id, runId: replay.run.id, leaseToken: replay.leaseToken, status: 'completed', content: '<h1>ACTUAL-ASSISTANT-TEST-REPLY</h1>' };
    expect(errorCode(await tool<ToolError>('office_test_submit_reply', payload, 'another-owner'))).toBe('test_office_not_found');
    const submitted = await action<{ run: ExternalTestRunView }>('office_test_submit_reply', payload);
    expect(submitted.run.output).toBe(payload.content); expect(submitted.run.executionSource).toBe('chatgpt_assisted_test');
    expect((await action<{ run: ExternalTestRunView }>('office_test_submit_reply', payload)).run.id).toBe(submitted.run.id);
    expect(errorCode(await tool<ToolError>('office_test_submit_reply', { ...payload, content: 'Different replay content' }))).toBe('test_run_final');
    expect(database.sqlite.prepare("SELECT count(*) AS total FROM messages WHERE worker_id=? AND role='assistant'").get(builder.id)!.total).toBe(1);
    const saved = await action<{ resultId: string }>('office_test_save_result', { projectId: office.project.id, runId: replay.run.id, title: 'Review actual test reply', kind: 'code' });
    const row = database.sqlite.prepare('SELECT * FROM project_results WHERE id=?').get(saved.resultId)!;
    expect(row.content).toBe(payload.content); expect(row.run_id).toBeNull(); expect(row.worker_id).toBe(builder.id); expect(row.status).toBe('ready_for_review');
    expect((await action<{ resultId: string }>('office_test_save_result', { projectId: office.project.id, runId: replay.run.id, title: 'Retry adoption', kind: 'code' })).resultId).toBe(saved.resultId);
    const status = await action<unknown>('office_test_get_status', { projectId: office.project.id });
    expect(JSON.stringify(status)).not.toContain('ACTUAL-ASSISTANT-TEST-REPLY'); expect(JSON.stringify(status)).not.toContain(replay.leaseToken);
    const detail = (await apiCall<ProjectDetail>(`/api/projects/${office.project.id}`)).data;
    expect(detail.tasks.find((task) => task.id === planned.task.id)!.status).toBe('done');
    expect(JSON.stringify(detail.activity)).not.toContain('ACTUAL-ASSISTANT-TEST-REPLY');
    await action('office_test_finish', { projectId: office.project.id });
    expect(errorCode(await tool<ToolError>('office_test_create_task', { projectId: office.project.id, workerId: builder.id, title: 'After close' }))).toBe('test_office_closed');
    expect(database.sqlite.prepare('SELECT count(*) AS total FROM runs').get()!.total).toBe(0); expect(start).not.toHaveBeenCalled();
  });

  it('returns only the target worker transcript and shared context while manager summaries exclude private reply bodies', async () => {
    const office = await create(), other = await create('Other office');
    const builder = office.workers.find((worker) => worker.name === 'Builder')!, tester = office.workers.find((worker) => worker.name === 'Tester')!;
    const first = await createTask(office, builder), claimed = await claim(office, first.task);
    await action('office_test_submit_reply', { projectId: office.project.id, runId: claimed.run.id, leaseToken: claimed.leaseToken, status: 'completed', content: 'BUILDER-PRIVATE-REPLY' });
    await apiCall(`/api/projects/${office.project.id}/memory`, 'PUT', { content: 'EXPLICIT-SHARED-MEMORY' });
    await apiCall(`/api/projects/${other.project.id}/memory`, 'PUT', { content: 'FOREIGN-PRIVATE-MEMORY' });
    const own = await action<unknown>('office_test_read_worker_context', { projectId: office.project.id, workerId: builder.id });
    expect(JSON.stringify(own)).toContain('BUILDER-PRIVATE-REPLY'); expect(JSON.stringify(own)).toContain('EXPLICIT-SHARED-MEMORY');
    const isolated = await action<unknown>('office_test_read_worker_context', { projectId: office.project.id, workerId: tester.id });
    expect(JSON.stringify(isolated)).toContain('EXPLICIT-SHARED-MEMORY');
    expect(JSON.stringify(isolated)).not.toContain('BUILDER-PRIVATE-REPLY'); expect(JSON.stringify(isolated)).not.toContain('FOREIGN-PRIVATE-MEMORY');
    expect(start).not.toHaveBeenCalled();
  });

  it('records a real failed reply, retains another pending owner decision and rejects fabricated model identities', async () => {
    const office = await create(), worker = office.workers.find((worker) => worker.name === 'Builder')!;
    const gated = await createTask(office, worker, true, 'Separate human approval');
    const proposal = await action<{ approval: Approval }>('office_test_prepare_approval', { projectId: office.project.id, taskId: gated.task.id });
    const permitted = await createTask(office, worker, false, 'Report actual blocker'), claimed = await claim(office, permitted.task);
    const payload = { projectId: office.project.id, runId: claimed.run.id, leaseToken: claimed.leaseToken, status: 'failed', content: 'PRIVATE-FAILURE-EXPLANATION: source files required for the task were not supplied.' };
    expect(errorCode(await tool<ToolError>('office_test_submit_reply', { ...payload, exactModelId: 'fabricated-server-model' }))).toBe('invalid_tool_arguments');
    const submitted = await action<{ run: ExternalTestRunView }>('office_test_submit_reply', payload);
    expect(submitted.run.status).toBe('failed'); expect(submitted.run.output).toBe(payload.content); expect(submitted.run.modelId).toBeNull();
    let status = await action<{ workers: Worker[]; approvals: Approval[] }>('office_test_get_status', { projectId: office.project.id });
    expect(status.workers.find((current) => current.id === worker.id)!.status).toBe('waiting_approval');
    expect(status.approvals.find((approval) => approval.id === proposal.approval.id)!.status).toBe('pending');
    expect(JSON.stringify(status)).not.toContain('PRIVATE-FAILURE-EXPLANATION');
    await apiCall(`/api/projects/${office.project.id}/approvals/${proposal.approval.id}/decision`, 'POST', { decision: 'rejected' });
    expect(errorCode(await tool<ToolError>('office_test_claim_task', { projectId: office.project.id, taskId: gated.task.id, requestId: 'rejected-cannot-run' }))).toBe('owner_approval_required');
    status = await action<{ workers: Worker[]; approvals: Approval[] }>('office_test_get_status', { projectId: office.project.id });
    expect(status.workers.find((current) => current.id === worker.id)!.status).toBe('error');
    expect(errorCode(await tool<ToolError>('office_test_save_result', { projectId: office.project.id, runId: claimed.run.id, title: 'Not completed', kind: 'code' }))).toBe('test_result_not_ready');
    expect(start).not.toHaveBeenCalled();
  });

  it('expires abandoned leases without claiming completion and rejects late replies while preserving owner pause', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
    const office = await create(), worker = office.workers[1]!, planned = await createTask(office, worker), claimed = await claim(office, planned.task);
    await apiCall(`/api/projects/${office.project.id}/workers/${worker.id}`, 'PATCH', { status: 'paused' });
    vi.setSystemTime(new Date('2030-01-01T00:11:00.000Z'));
    expect(errorCode(await tool<ToolError>('office_test_submit_reply', { projectId: office.project.id, runId: claimed.run.id, leaseToken: claimed.leaseToken, status: 'completed', content: 'Late reply must not claim completion.' }))).toBe('test_run_final');
    const status = await action<{ runs: ExternalTestRunView[]; workers: Worker[]; tasks: Task[] }>('office_test_get_status', { projectId: office.project.id });
    expect(status.runs[0]!.status).toBe('expired'); expect(status.tasks[0]!.status).toBe('failed');
    expect(status.workers.find((current) => current.id === worker.id)!.status).toBe('paused');
    expect(database.sqlite.prepare("SELECT count(*) AS total FROM messages WHERE role='assistant'").get()!.total).toBe(0);
    expect(start).not.toHaveBeenCalled();
  });
});
