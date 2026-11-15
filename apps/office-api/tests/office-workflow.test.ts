import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiError, Approval, Connection, Message, Project, ProjectDetail, ProjectResult, Run, Task, Worker } from '@amp/office-contracts';
import { OUTPUT_TOKEN_LIMIT_WARNING } from '@amp/office-contracts';
import { createApp } from '../src/app.js';
import { managerSnapshot } from '../src/manager.js';
import { OfficeStore } from '../src/store.js';
import type { OfficeEnv } from '../src/types.js';
import type { ProviderRunResult } from '../src/providers/index.js';
import { createTestDatabase } from './d1-adapter.js';

const key = btoa(String.fromCharCode(...new Uint8Array(32).fill(41)));
const complete = (output = 'Verified task result'): ProviderRunResult => ({ status: 'completed', providerSessionId: null, output, error: null });
const running = (session = 'provider-session', error: string | null = null, needsAction = false): ProviderRunResult => ({ status: 'running', providerSessionId: session, output: '', error, needsAction });

describe('office workflow across approvals, workers, manager and refresh', () => {
  let database: ReturnType<typeof createTestDatabase>;
  let env: OfficeEnv;
  let start: ReturnType<typeof vi.fn>;
  let poll: ReturnType<typeof vi.fn>;
  let app: ReturnType<typeof createApp>;
  beforeEach(() => {
    database = createTestDatabase(); env = { DB: database.db, OFFICE_ENCRYPTION_KEY: key };
    start = vi.fn(async () => complete()); poll = vi.fn(async () => running());
    app = createApp({ start, poll, verify: vi.fn(async () => ({ models: ['qa-model'] })) });
  });
  afterEach(() => database.close());
  async function call<T>(path: string, method = 'GET', input?: unknown, owner = 'qa-owner') {
    const response = await app.request(path, { method, headers: { 'oai-authenticated-user-id': owner, ...(input === undefined ? {} : { 'content-type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) }, env);
    return { status: response.status, data: await response.json() as T };
  }
  async function office(name: string, owner = 'qa-owner', template = 'blank') {
    const response = await call<{ project: Project }>('/api/projects', 'POST', { name, template }, owner);
    expect(response.status).toBe(201);
    return (await call<ProjectDetail>(`/api/projects/${response.data.project.id}`, 'GET', undefined, owner)).data;
  }
  async function connection(owner = 'qa-owner') {
    const response = await call<{ connection: Connection }>('/api/connections', 'POST', { name: 'QA connection', provider: 'openai', apiKey: 'local-test-key-not-a-real-secret' }, owner);
    expect(response.status).toBe(201); return response.data.connection;
  }
  async function configure(project: ProjectDetail, worker: Worker, bound: Connection, owner = 'qa-owner') {
    const result = await call<{ worker: Worker }>(`/api/projects/${project.project.id}/workers/${worker.id}`, 'PATCH', { connectionId: bound.id, model: 'qa-model', runtime: 'chat' }, owner);
    expect(result.status).toBe(200); return result.data.worker;
  }
  async function task(project: ProjectDetail, worker: Worker, title: string, requiresApproval = true) {
    const response = await call<{ task: Task }>(`/api/projects/${project.project.id}/tasks`, 'POST', { title, description: `Scope of ${title}`, workerId: worker.id, requiresApproval });
    expect(response.status).toBe(201); return response.data.task;
  }
  async function requestApproval(project: ProjectDetail, task: Task) {
    const response = await call<{ approval: Approval }>(`/api/projects/${project.project.id}/tasks/${task.id}/run`, 'POST', { requestId: crypto.randomUUID() });
    expect(response.status).toBe(200); expect(response.data.approval.status).toBe('pending'); return response.data.approval;
  }
  const decisionPath = (p: ProjectDetail, a: Approval) => `/api/projects/${p.project.id}/approvals/${a.id}/decision`;
  const refreshPath = (p: ProjectDetail, a: Approval) => `/api/projects/${p.project.id}/approvals/${a.id}/refresh`;
  const runPath = (p: ProjectDetail, t: Task) => `/api/projects/${p.project.id}/tasks/${t.id}/run`;
  const detail = async (p: ProjectDetail) => (await call<ProjectDetail>(`/api/projects/${p.project.id}`)).data;

  it('keeps two gated workers stopped, reports exact decisions, and advances approved work only on Run', async () => {
    const project = await office('DEPLOYMENT QA', 'qa-owner', 'deployment');
    expect(project.workers.filter((w) => w.isManager)).toHaveLength(1);
    expect(project.workers.every((w) => w.status === 'idle')).toBe(true);
    expect(start).not.toHaveBeenCalled();
    const bound = await connection();
    const manager = await configure(project, project.workers.find((w) => w.isManager)!, bound);
    const first = await configure(project, project.workers.find((w) => !w.isManager)!, bound);
    const second = await configure(project, project.workers.filter((w) => !w.isManager)[1]!, bound);
    const firstTask = await task(project, first, 'Review deployment package');
    const secondTask = await task(project, second, 'Check Windows installer');
    const firstApproval = await requestApproval(project, firstTask), secondApproval = await requestApproval(project, secondTask);
    expect(start).not.toHaveBeenCalled();
    let snapshot = await detail(project);
    expect(snapshot.project.pendingApprovalCount).toBe(2);
    expect(snapshot.workers.filter((w) => w.status === 'waiting_approval')).toHaveLength(2);
    const managerQuestion = await call<{ run: Run }>(`/api/projects/${project.project.id}/workers/${manager.id}/messages`, 'POST', { content: 'Which tasks need approval and why?', requestId: crypto.randomUUID() });
    expect(managerQuestion.data.run.status).toBe('completed');
    const managerInput = JSON.stringify(start.mock.calls.at(-1));
    for (const value of [firstApproval.id, secondApproval.id, firstTask.id, secondTask.id, first.name, second.name, 'waiting_for_approval_or_provider_action']) expect(managerInput).toContain(value);
    start.mockClear();
    expect((await call(decisionPath(project, firstApproval), 'POST', { decision: 'approved' })).status).toBe(200);
    expect((await call(decisionPath(project, secondApproval), 'POST', { decision: 'rejected' })).status).toBe(200);
    expect(start).not.toHaveBeenCalled();
    snapshot = await detail(project);
    expect(snapshot.project.pendingApprovalCount).toBe(0);
    expect(snapshot.workers.find((w) => w.id === first.id)!.status).toBe('idle');
    expect(snapshot.workers.find((w) => w.id === second.id)!.status).toBe('idle');
    expect(snapshot.tasks.filter((t) => [firstTask.id, secondTask.id].includes(t.id)).every((t) => t.status === 'queued')).toBe(true);
    start.mockResolvedValueOnce(running('deployment-session'));
    const started = await call<{ run: Run }>(runPath(project, firstTask), 'POST', { requestId: 'approved-deployment' });
    expect(started.data.run.status).toBe('running'); expect(start).toHaveBeenCalledTimes(1);
    expect((await call(runPath(project, firstTask), 'POST', { requestId: 'approved-deployment' })).data).toEqual(started.data);
    expect((await call<ApiError>(`/api/projects/${project.project.id}/workers/${first.id}/messages`, 'POST', { content: 'Start overlapping work', requestId: 'overlap' })).data.error.code).toBe('worker_busy');
    expect(start).toHaveBeenCalledTimes(1);
    const index = await call<{ projects: Project[] }>('/api/projects');
    expect(index.data.projects.find((p) => p.id === project.project.id)!.runningCount).toBe(1);
    poll.mockResolvedValueOnce(complete('Installer package checked'));
    expect((await call<{ projects: Project[] }>('/api/projects')).data.projects.find((p) => p.id === project.project.id)!.runningCount).toBe(0);
    snapshot = await detail(project);
    expect(snapshot.tasks.find((t) => t.id === firstTask.id)!.status).toBe('done');
    expect(snapshot.workers.find((w) => w.id === first.id)!.status).toBe('idle');
    const messages = (await call<{ messages: Message[] }>(`/api/projects/${project.project.id}/workers/${first.id}/messages`)).data.messages;
    expect(messages.filter((m) => m.role === 'assistant')).toHaveLength(1);
    expect(messages.at(-1)!.content).toBe('Installer package checked');
  });

  it('reconciles remaining approvals, pause, invalidated task state and core worker edits atomically', async () => {
    const project = await office('Queue transitions'), bound = await connection();
    const worker = await configure(project, project.workers[0]!, bound);
    const one = await task(project, worker, 'One'), two = await task(project, worker, 'Two');
    const a = await requestApproval(project, one), b = await requestApproval(project, two);
    await call(`/api/projects/${project.project.id}/tasks/${one.id}`, 'PATCH', { title: one.title, description: one.description, workerId: one.workerId, requiresApproval: one.requiresApproval });
    expect((await detail(project)).project.pendingApprovalCount).toBe(2);
    await call(decisionPath(project, a), 'POST', { decision: 'approved' });
    expect((await detail(project)).workers[0]!.status).toBe('waiting_approval');
    // Completing another conversation must retain the pending task indicator.
    await call(`/api/projects/${project.project.id}/workers/${worker.id}/messages`, 'POST', { content: 'Independent quick question', requestId: 'quick-question' });
    expect((await detail(project)).workers[0]!.status).toBe('waiting_approval');
    const edited = await call<{ task: Task }>(`/api/projects/${project.project.id}/tasks/${two.id}`, 'PATCH', { description: 'Changed scope', requiresApproval: false });
    expect(edited.data.task.status).toBe('queued');
    expect((await detail(project)).workers[0]!.status).toBe('idle');
    expect((await call(decisionPath(project, b), 'POST', { decision: 'approved' })).status).toBe(409);
    const three = await task(project, worker, 'Three'); await requestApproval(project, three);
    await call(`/api/projects/${project.project.id}/workers/${worker.id}`, 'PATCH', { instructions: 'New execution instructions' });
    let snapshot = await detail(project);
    expect(snapshot.project.pendingApprovalCount).toBe(0);
    expect(snapshot.tasks.find((t) => t.id === three.id)!.status).toBe('queued');
    expect(snapshot.workers[0]!.status).toBe('idle');
    const fresh = await requestApproval(project, three);
    await call(`/api/projects/${project.project.id}/workers/${worker.id}`, 'PATCH', { status: 'paused' });
    await call(refreshPath(project, fresh), 'POST');
    expect((await detail(project)).workers[0]!.status).toBe('paused');
    await call(decisionPath(project, fresh), 'POST', { decision: 'rejected' });
    snapshot = await detail(project); expect(snapshot.workers[0]!.status).toBe('paused');
  });

  it('refreshes stale and already-approved proposals without a provider call, supersedes authorization and scopes task lookup', async () => {
    const project = await office('Immutable proposal'), foreign = await office('FOREIGN OFFICE');
    const worker = await configure(project, project.workers[0]!, await connection());
    const planned = await task(project, worker, 'Review exact scope');
    const initial = await requestApproval(project, planned);
    await call(`/api/projects/${project.project.id}/memory`, 'PUT', { content: 'New context after proposal' });
    expect((await call<ApiError>(decisionPath(project, initial), 'POST', { decision: 'approved' })).data.error.code).toBe('approval_changed');
    const refreshes = await Promise.all([call<{ approval: Approval }>(refreshPath(project, initial), 'POST'), call<{ approval: Approval }>(refreshPath(project, initial), 'POST')]);
    const refreshed = refreshes[0]!;
    expect(refreshed.status).toBe(200); expect(refreshed.data.approval.id).not.toBe(initial.id);
    expect(refreshes[1]!.data.approval.id).toBe(refreshed.data.approval.id);
    expect((await call<{ approval: Approval }>(refreshPath(project, initial), 'POST')).data.approval.id).toBe(refreshed.data.approval.id);
    await call(decisionPath(project, refreshed.data.approval), 'POST', { decision: 'approved' });
    const superseding = (await call<{ approval: Approval }>(refreshPath(project, refreshed.data.approval), 'POST')).data.approval;
    expect(superseding.id).not.toBe(refreshed.data.approval.id);
    expect((await requestApproval(project, planned)).id).toBe(superseding.id);
    expect(start).not.toHaveBeenCalled();
    expect((await call<{ task: Task }>(`/api/projects/${project.project.id}/tasks/${planned.id}`)).data.task.id).toBe(planned.id);
    expect((await call(`/api/projects/${foreign.project.id}/tasks/${planned.id}`)).status).toBe(404);
    expect((await call(refreshPath(project, superseding), 'POST', undefined, 'other-owner')).status).toBe(404);
    await call(decisionPath(project, superseding), 'POST', { decision: 'approved' });
    expect((await call<{ run: Run }>(runPath(project, planned), 'POST', { requestId: 'newest-approved' })).data.run.status).toBe('completed');
    expect(start).toHaveBeenCalledTimes(1);
    // A Manager's own task approval hash excludes mutable operational state.
    const ownTask = await task(project, worker, 'Manager approved preparation');
    const ownApproval = await requestApproval(project, ownTask);
    await call(decisionPath(project, ownApproval), 'POST', { decision: 'approved' });
    expect((await call<{ run: Run }>(runPath(project, ownTask), 'POST', { requestId: 'manager-task' })).data.run.status).toBe('completed');
    const nonGated = await task(project, worker, 'Non gated', false);
    await call(`/api/projects/${project.project.id}/tasks/${planned.id}`, 'PATCH', { requiresApproval: false });
    expect((await call(refreshPath(project, superseding), 'POST')).status).toBe(409);
    expect(nonGated.requiresApproval).toBe(false);
  });

  it('reports provider actions and failed work to the Manager without foreign office or private conversation data', async () => {
    const project = await office('Attention office', 'qa-owner', 'deployment');
    const foreign = await office('FOREIGN-MARKER', 'other-owner');
    const bound = await connection(), manager = await configure(project, project.workers[0]!, bound);
    const actionWorker = await configure(project, project.workers[1]!, bound), failedWorker = await configure(project, project.workers[2]!, bound);
    const actionTask = await task(project, actionWorker, 'Provider permission step', false);
    start.mockResolvedValueOnce(running('action-session', 'Provider requires permission before continuing.', true));
    const active = (await call<{ run: Run }>(runPath(project, actionTask), 'POST', { requestId: 'provider-action' })).data.run;
    const failedTask = await task(project, failedWorker, 'Provider rejected model', false);
    start.mockResolvedValueOnce({ status: 'failed', providerSessionId: null, output: '', error: 'The selected provider model is unavailable.' });
    await call(runPath(project, failedTask), 'POST', { requestId: 'provider-error' });
    // Explicit test fixtures for private transcripts must never enter team snapshots.
    database.sqlite.prepare("INSERT INTO messages(id,project_id,worker_id,role,content,run_id,created_at) VALUES(?,?,?,'user',?,NULL,?)").run(crypto.randomUUID(), project.project.id, actionWorker.id, 'PRIVATE-WORKER-TRANSCRIPT', new Date().toISOString());
    await call(`/api/projects/${foreign.project.id}/memory`, 'PUT', { content: 'FOREIGN-MEMORY' }, 'other-owner');
    poll.mockResolvedValue(running('action-session', 'Provider requires permission before continuing.', true));
    let snapshot = await detail(project);
    expect(snapshot.workers.find((w) => w.id === actionWorker.id)!.status).toBe('waiting_approval');
    expect(snapshot.workers.find((w) => w.id === failedWorker.id)!.status).toBe('error');
    expect(snapshot.project.pendingApprovalCount).toBe(0); expect(snapshot.project.runningCount).toBe(1);
    poll.mockRejectedValueOnce(new Error('Temporary transport failure'));
    const stillActive = await call<{ run: Run }>(`/api/projects/${project.project.id}/runs/${active.id}`);
    expect(stillActive.data.run.error).toBe('Provider requires permission before continuing.');
    expect((await call(refreshPath(project, { id: crypto.randomUUID() } as Approval), 'POST')).status).toBe(404);
    await call(`/api/projects/${project.project.id}/workers/${manager.id}/messages`, 'POST', { content: 'Where are we stuck?', requestId: 'attention-question' });
    const input = JSON.stringify(start.mock.calls.at(-1));
    for (const value of [active.id, actionTask.id, failedTask.id, actionWorker.name, failedWorker.name, 'Provider requires permission', 'selected provider model is unavailable']) expect(input).toContain(value);
    for (const marker of ['FOREIGN-MARKER', 'FOREIGN-MEMORY', 'PRIVATE-WORKER-TRANSCRIPT']) expect(input).not.toContain(marker);
    const foreignDetail = (await call<ProjectDetail>(`/api/projects/${foreign.project.id}`, 'GET', undefined, 'other-owner')).data;
    expect(foreignDetail.runs).toEqual([]);
    poll.mockResolvedValueOnce(complete());
    await call(`/api/projects/${project.project.id}/runs/${active.id}`);
    snapshot = await detail(project); expect(snapshot.project.runningCount).toBe(0);
  });

  it('shares adopted result status and owner feedback with the Manager while keeping result bodies private', async () => {
    const project = await office('Deliverable review'), foreign = await office('Other deliverables');
    const manager = await configure(project, project.workers[0]!, await connection());
    const created = await call<{ result: ProjectResult }>(`/api/projects/${project.project.id}/results`, 'POST', { title: 'Installer review deliverable', kind: 'code', status: 'ready_for_review', content: 'PRIVATE-RESULT-CODE', workerId: manager.id });
    expect(created.status).toBe(201);
    await call(`/api/projects/${project.project.id}/results/${created.data.result.id}/feedback`, 'POST', { content: 'SHARED-FEEDBACK: show the installer version in settings', status: 'changes_requested', expectedUpdatedAt: created.data.result.updatedAt });
    const other = await call<{ result: ProjectResult }>(`/api/projects/${foreign.project.id}/results`, 'POST', { title: 'FOREIGN-RESULT-TITLE', kind: 'report', content: 'FOREIGN-RESULT-BODY' });
    await call(`/api/projects/${foreign.project.id}/results/${other.data.result.id}/feedback`, 'POST', { content: 'FOREIGN-RESULT-FEEDBACK', expectedUpdatedAt: other.data.result.updatedAt });
    expect(start).not.toHaveBeenCalled();
    await call(`/api/projects/${project.project.id}/workers/${manager.id}/messages`, 'POST', { content: 'Is the deliverable ready for acceptance?', requestId: 'result-review-question' });
    const input = JSON.stringify(start.mock.calls.at(-1));
    for (const value of [created.data.result.id, 'Installer review deliverable', 'changes_requested', 'SHARED-FEEDBACK', manager.id]) expect(input).toContain(value);
    for (const value of ['PRIVATE-RESULT-CODE', 'FOREIGN-RESULT-TITLE', 'FOREIGN-RESULT-BODY', 'FOREIGN-RESULT-FEEDBACK']) expect(input).not.toContain(value);
  });

  it('completes a delivery review journey using mocked provider transport and explicit owner decisions', async () => {
    const project = await office('Website delivery QA'), bound = await connection();
    const manager = await configure(project, project.workers.find((worker) => worker.isManager)!, bound);
    const createWorker = async (name: string, role: string) => {
      const response = await call<{ worker: Worker }>(`/api/projects/${project.project.id}/workers`, 'POST', { name, role, connectionId: bound.id, model: 'qa-model', department: 'Engineering' });
      expect(response.status).toBe(201); expect(response.data.worker.reportingManagerId).toBe(manager.id);
      return response.data.worker;
    };
    const builder = await createWorker('Builder', 'Frontend implementation'), tester = await createWorker('Tester', 'Quality assurance');
    const buildTask = await task(project, builder, 'Produce the requested HTML page');
    const buildApproval = await requestApproval(project, buildTask);
    expect(start).not.toHaveBeenCalled();
    await call(decisionPath(project, buildApproval), 'POST', { decision: 'approved' });
    expect(start).not.toHaveBeenCalled();
    // This is a transport fixture, not real model output or browser validation.
    const fixtureHtml = '<!doctype html><html><body><h1>MOCK-ARTIFACT-CODE</h1><button>Continue</button></body></html>';
    start.mockResolvedValueOnce(complete(fixtureHtml));
    const buildRun = (await call<{ run: Run }>(runPath(project, buildTask), 'POST', { requestId: 'delivery-build' })).data.run;
    expect(buildRun.status).toBe('completed'); expect(buildRun.output).toBe(fixtureHtml);
    expect((await detail(project)).tasks.find((item) => item.id === buildTask.id)!.status).toBe('done');
    start.mockResolvedValueOnce(complete('PRIVATE-BUILDER-REPLY'));
    await call(`/api/projects/${project.project.id}/workers/${builder.id}/messages`, 'POST', { content: 'PRIVATE-BUILDER-QUESTION', requestId: 'private-build-context' });
    const adopted = await call<{ result: ProjectResult }>(`/api/projects/${project.project.id}/results`, 'POST', { title: 'Page implementation for owner review', kind: 'code', status: 'ready_for_review', runId: buildRun.id });
    expect(adopted.status).toBe(201);
    expect(adopted.data.result.content).toBe(fixtureHtml);
    expect(adopted.data.result.workerId).toBe(builder.id); expect(adopted.data.result.taskId).toBe(buildTask.id);
    const feedback = await call<{ result: ProjectResult }>(`/api/projects/${project.project.id}/results/${adopted.data.result.id}/feedback`, 'POST', { content: 'SHARED-DELIVERY-FEEDBACK: verify the Continue button keyboard behavior.', status: 'changes_requested', expectedUpdatedAt: adopted.data.result.updatedAt });
    expect(feedback.status).toBe(201); expect(feedback.data.result.status).toBe('changes_requested');
    await call(`/api/projects/${project.project.id}/workers/${manager.id}/messages`, 'POST', { content: 'What needs attention before accepting the page?', requestId: 'delivery-manager-review' });
    const reviewInput = JSON.stringify(start.mock.calls.at(-1));
    for (const value of [adopted.data.result.id, 'changes_requested', 'SHARED-DELIVERY-FEEDBACK']) expect(reviewInput).toContain(value);
    for (const value of ['MOCK-ARTIFACT-CODE', 'PRIVATE-BUILDER-QUESTION', 'PRIVATE-BUILDER-REPLY']) expect(reviewInput).not.toContain(value);
    const verification = await task(project, tester, 'Verify Continue button keyboard behavior');
    const testApproval = await requestApproval(project, verification), callsBeforeTest = start.mock.calls.length;
    expect((await detail(project)).project.pendingApprovalCount).toBe(1);
    await call(decisionPath(project, testApproval), 'POST', { decision: 'approved' });
    expect(start).toHaveBeenCalledTimes(callsBeforeTest);
    start.mockResolvedValueOnce(complete('Mocked verification response; no browser was launched.'));
    const testRun = (await call<{ run: Run }>(runPath(project, verification), 'POST', { requestId: 'delivery-verification' })).data.run;
    expect(testRun.status).toBe('completed');
    const accepted = await call<{ result: ProjectResult }>(`/api/projects/${project.project.id}/results/${adopted.data.result.id}`, 'PATCH', { status: 'accepted', expectedUpdatedAt: feedback.data.result.updatedAt });
    expect(accepted.status).toBe(200); expect(accepted.data.result.status).toBe('accepted');
    expect(accepted.data.result.content).toBe(fixtureHtml);
    expect((await call(`/api/projects/${project.project.id}/results/${adopted.data.result.id}`, 'PATCH', { status: 'changes_requested', expectedUpdatedAt: feedback.data.result.updatedAt })).status).toBe(409);
    await call(`/api/projects/${project.project.id}/workers/${manager.id}/messages`, 'POST', { content: 'What is the current acceptance status?', requestId: 'delivery-manager-acceptance' });
    const finalInput = start.mock.calls.at(-1)![0] as { instructions: string };
    expect(finalInput.instructions).toContain('accepted'); expect(finalInput.instructions).toContain(adopted.data.result.id);
    expect(finalInput.instructions).not.toContain('MOCK-ARTIFACT-CODE');
    const final = await detail(project);
    expect(final.project.workerCount).toBe(3); expect(final.project.pendingApprovalCount).toBe(0); expect(final.project.runningCount).toBe(0);
    expect(final.tasks.filter((item) => item.status === 'done')).toHaveLength(2);
  });

  it('fits a large Manager snapshot around complete saved instructions and preserves attention counts', async () => {
    const project = await office('Large legitimate context'), manager = await configure(project, project.workers[0]!, await connection());
    const workerInstructions = `${'I'.repeat(31_960)}MUST-KEEP-LAST-WORKER-INSTRUCTION`;
    const projectGoal = `${'G'.repeat(31_960)}MUST-KEEP-LAST-PROJECT-GOAL`;
    await call(`/api/projects/${project.project.id}/workers/${manager.id}`, 'PATCH', { instructions: workerInstructions });
    await call(`/api/projects/${project.project.id}`, 'PATCH', { goal: projectGoal, description: 'D'.repeat(16_000) });
    await call(`/api/projects/${project.project.id}/memory`, 'PUT', { content: 'M'.repeat(16_000) });
    for (let index = 0; index < 4; index++) await call(`/api/projects/${project.project.id}/files`, 'POST', { name: `shared-${index}.txt`, content: 'F'.repeat(6_000) });
    for (let index = 0; index < 12; index++) {
      const planned = await call<{ task: Task }>(`/api/projects/${project.project.id}/tasks`, 'POST', { title: `Capacity decision ${index}`, description: '\n'.repeat(2_000), workerId: manager.id });
      await requestApproval(project, planned.data.task);
    }
    expect(start).not.toHaveBeenCalled();
    const answer = await call<{ run: Run }>(`/api/projects/${project.project.id}/workers/${manager.id}/messages`, 'POST', { content: 'What decisions need attention?', requestId: 'large-manager-context' });
    expect(answer.data.run.status).toBe('completed');
    const input = start.mock.calls.at(-1)![0] as { instructions: string };
    expect(input.instructions.length).toBeLessThanOrEqual(128_000);
    expect(input.instructions).toContain(workerInstructions); expect(input.instructions).toContain(projectGoal);
    expect(input.instructions).toContain('"pendingApprovalCount":12');
    expect(input.instructions).toContain('"contextBudgetLimited":true');
    const snapshot = JSON.parse(input.instructions.slice(input.instructions.lastIndexOf('\n') + 1)) as { pendingApprovalsExcerptFirst12: unknown[] };
    expect(snapshot.pendingApprovalsExcerptFirst12.length).toBeGreaterThan(0);
  });

  it('retains old actionable queues and active session diagnostics beyond bounded reviewed history', async () => {
    const project = await office('Long lived office'), worker = await configure(project, project.workers[0]!, await connection());
    const pendingTask = await task(project, worker, 'OLD-PENDING-TASK'), approval = await requestApproval(project, pendingTask);
    const failedWorker = (await call<{ worker: Worker }>(`/api/projects/${project.project.id}/workers`, 'POST', { name: 'Older failure', role: 'Testing', connectionId: worker.connectionId, model: 'qa-model' })).data.worker;
    const failedTask = await task(project, failedWorker, 'OLD-FAILURE-TASK', false);
    start.mockResolvedValueOnce({ status: 'failed', providerSessionId: null, output: '', error: 'Earlier worker still needs its model configuration repaired.' });
    const failedRun = (await call<{ run: Run }>(runPath(project, failedTask), 'POST', { requestId: 'old-failure' })).data.run;
    const liveTask = await task(project, worker, 'OLD-ACTIVE-TASK', false);
    start.mockResolvedValueOnce(running('old-paused-session', 'Provider action remains pending.', true));
    const live = (await call<{ run: Run }>(runPath(project, liveTask), 'POST', { requestId: 'old-live' })).data.run;
    const future = '2099-01-01T00:00:00.000Z';
    const insertTask = database.sqlite.prepare("INSERT INTO tasks(id,project_id,worker_id,title,description,status,requires_approval,created_at,updated_at) VALUES(?,?,?,'Reviewed history','','done',1,?,?)");
    const insertApproval = database.sqlite.prepare("INSERT INTO approvals(id,project_id,task_id,worker_id,title,description,proposal_hash,status,created_at,decided_at,consumed_run_id) VALUES(?,?,?,?,'Reviewed history','',?,'pending',?,NULL,NULL)");
    const decide = database.sqlite.prepare("UPDATE approvals SET status='rejected',decided_at=? WHERE id=?");
    const insertRun = database.sqlite.prepare("INSERT INTO runs(id,project_id,worker_id,task_id,request_id,provider,runtime,model,connection_id,status,output,created_at,finished_at) VALUES(?,?,?,NULL,?,'openai','chat','qa-model',?,'completed','',?,?)");
    for (let i = 0; i < 205; i++) {
      const taskId = crypto.randomUUID(), approvalId = crypto.randomUUID();
      insertTask.run(taskId, project.project.id, worker.id, future, future);
      insertApproval.run(approvalId, project.project.id, taskId, worker.id, 'a'.repeat(64), future); decide.run(future, approvalId);
      insertRun.run(crypto.randomUUID(), project.project.id, worker.id, `history-${i}`, worker.connectionId, future, future);
    }
    poll.mockResolvedValue(running('old-paused-session', 'Provider action remains pending.', true));
    const snapshot = await detail(project);
    expect(snapshot.project.pendingApprovalCount).toBe(1);
    expect(snapshot.approvals.find((a) => a.id === approval.id)!.status).toBe('pending');
    expect(snapshot.tasks.some((t) => t.id === pendingTask.id)).toBe(true);
    expect(snapshot.tasks.some((t) => t.id === liveTask.id)).toBe(true);
    expect(snapshot.runs.find((r) => r.id === live.id)!.providerSessionId).toBe('old-paused-session');
    expect(snapshot.runs.find((r) => r.id === failedRun.id)!.error).toBe('Earlier worker still needs its model configuration repaired.');
    expect(snapshot.approvals.filter((a) => a.status !== 'pending')).toHaveLength(200);
    expect(snapshot.runs.filter((r) => r.status === 'completed')).toHaveLength(80);
    expect((await call(refreshPath(project, approval), 'POST')).status).toBe(409);
  });

  it.each(['idle', 'paused'] as const)('retains latest incomplete output for an %s worker beyond other workers\' bounded history', async workerStatus => {
    const project = await office('Older incomplete response'), historyWorker = await configure(project, project.workers[0]!, await connection());
    const worker = (await call<{ worker: Worker }>(`/api/projects/${project.project.id}/workers`, 'POST', { name: 'Incomplete builder', role: 'Testing', connectionId: historyWorker.connectionId, model: 'qa-model' })).data.worker;
    start.mockResolvedValueOnce({ status: 'completed', providerSessionId: null, output: 'Controlled partial product fixture.', error: OUTPUT_TOKEN_LIMIT_WARNING });
    const pending = await task(project, worker, 'Partial response', false);
    const incomplete = (await call<{ run: Run }>(runPath(project, pending), 'POST', { requestId: 'older-incomplete' })).data.run;
    expect(incomplete).toMatchObject({ status: 'completed', error: OUTPUT_TOKEN_LIMIT_WARNING });
    if (workerStatus === 'paused') expect((await call(`/api/projects/${project.project.id}/workers/${worker.id}`, 'PATCH', { status: 'paused' })).status).toBe(200);
    const insertRun = database.sqlite.prepare("INSERT INTO runs(id,project_id,worker_id,task_id,request_id,provider,runtime,model,connection_id,status,output,error,created_at,finished_at) VALUES(?,?,?,NULL,?,'openai','chat','qa-model',?,'completed','Controlled history fixture.',NULL,?,?)");
    const fillHistory = (date: string) => {
      for (let index = 0; index < 205; index++) insertRun.run(crypto.randomUUID(), project.project.id, historyWorker.id, crypto.randomUUID(), historyWorker.connectionId, date, date);
    };
    fillHistory('2099-01-01T00:00:00.000Z');
    const store = new OfficeStore(database.db, 'qa-owner');
    const manager = JSON.parse(await managerSnapshot(store, project.project.id, await store.project(project.project.id), await store.workers(project.project.id)));
    expect(manager.incompleteOutputCurrentWorkerCount).toBe(1);
    const snapshot = await detail(project);
    expect(snapshot.workers.find(item => item.id === worker.id)!.status).toBe(workerStatus);
    expect(snapshot.runs.find(item => item.id === incomplete.id)).toMatchObject({ status: 'completed', error: OUTPUT_TOKEN_LIMIT_WARNING });
    expect(snapshot.runs).toHaveLength(81);
    expect((await store.actionableCollection('runs', project.project.id)).map(item => item.id)).toContain(incomplete.id);
    expect(await store.actionableCollection('runs', project.project.id)).toHaveLength(201);
    const followupId = crypto.randomUUID();
    insertRun.run(followupId, project.project.id, worker.id, 'later-complete-response', historyWorker.connectionId, '2100-01-01T00:00:00.000Z', '2100-01-01T00:00:00.000Z');
    fillHistory('2101-01-01T00:00:00.000Z');
    const repaired = await detail(project);
    expect(repaired.runs).toHaveLength(80);
    expect(repaired.runs.some(item => item.id === incomplete.id || item.id === followupId)).toBe(false);
    const managerAfterRepair = JSON.parse(await managerSnapshot(store, project.project.id, await store.project(project.project.id), await store.workers(project.project.id)));
    expect(managerAfterRepair.incompleteOutputCurrentWorkerCount).toBe(0);
  });

  it.each(['failed', 'cancelled'] as const)('retains only the latest %s diagnostic when its worker is paused', async status => {
    const project = await office('Paused terminal diagnostic'), historyWorker = await configure(project, project.workers[0]!, await connection());
    const worker = (await call<{ worker: Worker }>(`/api/projects/${project.project.id}/workers`, 'POST', { name: 'Paused builder', role: 'Testing', connectionId: historyWorker.connectionId, model: 'qa-model' })).data.worker;
    start.mockResolvedValueOnce({ status, providerSessionId: null, output: '', error: 'Controlled terminal diagnostic.' });
    const pending = await task(project, worker, 'Terminal response', false);
    const terminal = (await call<{ run: Run }>(runPath(project, pending), 'POST', { requestId: 'older-terminal' })).data.run;
    expect(terminal.status).toBe(status);
    expect((await call(`/api/projects/${project.project.id}/workers/${worker.id}`, 'PATCH', { status: 'paused' })).status).toBe(200);
    const insertRun = database.sqlite.prepare("INSERT INTO runs(id,project_id,worker_id,task_id,request_id,provider,runtime,model,connection_id,status,output,created_at,finished_at) VALUES(?,?,?,NULL,?,'openai','chat','qa-model',?,'completed','Controlled success.',?,?)");
    const fillHistory = (date: string) => {
      for (let index = 0; index < 205; index++) insertRun.run(crypto.randomUUID(), project.project.id, historyWorker.id, crypto.randomUUID(), historyWorker.connectionId, date, date);
    };
    fillHistory('2099-01-01T00:00:00.000Z');
    const snapshot = await detail(project);
    expect(snapshot.workers.find(item => item.id === worker.id)!.status).toBe('paused');
    expect(snapshot.runs.find(item => item.id === terminal.id)).toMatchObject({ status, error: 'Controlled terminal diagnostic.' });
    expect(snapshot.runs).toHaveLength(81);
    const repairedId = crypto.randomUUID();
    insertRun.run(repairedId, project.project.id, worker.id, 'newer-success', historyWorker.connectionId, '2100-01-01T00:00:00.000Z', '2100-01-01T00:00:00.000Z');
    fillHistory('2101-01-01T00:00:00.000Z');
    const repaired = await detail(project);
    expect(repaired.runs).toHaveLength(80);
    expect(repaired.runs.some(item => item.id === terminal.id || item.id === repairedId)).toBe(false);
  });

  it('scopes retained diagnostics to their owner and office, exact warning prefix and newest worker response', async () => {
    const project = await office('Scoped diagnostics'), sibling = await office('Sibling diagnostics'), foreign = await office('Foreign diagnostics', 'other-owner');
    const createWorker = async (name: string) => (await call<{ worker: Worker }>(`/api/projects/${project.project.id}/workers`, 'POST', { name, role: 'Testing' })).data.worker;
    const warningWorker = await createWorker('Current partial output');
    const insertRun = database.sqlite.prepare("INSERT INTO runs(id,project_id,worker_id,task_id,request_id,provider,runtime,model,connection_id,status,output,error,created_at,finished_at) VALUES(?,?,?,NULL,?,'openai','chat','qa-model',NULL,'completed','Controlled source.',?,?,?)");
    const seed = (office: ProjectDetail, worker: Worker, error: string | null, date = '2000-01-01T00:00:00.000Z') => {
      const id = crypto.randomUUID(); insertRun.run(id, office.project.id, worker.id, crypto.randomUUID(), error, date, date); return id;
    };
    const warningId = seed(project, warningWorker, OUTPUT_TOKEN_LIMIT_WARNING);
    const excluded = [];
    for (const error of ['Ordinary response metadata.', 'output incomplete: wrong case']) excluded.push(seed(project, await createWorker(error), error));
    const recoveredWorker = await createWorker('Already repaired');
    excluded.push(seed(project, recoveredWorker, OUTPUT_TOKEN_LIMIT_WARNING));
    excluded.push(seed(project, recoveredWorker, null)); // Equal timestamps: the later stored row is authoritative.
    const siblingId = seed(sibling, sibling.workers[0]!, OUTPUT_TOKEN_LIMIT_WARNING);
    const foreignId = seed(foreign, foreign.workers[0]!, OUTPUT_TOKEN_LIMIT_WARNING);
    for (let index = 0; index < 205; index++) seed(project, project.workers[0]!, null, '2099-01-01T00:00:00.000Z');
    const snapshot = await detail(project);
    expect(snapshot.runs).toHaveLength(81);
    expect(snapshot.runs.some(item => item.id === warningId)).toBe(true);
    expect(snapshot.runs.every(item => item.projectId === project.project.id && ![...excluded, siblingId, foreignId].includes(item.id))).toBe(true);
    const store = new OfficeStore(database.db, 'qa-owner');
    expect((await store.actionableCollection('runs', sibling.project.id)).map(item => item.id)).toEqual([siblingId]);
    expect(await store.actionableCollection('runs', foreign.project.id)).toEqual([]);
    expect(await new OfficeStore(database.db, 'other-owner').actionableCollection('runs', project.project.id)).toEqual([]);
    expect((await call(`/api/projects/${foreign.project.id}`)).status).toBe(404);
  });

  it.each([false, true])('keeps API run order consistent with Manager for equal timestamps (newest incomplete: %s)', async newestIncomplete => {
    const project = await office('Equal-time run diagnostics'), worker = project.workers[0]!;
    // Deliberately make the older ID sort above the newer one. Insertion order,
    // not a random UUID, resolves the same-millisecond tie in Manager readiness.
    const olderId = 'ffffffff-ffff-4fff-8fff-ffffffffffff', newerId = '00000000-0000-4000-8000-000000000001';
    const createdAt = '2099-01-01T00:00:00.000Z';
    const insertRun = database.sqlite.prepare("INSERT INTO runs(id,project_id,worker_id,task_id,request_id,provider,runtime,model,connection_id,status,output,error,created_at,finished_at) VALUES(?,?,?,NULL,?,'openai','chat','qa-model',NULL,'completed','Controlled equal-time fixture.',?,?,?)");
    insertRun.run(olderId, project.project.id, worker.id, 'older-equal-time', newestIncomplete ? null : OUTPUT_TOKEN_LIMIT_WARNING, createdAt, createdAt);
    insertRun.run(newerId, project.project.id, worker.id, 'newer-equal-time', newestIncomplete ? OUTPUT_TOKEN_LIMIT_WARNING : null, createdAt, createdAt);
    const store = new OfficeStore(database.db, 'qa-owner');
    const manager = JSON.parse(await managerSnapshot(store, project.project.id, await store.project(project.project.id), await store.workers(project.project.id)));
    const snapshot = await detail(project);
    expect({ firstRunId: snapshot.runs[0]!.id, incompleteCount: manager.incompleteOutputCurrentWorkerCount }).toEqual({ firstRunId: newerId, incompleteCount: Number(newestIncomplete) });
    expect(snapshot.runs.map(item => item.id)).toEqual([newerId, olderId]);
    expect((await store.actionableCollection('runs', project.project.id, 1)).map(item => item.id)).toEqual([newerId]);
    expect((await store.collection('runs', project.project.id, 1)).map(item => item.id)).toEqual([newerId]);
    expect(start).not.toHaveBeenCalled();
  });

  it('records one winning decision under concurrent contradictory clicks and rejects the losing action', async () => {
    const project = await office('Concurrent decisions'), worker = await configure(project, project.workers[0]!, await connection());
    const planned = await task(project, worker, 'One final choice'), approval = await requestApproval(project, planned);
    const decisions = await Promise.all([call<{ approval: Approval }>(decisionPath(project, approval), 'POST', { decision: 'approved' }), call<{ approval: Approval }>(decisionPath(project, approval), 'POST', { decision: 'rejected' })]);
    expect(decisions.map((d) => d.status).sort()).toEqual([200, 409]);
    const snapshot = await detail(project), actual = snapshot.approvals.find((a) => a.id === approval.id)!;
    const audit = snapshot.activity.filter((event) => event.kind === 'approval.approved' || event.kind === 'approval.rejected');
    expect(audit).toHaveLength(1); expect(audit[0]!.kind).toBe(`approval.${actual.status}`);
    expect(snapshot.workers[0]!.status).toBe('idle');
    expect(start).not.toHaveBeenCalled();
  });
});
