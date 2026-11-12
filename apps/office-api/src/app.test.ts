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
    expect(detail.data.workers.find((worker) => worker.isManager)!.department).toBe('Executive');
    expect(detail.data.workers.find((worker) => worker.name === 'Testing')!.department).toBe('Quality Assurance');
    expect(detail.data.project.departmentCount).toBe(5);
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
    // This configured worker is the Manager. Its chat refreshes native/provider
    // state before a new snapshot; the session is still active at that check.
    poll.mockResolvedValueOnce({ status: 'running', providerSessionId: 'remote-session', output: '', error: null });
    expect((await call(`/api/projects/${project.project.id}/workers/${worker.id}/messages`, 'POST', { content: 'Duplicate active work', requestId: crypto.randomUUID() })).status).toBe(409);
    const detail = await call<ProjectDetail>(`/api/projects/${project.project.id}`);
    expect(poll).toHaveBeenCalledTimes(2); expect(detail.data.runs[0]!.status).toBe('completed'); expect(start).toHaveBeenCalledTimes(1);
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

  it('refreshes both owned offices from the global index without touching another owner', async () => {
    start.mockImplementation(async (input: { requestId: string }) => ({ status: 'running', providerSessionId: input.requestId, output: '', error: null }));
    const a = await office('LOG MONITOR'), b = await office('DEPLOYMENT'), foreign = await office('FOREIGN OFFICE', 'owner-two');
    const aw = await configuredWorker(a), bw = await configuredWorker(b), fw = await configuredWorker(foreign, 'owner-two');
    const aRun = (await call<{ run: Run }>(`/api/projects/${a.project.id}/workers/${aw.worker.id}/messages`, 'POST', { content: 'First office work', requestId: crypto.randomUUID() })).data.run;
    const bRun = (await call<{ run: Run }>(`/api/projects/${b.project.id}/workers/${bw.worker.id}/messages`, 'POST', { content: 'Second office work', requestId: crypto.randomUUID() })).data.run;
    const foreignRun = (await call<{ run: Run }>(`/api/projects/${foreign.project.id}/workers/${fw.worker.id}/messages`, 'POST', { content: 'Another owner work', requestId: crypto.randomUUID() }, 'owner-two')).data.run;
    const result = await call<{ projects: Project[] }>('/api/projects');
    expect(result.status).toBe(200);
    expect(result.data.projects.map((project) => project.name).sort()).toEqual(['DEPLOYMENT', 'LOG MONITOR']);
    expect(result.data.projects.every((project) => project.runningCount === 0)).toBe(true);
    expect(poll).toHaveBeenCalledTimes(2);
    const polled = poll.mock.calls.map((args) => (args[0] as { providerSessionId: string }).providerSessionId).sort();
    expect(polled).toEqual([aRun.providerSessionId, bRun.providerSessionId].sort());
    expect(polled).not.toContain(foreignRun.providerSessionId);
    expect(database.sqlite.prepare('SELECT status,last_polled_at FROM runs WHERE id=?').get(foreignRun.id)).toMatchObject({ status: 'running', last_polled_at: null });
    expect(database.sqlite.prepare('SELECT status FROM workers WHERE id=?').get(fw.worker.id)!.status).toBe('working');
    const serialized = JSON.stringify(result.data);
    expect(serialized).not.toContain('providerSessionId'); expect(serialized).not.toContain('test-secret-never-in-response');
  });
  it('bounds global index polling to six sessions and fairly rotates across offices', async () => {
    start.mockImplementation(async (input: { requestId: string }) => ({ status: 'running', providerSessionId: input.requestId, output: '', error: null }));
    poll.mockImplementation(async (input: { providerSessionId: string }) => ({ status: 'running', providerSessionId: input.providerSessionId, output: '', error: null }));
    const a = await office('A'), b = await office('B');
    const { connection } = await configuredWorker(a);
    const sessions: string[] = [];
    for (let index = 0; index < 7; index++) {
      const projectId = index % 2 ? b.project.id : a.project.id;
      const worker = (await call<{ worker: Worker }>(`/api/projects/${projectId}/workers`, 'POST', { name: `Global worker ${index}`, role: 'Analyst', connectionId: connection.id, model: 'gpt-test' })).data.worker;
      const result = await call<{ run: Run }>(`/api/projects/${projectId}/workers/${worker.id}/messages`, 'POST', { content: 'Global work', requestId: crypto.randomUUID() });
      expect(result.status).toBe(200); sessions.push(result.data.run.providerSessionId!);
    }
    const first = await call<{ projects: Project[] }>('/api/projects');
    expect(first.status).toBe(200); expect(poll).toHaveBeenCalledTimes(6);
    expect(first.data.projects.reduce((sum, project) => sum + project.runningCount, 0)).toBe(7);
    await call('/api/projects');
    expect(poll).toHaveBeenCalledTimes(12);
    const polled = new Set(poll.mock.calls.map((args) => (args[0] as { providerSessionId: string }).providerSessionId));
    expect([...polled].sort()).toEqual(sessions.sort());
  });

  it('briefs the manager on scoped approvals, failures and blockers without private worker chats', async () => {
    const own = await office('OWN OFFICE'), foreign = await office('OTHER PROJECT');
    const ownManager = await configuredWorker(own), foreignManager = await configuredWorker(foreign);
    const worker = (await call<{ worker: Worker }>(`/api/projects/${own.project.id}/workers`, 'POST', { name: 'OWN FAILURE WORKER', role: 'Analyst', jobTitle: 'OWN PROFILE JOB', department: 'OWN PROFILE DEPARTMENT', workspace: 'A-07', reportingManagerId: ownManager.worker.id, connectionId: ownManager.connection.id, model: 'gpt-test' })).data.worker;
    start.mockResolvedValueOnce({ ...completed, output: 'OWN_PRIVATE_WORKER_REPLY_NEVER' });
    await call(`/api/projects/${own.project.id}/workers/${worker.id}/messages`, 'POST', { content: 'OWN_PRIVATE_WORKER_CHAT_NEVER', requestId: crypto.randomUUID() });
    const pendingTask = (await call<{ task: Task }>(`/api/projects/${own.project.id}/tasks`, 'POST', { title: 'OWN APPROVAL TASK', description: 'OWN_PENDING_APPROVAL_DETAIL', workerId: worker.id, requiresApproval: true })).data.task;
    const pending = await call<{ approval: Approval }>(`/api/projects/${own.project.id}/tasks/${pendingTask.id}/run`, 'POST', { requestId: crypto.randomUUID() });
    expect(pending.data.approval.status).toBe('pending');
    const failedTask = (await call<{ task: Task }>(`/api/projects/${own.project.id}/tasks`, 'POST', { title: 'OWN FAILED TASK', description: 'OWN_FAILED_TASK_SUMMARY', workerId: worker.id, requiresApproval: false })).data.task;
    start.mockRejectedValueOnce(new ProviderError('provider_denied', 'OWN_FAILED_RUN_DETAIL', 503));
    const failed = await call<{ run: Run }>(`/api/projects/${own.project.id}/tasks/${failedTask.id}/run`, 'POST', { requestId: crypto.randomUUID() });
    expect(failed.data.run.status).toBe('failed');
    database.sqlite.prepare('UPDATE runs SET error=? WHERE id=?').run('OWN_FAILED_RUN_DETAIL Bearer secret-token-never-share', failed.data.run.id);
    const blocked = (await call<{ worker: Worker }>(`/api/projects/${own.project.id}/workers`, 'POST', { name: 'OWN BLOCKED WORKER', role: 'Waiting for setup' })).data.worker;
    await call(`/api/projects/${own.project.id}/workers/${blocked.id}`, 'PATCH', { status: 'paused' });
    const foreignPending = (await call<{ task: Task }>(`/api/projects/${foreign.project.id}/tasks`, 'POST', { title: 'FOREIGN_APPROVAL_NEVER', description: 'FOREIGN_PENDING_DETAIL_NEVER', workerId: foreignManager.worker.id, requiresApproval: true })).data.task;
    await call(`/api/projects/${foreign.project.id}/tasks/${foreignPending.id}/run`, 'POST', { requestId: crypto.randomUUID() });
    const foreignFailed = (await call<{ task: Task }>(`/api/projects/${foreign.project.id}/tasks`, 'POST', { title: 'FOREIGN_FAILED_TASK_NEVER', workerId: foreignManager.worker.id, requiresApproval: false })).data.task;
    start.mockRejectedValueOnce(new ProviderError('provider_denied', 'FOREIGN_FAILED_RUN_NEVER', 503));
    await call(`/api/projects/${foreign.project.id}/tasks/${foreignFailed.id}/run`, 'POST', { requestId: crypto.randomUUID() });
    const startsBeforePolling = start.mock.calls.length;
    await call(`/api/projects/${own.project.id}`);
    expect(start).toHaveBeenCalledTimes(startsBeforePolling);
    const response = await call<{ run: Run }>(`/api/projects/${own.project.id}/manager/briefing`, 'POST', { requestId: crypto.randomUUID() });
    expect(response.status).toBe(200); expect(response.data.run.workerId).toBe(ownManager.worker.id);
    expect(start).toHaveBeenCalledTimes(startsBeforePolling + 1);
    const sent = start.mock.calls.at(-1)![0] as { instructions: string; messages: { role: string; content: string }[] };
    const modelContext = JSON.stringify({ instructions: sent.instructions, messages: sent.messages });
    for (const marker of ['OWN APPROVAL TASK', 'OWN_PENDING_APPROVAL_DETAIL', 'OWN FAILED TASK', 'OWN_FAILED_TASK_SUMMARY', 'OWN_FAILED_RUN_DETAIL', 'OWN FAILURE WORKER', 'OWN PROFILE JOB', 'OWN PROFILE DEPARTMENT', 'A-07', 'reportingManagerId', 'OWN BLOCKED WORKER', 'new_work_paused', 'provider_or_model_not_configured']) expect(modelContext).toContain(marker);
    for (const marker of ['FOREIGN_APPROVAL_NEVER', 'FOREIGN_PENDING_DETAIL_NEVER', 'FOREIGN_FAILED_TASK_NEVER', 'FOREIGN_FAILED_RUN_NEVER', 'OWN_PRIVATE_WORKER_CHAT_NEVER', 'OWN_PRIVATE_WORKER_REPLY_NEVER', 'secret-token-never-share']) expect(modelContext).not.toContain(marker);
    expect(modelContext).toContain('[REDACTED]');
  });

  it('keeps private conversation text out of shared activity and live worker summaries', async () => {
    const project = await office(); const { worker } = await configuredWorker(project);
    start.mockResolvedValueOnce({ status: 'running', providerSessionId: 'private-conversation-session', output: '', error: null });
    const started = await call<{ run: Run }>(`/api/projects/${project.project.id}/workers/${worker.id}/messages`, 'POST', { content: 'PRIVATE_PROMPT_MARKER do not copy to the office feed', requestId: crypto.randomUUID() });
    expect(started.status).toBe(200);
    const liveWorker = database.sqlite.prepare('SELECT current_task FROM workers WHERE id=?').get(worker.id)!;
    expect(String(liveWorker.current_task)).toBe('Responding in worker conversation');
    expect(String(liveWorker.current_task)).not.toContain('PRIVATE_PROMPT_MARKER');
    database.sqlite.prepare('UPDATE workers SET current_task=? WHERE id=?').run('PRIVATE_PROMPT_MARKER legacy live chat summary', worker.id);
    database.sqlite.prepare('UPDATE activity SET detail=? WHERE id=?').run('PRIVATE_PROMPT_MARKER legacy requested detail', `${started.data.run.id}:requested`);
    poll.mockResolvedValueOnce({ status: 'running', providerSessionId: 'private-conversation-session', output: '', error: null });
    const activeView = await call<ProjectDetail>(`/api/projects/${project.project.id}`);
    expect(activeView.data.workers[0]!.currentTask).toBe('Responding in worker conversation');
    expect(JSON.stringify(activeView.data.activity)).not.toContain('PRIVATE_PROMPT_MARKER');
    poll.mockResolvedValueOnce({ ...completed, providerSessionId: 'private-conversation-session', output: 'PRIVATE_OUTPUT_MARKER belongs in the worker conversation' });
    await call<ProjectDetail>(`/api/projects/${project.project.id}`);
    database.sqlite.prepare('UPDATE activity SET detail=? WHERE id=?').run('PRIVATE_OUTPUT_MARKER legacy completed detail', `${started.data.run.id}:finished`);
    const detail = await call<ProjectDetail>(`/api/projects/${project.project.id}`);
    const activity = JSON.stringify(detail.data.activity);
    expect(activity).not.toContain('PRIVATE_PROMPT_MARKER'); expect(activity).not.toContain('PRIVATE_OUTPUT_MARKER');
    expect(activity).toContain('New conversation request'); expect(activity).toContain('Response saved; product behavior has not been independently verified.');
    const messages = await call<{ messages: Message[] }>(`/api/projects/${project.project.id}/workers/${worker.id}/messages`);
    expect(JSON.stringify(messages.data.messages)).toContain('PRIVATE_PROMPT_MARKER'); expect(JSON.stringify(messages.data.messages)).toContain('PRIVATE_OUTPUT_MARKER');
  });

  it('does not resend legacy generated manager briefings while preserving visible history', async () => {
    const project = await office(); const { worker: manager } = await configuredWorker(project);
    const legacyRunId = crypto.randomUUID(), now = new Date().toISOString();
    database.sqlite.prepare("INSERT INTO runs (id,project_id,worker_id,request_id,provider,runtime,model,status,output,created_at,finished_at) VALUES (?,?,?,?,'openai','chat','gpt-test','completed',?,?,?)").run(legacyRunId, project.project.id, manager.id, 'briefing:legacy-generated-report', 'LEGACY_PRIVATE_ASSISTANT_MARKER', now, now);
    database.sqlite.prepare("INSERT INTO messages (id,project_id,worker_id,role,content,run_id,created_at) VALUES (?,?,?,'user',?,?,?)").run(crypto.randomUUID(), project.project.id, manager.id, 'Legacy roster currentTask contained LEGACY_PRIVATE_PROMPT_MARKER', legacyRunId, now);
    database.sqlite.prepare("INSERT INTO messages (id,project_id,worker_id,role,content,run_id,created_at) VALUES (?,?,?,'assistant',?,?,?)").run(crypto.randomUUID(), project.project.id, manager.id, 'LEGACY_PRIVATE_ASSISTANT_MARKER', legacyRunId, now);
    start.mockResolvedValueOnce({ ...completed, output: 'REGULAR_MANAGER_REPLY_KEEP' });
    const ordinary = await call<{ run: Run }>(`/api/projects/${project.project.id}/workers/${manager.id}/messages`, 'POST', { content: 'REGULAR_MANAGER_CHAT_KEEP', requestId: crypto.randomUUID() });
    expect(ordinary.status).toBe(200);
    const firstContext = JSON.stringify(start.mock.calls.at(-1)![0] as unknown);
    expect(firstContext).not.toContain('LEGACY_PRIVATE_PROMPT_MARKER'); expect(firstContext).not.toContain('LEGACY_PRIVATE_ASSISTANT_MARKER');
    const briefing = await call<{ run: Run }>(`/api/projects/${project.project.id}/manager/briefing`, 'POST', { requestId: crypto.randomUUID() });
    expect(briefing.status).toBe(200);
    const sent = start.mock.calls.at(-1)![0] as { instructions: string; messages: { role: string; content: string }[] };
    const modelContext = JSON.stringify({ instructions: sent.instructions, messages: sent.messages });
    expect(modelContext).not.toContain('LEGACY_PRIVATE_PROMPT_MARKER'); expect(modelContext).not.toContain('LEGACY_PRIVATE_ASSISTANT_MARKER');
    expect(modelContext).toContain('REGULAR_MANAGER_CHAT_KEEP'); expect(modelContext).toContain('REGULAR_MANAGER_REPLY_KEEP');
    expect(modelContext).toContain('Prepare an evidence-based office briefing');
    const visible = await call<{ messages: Message[] }>(`/api/projects/${project.project.id}/workers/${manager.id}/messages`);
    const visibleText = JSON.stringify(visible.data.messages);
    expect(visibleText).toContain('LEGACY_PRIVATE_PROMPT_MARKER'); expect(visibleText).toContain('LEGACY_PRIVATE_ASSISTANT_MARKER');
    expect(visibleText).toContain('REGULAR_MANAGER_CHAT_KEEP'); expect(visible.data.messages).toHaveLength(6);
  });

  it('includes concrete scoped provider-attention causes without active run output or foreign details', async () => {
    const own = await office('Own managed office'), foreign = await office('Foreign managed office');
    const ownManager = await configuredWorker(own), foreignManager = await configuredWorker(foreign);
    const worker = (await call<{ worker: Worker }>(`/api/projects/${own.project.id}/workers`, 'POST', { name: 'OWN ATTENTION WORKER', role: 'Engineer', connectionId: ownManager.connection.id, model: 'gpt-test' })).data.worker;
    const ownTask = (await call<{ task: Task }>(`/api/projects/${own.project.id}/tasks`, 'POST', { title: 'OWN MANAGED TASK', workerId: worker.id, requiresApproval: false })).data.task;
    start.mockResolvedValueOnce({ status: 'running', providerSessionId: 'own-paused-session', output: 'PRIVATE_MANAGED_OUTPUT_NEVER', error: 'OWN_PROVIDER_ACTION_REQUIRED Bearer private-token-never-share', needsAction: true });
    const ownRun = await call<{ run: Run }>(`/api/projects/${own.project.id}/tasks/${ownTask.id}/run`, 'POST', { requestId: crypto.randomUUID() });
    expect(ownRun.data.run.status).toBe('running');
    const foreignTask = (await call<{ task: Task }>(`/api/projects/${foreign.project.id}/tasks`, 'POST', { title: 'FOREIGN_MANAGED_TASK_NEVER', workerId: foreignManager.worker.id, requiresApproval: false })).data.task;
    start.mockResolvedValueOnce({ status: 'running', providerSessionId: 'foreign-paused-session', output: 'FOREIGN_MANAGED_OUTPUT_NEVER', error: 'FOREIGN_PROVIDER_ACTION_NEVER', needsAction: true });
    await call(`/api/projects/${foreign.project.id}/tasks/${foreignTask.id}/run`, 'POST', { requestId: crypto.randomUUID() });
    poll.mockResolvedValueOnce({ status: 'running', providerSessionId: 'own-paused-session', output: 'PRIVATE_MANAGED_OUTPUT_NEVER', error: 'OWN_PROVIDER_ACTION_REQUIRED Bearer private-token-never-share', needsAction: true });
    const response = await call<{ run: Run }>(`/api/projects/${own.project.id}/manager/briefing`, 'POST', { requestId: crypto.randomUUID() });
    expect(response.status).toBe(200);
    expect(poll).toHaveBeenCalledOnce(); expect(poll.mock.calls[0]![0]).toMatchObject({ providerSessionId: 'own-paused-session' });
    const sent = start.mock.calls.at(-1)![0] as { instructions: string; messages: { role: string; content: string }[] };
    const modelContext = JSON.stringify({ instructions: sent.instructions, messages: sent.messages });
    for (const marker of ['activeRunAttentionExcerptFirst8', 'OWN ATTENTION WORKER', 'OWN MANAGED TASK', 'OWN_PROVIDER_ACTION_REQUIRED', ownRun.data.run.id]) expect(modelContext).toContain(marker);
    for (const marker of ['PRIVATE_MANAGED_OUTPUT_NEVER', 'FOREIGN_MANAGED_TASK_NEVER', 'FOREIGN_MANAGED_OUTPUT_NEVER', 'FOREIGN_PROVIDER_ACTION_NEVER', 'private-token-never-share']) expect(modelContext).not.toContain(marker);
    expect(modelContext).toContain('[REDACTED]');
    expect(modelContext).toContain('Distinguish an active run needing attention from a failed or cancelled run');
  });

  it('persists organization categories and durable worker profile fields with real department counts', async () => {
    const created = await call<{ project: Project }>('/api/projects', 'POST', { name: 'Profile office', categories: [' Engineering ', 'Finance', 'Engineering', ''] });
    expect(created.status).toBe(201); expect(created.data.project.categories).toEqual(['Engineering', 'Finance']); expect(created.data.project.departmentCount).toBe(1);
    const initial = (await call<ProjectDetail>(`/api/projects/${created.data.project.id}`)).data;
    const manager = initial.workers[0]!;
    expect(manager).toMatchObject({ isManager: true, jobTitle: '', department: 'Executive', reportingManagerId: null, workspace: 'CEO' });
    const first = await call<{ worker: Worker }>(`/api/projects/${initial.project.id}/workers`, 'POST', { name: 'Engineer', role: 'Developer', jobTitle: ' Senior Engineer ', department: ' Engineering ', status: 'paused' });
    expect(first.status).toBe(201);
    expect(first.data.worker).toMatchObject({ jobTitle: 'Senior Engineer', department: 'Engineering', reportingManagerId: manager.id, workspace: 'A-01', status: 'paused' });
    const second = await call<{ worker: Worker }>(`/api/projects/${initial.project.id}/workers`, 'POST', { name: 'Reviewer', role: 'Reviewer', department: 'Engineering' });
    expect(second.data.worker.workspace).toBe('A-02');
    expect((await call<ProjectDetail>(`/api/projects/${initial.project.id}`)).data.project).toMatchObject({ workerCount: 3, departmentCount: 2 });
    await call(`/api/projects/${initial.project.id}/workers/${second.data.worker.id}`, 'PATCH', { department: 'Quality', jobTitle: 'QA Lead' });
    expect((await call<ProjectDetail>(`/api/projects/${initial.project.id}`)).data.project.departmentCount).toBe(3);
    const updated = await call<{ project: Project }>(`/api/projects/${initial.project.id}`, 'PATCH', { categories: [' Operations ', 'Operations'] });
    expect(updated.status).toBe(200); expect(updated.data.project.categories).toEqual(['Operations']);
    expect(database.sqlite.prepare('SELECT categories_json FROM projects WHERE id=?').get(initial.project.id)!.categories_json).toBe('["Operations"]');
    const detached = await call<{ worker: Worker }>(`/api/projects/${initial.project.id}/workers`, 'POST', { name: 'Independent', role: 'Researcher', reportingManagerId: null, workspace: '' });
    expect(detached.data.worker).toMatchObject({ reportingManagerId: null, workspace: '', department: '' });
  });
  it('rejects reporting links outside the office, self-reporting and longer hierarchy cycles', async () => {
    const own = await office('Hierarchy'), foreign = await office('Foreign hierarchy');
    const manager = own.workers[0]!;
    const lead = (await call<{ worker: Worker }>(`/api/projects/${own.project.id}/workers`, 'POST', { name: 'Lead', role: 'Lead' })).data.worker;
    const member = (await call<{ worker: Worker }>(`/api/projects/${own.project.id}/workers`, 'POST', { name: 'Member', role: 'Engineer', reportingManagerId: lead.id })).data.worker;
    expect(lead.reportingManagerId).toBe(manager.id);
    expect(member.reportingManagerId).toBe(lead.id);
    expect((await call(`/api/projects/${own.project.id}/workers/${member.id}`, 'PATCH', { reportingManagerId: foreign.workers[0]!.id })).status).toBe(404);
    expect((await call(`/api/projects/${own.project.id}/workers`, 'POST', { name: 'Cross-project', role: 'Engineer', reportingManagerId: foreign.workers[0]!.id })).status).toBe(404);
    expect((await call(`/api/projects/${own.project.id}/workers/${member.id}`, 'PATCH', { reportingManagerId: member.id })).status).toBe(409);
    expect((await call(`/api/projects/${own.project.id}/workers/${manager.id}`, 'PATCH', { reportingManagerId: member.id })).status).toBe(409);
    expect((await call(`/api/projects/${own.project.id}/workers/${lead.id}`, 'PATCH', { reportingManagerId: member.id })).status).toBe(409);
    expect(() => database.sqlite.prepare('UPDATE workers SET reporting_manager_id=? WHERE id=?').run(member.id, manager.id)).toThrow('OFFICE_PROFILE_REPORTING_CYCLE');
    const detail = (await call<ProjectDetail>(`/api/projects/${own.project.id}`)).data;
    expect(detail.workers.find((worker) => worker.id === manager.id)!.reportingManagerId).toBeNull();
    expect(detail.workers.find((worker) => worker.id === member.id)!.reportingManagerId).toBe(lead.id);
  });
  it('rejects occupied desks without silently swapping agents and resolves assignment races atomically', async () => {
    const own = await office('Desks'), foreign = await office('Other desks');
    const a = (await call<{ worker: Worker }>(`/api/projects/${own.project.id}/workers`, 'POST', { name: 'A', role: 'Engineer', workspace: 'A-07' })).data.worker;
    const b = (await call<{ worker: Worker }>(`/api/projects/${own.project.id}/workers`, 'POST', { name: 'B', role: 'Engineer', workspace: 'A-08' })).data.worker;
    const conflict = await call<{ error: { code: string; message: string } }>(`/api/projects/${own.project.id}/workers/${b.id}`, 'PATCH', { workspace: 'A-07' });
    expect(conflict.status).toBe(409); expect(conflict.data.error.code).toBe('workspace_occupied'); expect(conflict.data.error.message).toContain('occupied');
    expect((await call(`/api/projects/${own.project.id}/workers`, 'POST', { name: 'Duplicate', role: 'Engineer', workspace: 'A-07' })).status).toBe(409);
    expect((await call(`/api/projects/${own.project.id}/workers`, 'POST', { name: 'Aliased duplicate', role: 'Engineer', workspace: 'a-007' })).status).toBe(409);
    expect((await call(`/api/projects/${own.project.id}/workers/${b.id}`, 'PATCH', { workspace: 'ceo' })).status).toBe(409);
    expect((await call<{ worker: Worker }>(`/api/projects/${own.project.id}/workers/${a.id}`, 'PATCH', { workspace: ' a-0007 ' })).data.worker.workspace).toBe('A-07');
    expect((await call(`/api/projects/${foreign.project.id}/workers`, 'POST', { name: 'Other project', role: 'Engineer', workspace: 'A-07' })).status).toBe(201);
    const unchanged = (await call<ProjectDetail>(`/api/projects/${own.project.id}`)).data.workers;
    expect(unchanged.find((worker) => worker.id === a.id)!.workspace).toBe('A-07'); expect(unchanged.find((worker) => worker.id === b.id)!.workspace).toBe('A-08');
    const race = await Promise.all([call(`/api/projects/${own.project.id}/workers/${a.id}`, 'PATCH', { workspace: 'A-09' }), call(`/api/projects/${own.project.id}/workers/${b.id}`, 'PATCH', { workspace: 'A-09' })]);
    expect(race.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(database.sqlite.prepare('SELECT count(*) AS count FROM workers WHERE project_id=? AND workspace=?').get(own.project.id, 'A-09')!.count).toBe(1);
  });
  it('keeps the office manager and validates profile and category limits', async () => {
    const project = await office('Protected manager');
    expect((await call(`/api/projects/${project.project.id}/workers/${project.workers[0]!.id}`, 'PATCH', { isManager: false })).status).toBe(409);
    expect((await call(`/api/projects/${project.project.id}/workers`, 'POST', { name: 'Second manager', role: 'Manager', isManager: true })).status).toBe(409);
    for (const field of ['jobTitle', 'department', 'workspace']) expect((await call(`/api/projects/${project.project.id}/workers`, 'POST', { name: 'Oversize', role: 'Engineer', [field]: 'x'.repeat(101) })).status).toBe(400);
    expect((await call(`/api/projects/${project.project.id}`, 'PATCH', { categories: Array.from({ length: 9 }, (_, index) => `Category ${index}`) })).status).toBe(400);
    expect((await call(`/api/projects/${project.project.id}`, 'PATCH', { categories: ['x'.repeat(51)] })).status).toBe(400);
    expect((await call(`/api/projects/${project.project.id}`, 'PATCH', { categories: [123] })).status).toBe(400);
    const detail = (await call<ProjectDetail>(`/api/projects/${project.project.id}`)).data;
    expect(detail.workers.filter((worker) => worker.isManager)).toHaveLength(1); expect(detail.project.categories).toEqual([]);
    database.sqlite.prepare('UPDATE projects SET categories_json=? WHERE id=?').run('[123," Operations ",null,"Operations"]', project.project.id);
    expect((await call<ProjectDetail>(`/api/projects/${project.project.id}`)).data.project.categories).toEqual(['Operations']);
  });

  it('preserves pending execution approval when saving appearance or organization metadata only', async () => {
    const project = await office(); const { worker } = await configuredWorker(project);
    const task = (await call<{ task: Task }>(`/api/projects/${project.project.id}/tasks`, 'POST', { title: 'Stable execution request', workerId: worker.id })).data.task;
    const approval = (await call<{ approval: Approval }>(`/api/projects/${project.project.id}/tasks/${task.id}/run`, 'POST', { requestId: crypto.randomUUID() })).data.approval;
    const save = await call<{ worker: Worker }>(`/api/projects/${project.project.id}/workers/${worker.id}`, 'PATCH', { name: worker.name, role: worker.role, instructions: worker.instructions, connectionId: worker.connectionId, runtime: worker.runtime, model: worker.model, avatar: 19, color: '#123456', jobTitle: 'Coordinator', department: 'Operations', workspace: 'CEO' });
    expect(save.status).toBe(200);
    expect((await call<ProjectDetail>(`/api/projects/${project.project.id}`)).data.approvals.find((item) => item.id === approval.id)!.status).toBe('pending');
    expect((await call(`/api/projects/${project.project.id}/approvals/${approval.id}/decision`, 'POST', { decision: 'approved' })).status).toBe(200);
    const result = await call<{ run: Run }>(`/api/projects/${project.project.id}/tasks/${task.id}/run`, 'POST', { requestId: crypto.randomUUID() });
    expect(result.status).toBe(200); expect(result.data.run.status).toBe('completed');
    const next = (await call<{ approval: Approval }>(`/api/projects/${project.project.id}/tasks/${task.id}/run`, 'POST', { requestId: crypto.randomUUID() })).data.approval;
    await call(`/api/projects/${project.project.id}/workers/${worker.id}`, 'PATCH', { instructions: 'A different execution constraint' });
    expect((await call<ProjectDetail>(`/api/projects/${project.project.id}`)).data.approvals.find((item) => item.id === next.id)!.status).toBe('rejected');
  });

});
