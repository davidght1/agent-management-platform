import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Approval, Connection, Message, Project, ProjectDetail, Run, Task, Worker } from '@amp/office-contracts';
import { createApp } from './app.js';
import type { OfficeEnv } from './types.js';
import { createTestDatabase } from '../tests/d1-adapter.js';
import { ProviderError } from './providers/index.js';

const key = btoa(String.fromCharCode(...new Uint8Array(32).fill(17)));
const completed = { status: 'completed' as const, providerSessionId: null, output: 'A grounded test result.', error: null };
describe('durable office API', () => {
  let database: ReturnType<typeof createTestDatabase>;
  let env: OfficeEnv;
  let start: ReturnType<typeof vi.fn>;
  let poll: ReturnType<typeof vi.fn>;
  let app: ReturnType<typeof createApp>;
  beforeEach(() => {
    database = createTestDatabase(); env = { DB: database.db, OFFICE_ENCRYPTION_KEY: key };
    start = vi.fn(async () => completed); poll = vi.fn(async () => completed);
    app = createApp({ start, poll, verify: vi.fn(async () => ({ models: ['gpt-test'] })) });
  });
  afterEach(() => database.close());
  async function call<T>(path: string, method = 'GET', input?: unknown, owner = 'owner-one', extra: Record<string, string> = {}) {
    const response = await app.request(path, { method, headers: { 'oai-authenticated-user-id': owner, 'oai-authenticated-user-email': `${owner}@example.test`, ...(input === undefined ? {} : { 'content-type': 'application/json' }), ...extra }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) }, env);
    return { status: response.status, data: await response.json() as T };
  }
  async function office(name = 'LOG MONITOR', owner = 'owner-one') {
    const result = await call<{ project: Project }>('/api/projects', 'POST', { name, template: 'blank' }, owner);
    expect(result.status).toBe(201);
    const detail = await call<ProjectDetail>(`/api/projects/${result.data.project.id}`, 'GET', undefined, owner);
    expect(detail.status).toBe(200);
    return detail.data;
  }
  async function configuredWorker(project: ProjectDetail, owner = 'owner-one') {
    const connection = await call<{ connection: Connection }>('/api/connections', 'POST', { name: 'My OpenAI', provider: 'openai', apiKey: 'test-secret-never-in-response' }, owner);
    expect(connection.status).toBe(201);
    const result = await call<{ worker: Worker }>(`/api/projects/${project.project.id}/workers/${project.workers[0]!.id}`, 'PATCH', { connectionId: connection.data.connection.id, model: 'gpt-test', runtime: 'chat' }, owner);
    expect(result.status).toBe(200);
    return { worker: result.data.worker, connection: connection.data.connection };
  }
  it('requires authenticated identity and rejects cross-origin writes', async () => {
    const anonymous = await app.request('/api/projects', {}, env);
    expect(anonymous.status).toBe(401);
    const rejected = await call('/api/projects', 'POST', { name: 'Attack' }, 'owner-one', { origin: 'https://another-origin.test' });
    expect(rejected.status).toBe(403);
    expect((await call<{ projects: Project[] }>('/api/projects')).data.projects).toEqual([]);
  });
  it('creates a separate persistent office and real idle template workers', async () => {
    const result = await call<{ project: Project }>('/api/projects', 'POST', { name: 'LOG MONITOR', template: 'log-monitor', goal: 'Inspect only our fleet logs' });
    expect(result.status).toBe(201);
    const detail = await call<ProjectDetail>(`/api/projects/${result.data.project.id}`);
    expect(detail.data.workers).toHaveLength(6);
    expect(detail.data.workers.filter((worker) => worker.isManager)).toHaveLength(1);
    expect(detail.data.workers.every((worker) => worker.status === 'idle')).toBe(true);
    expect(detail.data.runs).toEqual([]);
    expect(detail.data.project.goal).toBe('Inspect only our fleet logs');
    expect((await call<ProjectDetail>(`/api/projects/${result.data.project.id}`)).data.project.id).toBe(result.data.project.id);
  });
  it('isolates owners and rejects cross-project child identifiers', async () => {
    const a = await office('LOG MONITOR'), b = await office('INVENTORY'), other = await office('Other owner', 'owner-two');
    expect((await call(`/api/projects/${other.project.id}`)).status).toBe(404);
    expect((await call(`/api/projects/${a.project.id}/workers/${b.workers[0]!.id}/messages`)).status).toBe(404);
    expect((await call(`/api/projects/${a.project.id}/tasks`, 'POST', { title: 'Wrong scope', workerId: b.workers[0]!.id })).status).toBe(404);
    expect((await call<{ projects: Project[] }>('/api/projects')).data.projects.map((project) => project.name).sort()).toEqual(['INVENTORY', 'LOG MONITOR']);
    expect((await call(`/api/projects/${other.project.id}/memory`, 'PUT', { content: 'leak' })).status).toBe(404);
  });
  it('encrypts provider keys, returns only metadata and enforces credential ownership', async () => {
    const a = await office(), b = await office('Other', 'owner-two');
    const { connection } = await configuredWorker(a);
    const raw = database.sqlite.prepare('SELECT encrypted_key FROM provider_connections WHERE id=?').get(connection.id)!;
    expect(String(raw.encrypted_key)).not.toContain('test-secret-never-in-response');
    const listing = await call('/api/connections');
    expect(JSON.stringify(listing.data)).not.toContain('test-secret-never-in-response');
    expect(JSON.stringify(listing.data)).not.toContain('encrypted');
    expect((await call(`/api/projects/${b.project.id}/workers/${b.workers[0]!.id}`, 'PATCH', { connectionId: connection.id }, 'owner-two')).status).toBe(404);
    expect((await call(`/api/connections/${connection.id}`, 'DELETE', undefined, 'owner-two')).status).toBe(404);
  });
  it('builds context only from the selected office and selected worker conversation', async () => {
    const a = await office('LOG MONITOR'), b = await office('INVENTORY');
    const { worker } = await configuredWorker(a);
    await call(`/api/projects/${a.project.id}/memory`, 'PUT', { content: 'ALLOWED-MEMORY' });
    await call(`/api/projects/${b.project.id}/memory`, 'PUT', { content: 'FOREIGN-MEMORY-NEVER' });
    await call(`/api/projects/${a.project.id}/files`, 'POST', { name: 'context.txt', content: 'ALLOWED-FILE' });
    await call(`/api/projects/${b.project.id}/files`, 'POST', { name: 'private.txt', content: 'FOREIGN-FILE-NEVER' });
    const result = await call<{ run: Run; messages: Message[] }>(`/api/projects/${a.project.id}/workers/${worker.id}/messages`, 'POST', { content: 'Do scoped work', requestId: crypto.randomUUID() });
    expect(result.status).toBe(200);
    expect(result.data.run.status).toBe('completed');
    expect(result.data.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
    const input = JSON.stringify(start.mock.calls[0]);
    expect(input).toContain('ALLOWED-MEMORY'); expect(input).toContain('ALLOWED-FILE');
    expect(input).not.toContain('FOREIGN-MEMORY-NEVER'); expect(input).not.toContain('FOREIGN-FILE-NEVER');
    expect((await call<{ messages: Message[] }>(`/api/projects/${b.project.id}/workers/${b.workers[0]!.id}/messages`)).data.messages).toEqual([]);
  });
  it('deduplicates repeated requests and rejects key reuse for different prompts', async () => {
    const project = await office(); const { worker } = await configuredWorker(project);
    const requestId = crypto.randomUUID(), path = `/api/projects/${project.project.id}/workers/${worker.id}/messages`;
    const first = await call<{ run: Run }>(path, 'POST', { content: 'Once', requestId });
    const second = await call<{ run: Run }>(path, 'POST', { content: 'Once', requestId });
    expect(first.status).toBe(200); expect(second.status).toBe(200);
    expect(second.data.run.id).toBe(first.data.run.id); expect(start).toHaveBeenCalledTimes(1);
    expect((await call(path, 'POST', { content: 'Different', requestId })).status).toBe(409);
  });
  it('requires a connection and does not fabricate work when none is configured', async () => {
    const project = await office();
    const result = await call(`/api/projects/${project.project.id}/workers/${project.workers[0]!.id}/messages`, 'POST', { content: 'Try', requestId: crypto.randomUUID() });
    expect(result.status).toBe(409); expect(start).not.toHaveBeenCalled();
    const detail = await call<ProjectDetail>(`/api/projects/${project.project.id}`);
    expect(detail.data.workers[0]!.status).toBe('idle'); expect(detail.data.runs).toEqual([]);
  });
  it('requires immutable single-use task approval before starting provider work', async () => {
    const project = await office(); const { worker } = await configuredWorker(project);
    const task = (await call<{ task: Task }>(`/api/projects/${project.project.id}/tasks`, 'POST', { title: 'Review logs', description: 'Read the shared logs', workerId: worker.id, requiresApproval: true })).data.task;
    const path = `/api/projects/${project.project.id}/tasks/${task.id}/run`;
    const pending = await call<{ approval: Approval }>(path, 'POST', { requestId: crypto.randomUUID() });
    expect(pending.status).toBe(200); expect(pending.data.approval.status).toBe('pending'); expect(start).not.toHaveBeenCalled();
    const decision = await call(`/api/projects/${project.project.id}/approvals/${pending.data.approval.id}/decision`, 'POST', { decision: 'approved' });
    expect(decision.status).toBe(200); expect(start).not.toHaveBeenCalled();
    const requestId = crypto.randomUUID();
    const started = await call<{ run: Run }>(path, 'POST', { requestId });
    expect(started.status).toBe(200); expect(started.data.run.status).toBe('completed'); expect(start).toHaveBeenCalledTimes(1);
    expect((await call<{ run: Run }>(path, 'POST', { requestId })).data.run.id).toBe(started.data.run.id);
    const next = await call<{ approval: Approval }>(path, 'POST', { requestId: crypto.randomUUID() });
    expect(next.data.approval.status).toBe('pending'); expect(next.data.approval.id).not.toBe(pending.data.approval.id); expect(start).toHaveBeenCalledTimes(1);
  });
  it('invalidates approved tasks if worker configuration or shared project context changes', async () => {
    const project = await office(); const { worker } = await configuredWorker(project);
    const task = (await call<{ task: Task }>(`/api/projects/${project.project.id}/tasks`, 'POST', { title: 'Approved snapshot', workerId: worker.id })).data.task;
    const runPath = `/api/projects/${project.project.id}/tasks/${task.id}/run`;
    const first = (await call<{ approval: Approval }>(runPath, 'POST', { requestId: crypto.randomUUID() })).data.approval;
    await call(`/api/projects/${project.project.id}/approvals/${first.id}/decision`, 'POST', { decision: 'approved' });
    await call(`/api/projects/${project.project.id}/memory`, 'PUT', { content: 'New context after the decision' });
    const changed = await call<{ approval: Approval }>(runPath, 'POST', { requestId: crypto.randomUUID() });
    expect(changed.status).toBe(200); expect(changed.data.approval.status).toBe('pending'); expect(changed.data.approval.id).not.toBe(first.id); expect(start).not.toHaveBeenCalled();
    await call(`/api/projects/${project.project.id}/workers/${worker.id}`, 'PATCH', { instructions: 'Changed instructions' });
    expect((await call(`/api/projects/${project.project.id}/approvals/${changed.data.approval.id}/decision`, 'POST', { decision: 'approved' })).status).toBe(409);
  });
  it('resumes provider-managed status after a disconnected client and persists one final reply', async () => {
    start.mockResolvedValueOnce({ status: 'running', providerSessionId: 'remote-session', output: '', error: null });
    const project = await office(); const { worker } = await configuredWorker(project);
    const response = await call<{ run: Run }>(`/api/projects/${project.project.id}/workers/${worker.id}/messages`, 'POST', { content: 'Managed work', requestId: crypto.randomUUID() });
    expect(response.data.run.status).toBe('running');
    expect((await call(`/api/projects/${project.project.id}/workers/${worker.id}/messages`, 'POST', { content: 'Duplicate active work', requestId: crypto.randomUUID() })).status).toBe(409);
    const detail = await call<ProjectDetail>(`/api/projects/${project.project.id}`);
    expect(poll).toHaveBeenCalledTimes(1); expect(detail.data.runs[0]!.status).toBe('completed');
    await call(`/api/projects/${project.project.id}`);
    const messages = await call<{ messages: Message[] }>(`/api/projects/${project.project.id}/workers/${worker.id}/messages`);
    expect(messages.data.messages.filter((message) => message.role === 'assistant')).toHaveLength(1);
  });
  it('does not mark a provider run failed merely because polling is temporarily unavailable', async () => {
    start.mockResolvedValueOnce({ status: 'running', providerSessionId: 'remote-session', output: '', error: null });
    poll.mockRejectedValueOnce(new ProviderError('temporary', 'Status unavailable', 503));
    const project = await office(); const { worker } = await configuredWorker(project);
    await call(`/api/projects/${project.project.id}/workers/${worker.id}/messages`, 'POST', { content: 'Managed work', requestId: crypto.randomUUID() });
    const detail = await call<ProjectDetail>(`/api/projects/${project.project.id}`);
    expect(detail.data.runs[0]!.status).toBe('running'); expect(detail.data.runs[0]!.error).toContain('could not be refreshed');
  });
  it('enforces runtime compatibility and allows only legitimate manual worker states', async () => {
    const project = await office(); const { worker } = await configuredWorker(project);
    expect((await call(`/api/projects/${project.project.id}/workers/${worker.id}`, 'PATCH', { runtime: 'claude-managed' })).status).toBe(400);
    expect((await call(`/api/projects/${project.project.id}/workers/${worker.id}`, 'PATCH', { status: 'working' })).status).toBe(400);
    expect((await call(`/api/projects/${project.project.id}/workers/${worker.id}`, 'PATCH', { status: 'paused' })).status).toBe(200);
    expect((await call(`/api/projects/${project.project.id}/workers/${worker.id}/messages`, 'POST', { content: 'Blocked new work', requestId: crypto.randomUUID() })).status).toBe(409);
  });
  it('stores files as text, bounds payloads and denies access across offices', async () => {
    const a = await office(), b = await office('Other');
    const created = await call<{ file: { id: string } }>(`/api/projects/${a.project.id}/files`, 'POST', { name: 'notes.md', mimeType: 'text/markdown', content: '<script>untrusted</script>' });
    expect(created.status).toBe(201);
    expect((await call<{ content: string }>(`/api/projects/${a.project.id}/files/${created.data.file.id}`)).data.content).toBe('<script>untrusted</script>');
    expect((await call(`/api/projects/${b.project.id}/files/${created.data.file.id}`)).status).toBe(404);
    expect((await call(`/api/projects/${a.project.id}/files`, 'POST', { name: '../escape', content: '' })).status).toBe(400);
    expect((await call(`/api/projects/${a.project.id}/files`, 'POST', { name: 'huge.txt', content: 'x'.repeat(262_145) })).status).toBe(400);
  });
  it('uses server-global provider idempotency keys even when two offices reuse a client key', async () => {
    const a = await office('A'), b = await office('B');
    const aw = await configuredWorker(a), bw = await configuredWorker(b);
    const requestId = 'same-client-request';
    const one = await call<{ run: Run }>(`/api/projects/${a.project.id}/workers/${aw.worker.id}/messages`, 'POST', { content: 'First office', requestId });
    const two = await call<{ run: Run }>(`/api/projects/${b.project.id}/workers/${bw.worker.id}/messages`, 'POST', { content: 'Second office', requestId });
    expect(one.status).toBe(200); expect(two.status).toBe(200);
    const firstInput = start.mock.calls[0]![0] as { requestId: string };
    const secondInput = start.mock.calls[1]![0] as { requestId: string };
    expect(firstInput.requestId).toBe(one.data.run.id); expect(secondInput.requestId).toBe(two.data.run.id);
    expect(firstInput.requestId).not.toBe(secondInput.requestId);
  });
  it('preserves validated worker instructions and the complete project goal', async () => {
    const project = await office(); const { worker } = await configuredWorker(project);
    const instructions = 'x'.repeat(14_000) + ' KEEP-TAIL-CONSTRAINT';
    const goal = 'y'.repeat(10_000) + ' KEEP-GOAL-TAIL';
    await call(`/api/projects/${project.project.id}`, 'PATCH', { goal });
    await call(`/api/projects/${project.project.id}/workers/${worker.id}`, 'PATCH', { instructions });
    await call(`/api/projects/${project.project.id}/workers/${worker.id}/messages`, 'POST', { content: 'Follow my complete instructions', requestId: crypto.randomUUID() });
    const sent = (start.mock.calls[0]![0] as { instructions: string }).instructions;
    expect(sent).toContain(instructions); expect(sent).toContain(goal);
  });
  it('deduplicates manager briefings despite a changed live snapshot', async () => {
    start.mockResolvedValueOnce({ status: 'running', providerSessionId: 'manager-session', output: '', error: null });
    const project = await office(); await configuredWorker(project);
    const requestId = crypto.randomUUID(), path = `/api/projects/${project.project.id}/manager/briefing`;
    const one = await call<{ run: Run }>(path, 'POST', { requestId });
    const two = await call<{ run: Run }>(path, 'POST', { requestId });
    expect(one.status).toBe(200); expect(two.status).toBe(200);
    expect(two.data.run.id).toBe(one.data.run.id); expect(start).toHaveBeenCalledTimes(1);
  });
  it('protects active task, worker, office and credentials atomically at the database boundary', async () => {
    start.mockResolvedValueOnce({ status: 'running', providerSessionId: 'active-session', output: '', error: null });
    const project = await office(); const { worker, connection } = await configuredWorker(project);
    const task = (await call<{ task: Task }>(`/api/projects/${project.project.id}/tasks`, 'POST', { title: 'Keep active', workerId: worker.id, requiresApproval: false })).data.task;
    const run = await call<{ run: Run }>(`/api/projects/${project.project.id}/tasks/${task.id}/run`, 'POST', { requestId: crypto.randomUUID() });
    expect(run.status).toBe(200); expect(run.data.run.status).toBe('running');
    expect(() => database.sqlite.prepare("UPDATE tasks SET title='Changed' WHERE id=?").run(task.id)).toThrow('OFFICE_CONFLICT_ACTIVE_TASK');
    expect(() => database.sqlite.prepare("UPDATE tasks SET status='done' WHERE id=?").run(task.id)).toThrow('OFFICE_CONFLICT_ACTIVE_TASK');
    expect(() => database.sqlite.prepare("UPDATE workers SET status='idle' WHERE id=?").run(worker.id)).toThrow('OFFICE_CONFLICT_ACTIVE_WORKER');
    expect(() => database.sqlite.prepare('UPDATE projects SET archived=1 WHERE id=?').run(project.project.id)).toThrow('OFFICE_CONFLICT_ACTIVE_OFFICE');
    await expect(database.db.batch([
      database.db.prepare('UPDATE workers SET connection_id=NULL WHERE id=?').bind(worker.id),
      database.db.prepare('DELETE FROM provider_connections WHERE id=?').bind(connection.id),
    ])).rejects.toThrow('OFFICE_CONFLICT_ACTIVE_CONNECTION');
    expect(database.sqlite.prepare('SELECT connection_id FROM workers WHERE id=?').get(worker.id)!.connection_id).toBe(connection.id);
    expect(database.sqlite.prepare('SELECT connection_id FROM runs WHERE id=?').get(run.data.run.id)!.connection_id).toBe(connection.id);
  });
  it('fairly refreshes fleets larger than one polling batch and targets an explicit run', async () => {
    start.mockImplementation(async (input: { requestId: string }) => ({ status: 'running', providerSessionId: input.requestId, output: '', error: null }));
    poll.mockImplementation(async (input: { providerSessionId: string }) => ({ status: 'running', providerSessionId: input.providerSessionId, output: '', error: null }));
    const project = await office(); const { connection } = await configuredWorker(project);
    const runs: Run[] = [];
    for (let index = 0; index < 7; index++) {
      const worker = (await call<{ worker: Worker }>(`/api/projects/${project.project.id}/workers`, 'POST', { name: `Worker ${index}`, role: 'Analyst', connectionId: connection.id, model: 'gpt-test' })).data.worker;
      const result = await call<{ run: Run }>(`/api/projects/${project.project.id}/workers/${worker.id}/messages`, 'POST', { content: 'Work', requestId: crypto.randomUUID() });
      expect(result.status).toBe(200); runs.push(result.data.run);
    }
    await call(`/api/projects/${project.project.id}`); expect(poll).toHaveBeenCalledTimes(6);
    await call(`/api/projects/${project.project.id}`);
    const sessions = new Set(poll.mock.calls.map((args) => (args[0] as { providerSessionId: string }).providerSessionId));
    expect(sessions.size).toBe(7);
    poll.mockClear();
    const explicit = await call<{ run: Run }>(`/api/projects/${project.project.id}/runs/${runs[6]!.id}`);
    expect(explicit.status).toBe(200); expect(poll).toHaveBeenCalledTimes(1);
    expect((poll.mock.calls[0]![0] as { providerSessionId: string }).providerSessionId).toBe(runs[6]!.providerSessionId);
  });

  it('rejects a run when the visible task timestamp no longer matches', async () => {
    const project = await office(); const { worker } = await configuredWorker(project);
    const task = (await call<{ task: Task }>(`/api/projects/${project.project.id}/tasks`, 'POST', { title: 'Original', workerId: worker.id, requiresApproval: false })).data.task;
    const changed = await call<{ task: Task }>(`/api/projects/${project.project.id}/tasks/${task.id}`, 'PATCH', { description: 'Changed in another view' });
    const result = await call<{ error: { code: string } }>(`/api/projects/${project.project.id}/tasks/${task.id}/run`, 'POST', { requestId: crypto.randomUUID(), expectedUpdatedAt: '2000-01-01T00:00:00.000Z' });
    expect(result.status).toBe(409); expect(result.data.error.code).toBe('task_changed'); expect(start).not.toHaveBeenCalled();
    const current = await call<{ run: Run }>(`/api/projects/${project.project.id}/tasks/${task.id}/run`, 'POST', { requestId: crypto.randomUUID(), expectedUpdatedAt: changed.data.task.updatedAt });
    expect(current.status).toBe(200); expect(start).toHaveBeenCalledTimes(1);
  });
  it('keeps new work paused while an existing provider session finishes', async () => {
    start.mockResolvedValueOnce({ status: 'running', providerSessionId: 'paused-worker-session', output: '', error: null });
    const project = await office(); const { worker } = await configuredWorker(project);
    await call(`/api/projects/${project.project.id}/workers/${worker.id}/messages`, 'POST', { content: 'Finish this already-started work', requestId: crypto.randomUUID() });
    await call(`/api/projects/${project.project.id}/workers/${worker.id}`, 'PATCH', { status: 'paused' });
    const detail = await call<ProjectDetail>(`/api/projects/${project.project.id}`);
    expect(detail.data.workers[0]!.status).toBe('paused'); expect(detail.data.workers[0]!.currentTask).toBeNull();
    expect(detail.data.runs[0]!.status).toBe('completed');
  });

});
