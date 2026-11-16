import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Approval, Connection, DesktopJobInfo, DesktopPermission, DesktopProviderStatus, Project, ProjectDetail, ProjectResult, ResultFeedback, Run, Task, Worker } from '@amp/office-contracts';
import type { ProviderRunResult } from '../../office-api/src/providers/index.js';
import { openDesktopDatabase } from './database.js';
import { createDesktopOffice } from './office.js';
import type { DesktopRuntimes, JobScope } from './runtimes.js';
import type { DesktopWorkflow } from './workflows.js';

const owner = 'workflow-controlled-fixture-owner', key = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const migrations = fileURLToPath(new URL('../../office-api/drizzle/', import.meta.url));
const html = '<!doctype html><html><head><title>Controlled counter</title></head><body><button id="add">Add</button><output id="count">0</output><script>let n=0;document.querySelector("#add").onclick=()=>document.querySelector("#count").textContent=String(++n);</script></body></html>';
const sha = (source: string) => createHash('sha256').update(source).digest('hex');

// Real owner-scoped SQLite and office routes, with explicit synthetic runtime
// results/owner decisions. No live provider/model or actual owner approval occurs.
describe('desktop workflow office integration (controlled runtime evidence)', () => {
  let directory: string, database: ReturnType<typeof openDesktopDatabase>, office: ReturnType<typeof createDesktopOffice>;
  let service: DesktopRuntimes;
  let jobs: Map<string, { info: DesktopJobInfo; result: ProviderRunResult; scope: JobScope }>;
  let pendingPermissions: DesktopPermission[];
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    directory = await realpath(await mkdtemp(join(tmpdir(), 'office-workflow-integration-')));
    database = openDesktopDatabase(join(directory, 'office.sqlite'), migrations); jobs = new Map(); pendingPermissions = [];
    const states: DesktopProviderStatus[] = [{ provider: 'ollama', installed: true, authenticated: true, authMode: 'local', status: 'ready', models: ['fixture-tools:local'], message: 'Explicit controlled local runtime fixture.' }];
    service = {
      status: vi.fn(async () => structuredClone(states)), refreshModels: vi.fn(async () => structuredClone(states)),
      login: vi.fn(async provider => ({ id: randomUUID(), provider, status: 'failed', message: 'This controlled fixture does not sign in.' })), logout: vi.fn(async () => {}), openOfficialTool: vi.fn(async () => {}),
      pullModel: vi.fn(async () => { throw new Error('This controlled fixture does not download weights.'); }), pullModels: vi.fn(async () => []), cancelDownload: vi.fn(async () => {}), downloads: () => [], permissions: () => structuredClone(pendingPermissions), decidePermission: vi.fn(async () => {}),
      start: vi.fn(async (input, scope) => {
        const id = `desktop_${input.requestId}`;
        const result: ProviderRunResult = { status: 'running', providerSessionId: id, output: '', error: null };
        jobs.set(id, { scope: structuredClone(scope), info: { id, provider: 'ollama', projectId: scope.projectId, workerId: scope.workerId, workDirectory: scope.workDirectory, observations: [], ...(scope.workspaceTools ? { workspaceTools: true, toolEvidence: [], artifacts: [] } : {}) }, result });
        return result;
      }),
      poll: vi.fn(async input => structuredClone(jobs.get(input.providerSessionId)!.result)), jobInfo: id => structuredClone(jobs.get(id)?.info), hasActiveWork: () => [...jobs.values()].some(job => job.result.status === 'running'),
      cancelJob: vi.fn(async id => { const job = jobs.get(id)!; job.result = { ...job.result, status: 'cancelled', error: 'Controlled owner stopped this fixture run.' }; }), dispose: vi.fn(async () => {}),
    };
    office = createDesktopOffice({ database, encryptionKey: key, userId: owner, userName: 'Workflow fixture', dataDirectory: directory, version: 'test', platform: 'test', runtimes: service });
  });
  afterEach(async () => { await office.dispose(); database.close(); vi.useRealTimers(); await rm(directory, { recursive: true, force: true }); });

  async function call<T>(path: string, method = 'GET', body?: unknown, identity = owner) {
    const response = await office.fetch(new Request('http://127.0.0.1:8000' + path, { method, headers: { 'oai-authenticated-user-id': identity, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    return { response, data: await response.json() as T };
  }
  async function setup(requiresApproval = false) {
    const connected = await call<{ connection: Connection }>('/api/desktop/connections', 'POST', { provider: 'ollama' }); expect(connected.response.status).toBe(201);
    const created = await call<{ project: Project }>('/api/projects', 'POST', { name: 'Controlled workflow office', template: 'blank' }); expect(created.response.status).toBe(201);
    const project = created.data.project;
    const workerResponse = await call<{ worker: Worker }>(`/api/projects/${project.id}/workers`, 'POST', { name: 'Controlled builder', role: 'Implementation', connectionId: connected.data.connection.id, runtime: 'ollama', model: 'fixture-tools:local' }); expect(workerResponse.response.status).toBe(201);
    const worker = workerResponse.data.worker;
    const taskResponse = await call<{ task: Task }>(`/api/projects/${project.id}/tasks`, 'POST', { title: 'Build a usable counter', description: 'Use standalone index.html, then click Add and assert the counter changed.', workerId: worker.id, requiresApproval }); expect(taskResponse.response.status).toBe(201);
    return { project, worker, task: taskResponse.data.task };
  }
  async function start(projectId: string, taskId: string, maxAttempts = 3) {
    const result = await call<{ workflow: DesktopWorkflow }>(`/api/desktop/projects/${projectId}/workflows`, 'POST', { taskId, maxAttempts, maxDurationMinutes: 10 });
    expect(result.response.status).toBe(201); return result.data.workflow;
  }
  async function current(projectId: string, id: string) {
    const result = await call<{ workflows: DesktopWorkflow[] }>(`/api/desktop/projects/${projectId}/workflows`); expect(result.response.status).toBe(200);
    const workflow = result.data.workflows.find(candidate => candidate.id === id); expect(workflow).toBeDefined(); return workflow!;
  }
  function jobFor(runId: string) {
    const row = database.sqlite.prepare('SELECT provider_session_id FROM runs WHERE id=?').get(runId)!;
    const job = jobs.get(String(row.provider_session_id)); expect(job).toBeDefined(); return job!;
  }
  async function completeWithChecks(runId: string, { passed = true, stale = false, path = 'index.html', staticOnly = false, visibilityOnly = false }: { passed?: boolean; stale?: boolean; path?: string; staticOnly?: boolean; visibilityOnly?: boolean } = {}) {
    const job = jobFor(runId), digest = sha(html);
    await writeFile(join(job.scope.workDirectory, 'index.html'), stale ? html.replace('Controlled counter', 'Changed after check') : html, { mode: 0o600 });
    job.info.artifacts = [{ path: 'index.html', content: html, sha256: digest }];
    job.info.toolEvidence = [{ id: randomUUID(), tool: 'check_html', path, sourceSha256: digest, status: passed ? 'passed' : 'failed', kind: staticOnly ? 'html-static' : 'html-browser', summary: 'Controlled declared browser check observations; owner review remains required.', createdAt: new Date().toISOString(), checks: [{ name: 'Complete single HTML document', passed: true }, { name: 'click #add', passed: true }, { name: 'assert_text #count', passed }], ...(!staticOnly ? { browserSteps: visibilityOnly ? [{ action: 'assert_visible' as const, selector: '#add' }] : [{ action: 'click' as const, selector: '#add' }, { action: 'assert_text' as const, selector: '#count', text: '1' }] } : {}) }];
    job.result = { ...job.result, status: 'completed', output: 'Controlled completed response; inspect exact recorded checks.', error: null };
  }
  async function tick() { await vi.advanceTimersByTimeAsync(2_001); }
  async function settled(projectId: string, id: string, expected: Partial<DesktopWorkflow>) {
    let workflow: DesktopWorkflow | undefined;
    await vi.waitFor(async () => { workflow = await current(projectId, id); expect(workflow).toMatchObject(expected); }, { interval: 10 });
    return workflow!;
  }

  it('attaches workspace tools only to exact workflow attempts and publishes checked HTML for owner review with its exact run', async () => {
    const { project, worker, task } = await setup();
    const chat = await call<{ run: Run }>(`/api/projects/${project.id}/workers/${worker.id}/messages`, 'POST', { content: 'Controlled ordinary chat.', requestId: 'controlled-ordinary-chat' });
    expect(chat.response.status).toBe(200); expect(jobFor(chat.data.run.id).scope.workspaceTools).not.toBe(true);
    jobFor(chat.data.run.id).result.status = 'completed'; jobFor(chat.data.run.id).result.output = 'Controlled normal answer.';
    await call(`/api/projects/${project.id}`);
    const workflow = await start(project.id, task.id);
    expect(workflow).toMatchObject({ status: 'running', attempt: 1 }); expect(workflow.runId).toBeTruthy();
    const job = jobFor(workflow.runId!); expect(job.scope).toMatchObject({ projectId: project.id, workerId: worker.id, workspaceTools: true });
    const input = vi.mocked(service.start).mock.calls.at(-1)![0]; expect(input.instructions).not.toContain('Actual capabilities of this text-only adapter');
    await completeWithChecks(workflow.runId!); await tick();
    const checked = await settled(project.id, workflow.id, { status: 'ready_for_review', attempt: 1 });
    expect(checked.checks).toEqual([expect.objectContaining({ runId: workflow.runId, sourceHash: sha(html), artifact: 'index.html', passed: true })]);
    const results = await call<{ results: ProjectResult[] }>(`/api/projects/${project.id}/results`);
    expect(results.data.results).toEqual([expect.objectContaining({ runId: workflow.runId, workerId: worker.id, content: html, status: 'ready_for_review' })]);
    expect(results.data.results.some(result => result.status === 'accepted')).toBe(false);
    expect(database.sqlite.prepare('SELECT status FROM tasks WHERE id=?').get(task.id)?.status).toBe('done');
  });
  it('keeps task approval and explicit workflow continuation separate without self-approving or implicit inference', async () => {
    const { project, task } = await setup(true), workflow = await start(project.id, task.id);
    expect(workflow).toMatchObject({ status: 'waiting_approval', attempt: 1, runId: null }); expect(workflow.approvalId).toBeTruthy(); expect(service.start).not.toHaveBeenCalled();
    await tick(); expect(service.start).not.toHaveBeenCalled();
    const decision = await call<{ approval: Approval }>(`/api/projects/${project.id}/approvals/${workflow.approvalId}/decision`, 'POST', { decision: 'approved' }); expect(decision.response.status).toBe(200);
    await tick(); expect(service.start).not.toHaveBeenCalled();
    const continued = await call<{ workflow: DesktopWorkflow }>(`/api/desktop/projects/${project.id}/workflows/${workflow.id}/continue`, 'POST', {});
    expect(continued.response.status).toBe(200); expect(continued.data.workflow).toMatchObject({ status: 'running', attempt: 1 }); expect(service.start).toHaveBeenCalledTimes(1);
    const consumed = database.sqlite.prepare('SELECT consumed_run_id FROM approvals WHERE id=?').get(workflow.approvalId!); expect(consumed?.consumed_run_id).toBe(continued.data.workflow.runId);
  });
  it('feeds an exact stale-source verification failure into one bounded repair attempt and succeeds only after a fresh checked source', async () => {
    const { project, task } = await setup(), workflow = await start(project.id, task.id, 2);
    await completeWithChecks(workflow.runId!, { stale: true }); await tick();
    const retry = await settled(project.id, workflow.id, { status: 'running', attempt: 2, phase: 'generating' }); expect(retry.runId).not.toBe(workflow.runId);
    expect(retry.checks[0]).toMatchObject({ passed: false, runId: workflow.runId, detail: expect.stringContaining('changed after') });
    const repairInput = vi.mocked(service.start).mock.calls.at(-1)![0]; expect(repairInput.messages.at(-1)?.content).toContain('changed after');
    expect((await call<{ results: ProjectResult[] }>(`/api/projects/${project.id}/results`)).data.results).toEqual([]);
    await completeWithChecks(retry.runId!); await tick();
    await settled(project.id, workflow.id, { status: 'ready_for_review', attempt: 2 }); expect(service.start).toHaveBeenCalledTimes(2);
  });
  it.each([{ staticOnly: true, path: 'index.html', visibilityOnly: false, reason: 'static-only' }, { staticOnly: false, path: 'other.html', visibilityOnly: false, reason: 'wrong path' }, { staticOnly: false, path: 'index.html', visibilityOnly: true, reason: 'visibility-only' }])('does not publish $reason evidence as a functional result', async ({ staticOnly, path, visibilityOnly }) => {
    const { project, task } = await setup(), workflow = await start(project.id, task.id, 1);
    await completeWithChecks(workflow.runId!, { staticOnly, path, visibilityOnly }); await tick();
    await settled(project.id, workflow.id, { status: 'failed', attempt: 1 });
    expect((await call<{ results: ProjectResult[] }>(`/api/projects/${project.id}/results`)).data.results).toEqual([]); expect(service.start).toHaveBeenCalledTimes(1);
  });
  it('requires the latest check on index.html and rejects a later static failure over an earlier browser pass', async () => {
    const { project, task } = await setup(), workflow = await start(project.id, task.id, 1);
    await completeWithChecks(workflow.runId!);
    const job = jobFor(workflow.runId!);
    job.info.toolEvidence!.push({ id: randomUUID(), tool: 'check_html', path: 'index.html', sourceSha256: sha(html), status: 'failed', kind: 'html-static', summary: 'Controlled later static failure supersedes the earlier browser observation.', createdAt: new Date().toISOString(), checks: [{ name: 'Later inline script syntax check', passed: false }] });
    await tick(); await settled(project.id, workflow.id, { status: 'failed', attempt: 1 });
    expect((await call<{ results: ProjectResult[] }>(`/api/projects/${project.id}/results`)).data.results).toEqual([]);
  });
  it('exposes failed build delivery separately from a completed response in both task and project reads', async () => {
    const { project, task } = await setup(), workflow = await start(project.id, task.id, 1);
    await completeWithChecks(workflow.runId!, { staticOnly: true }); await tick(); await settled(project.id, workflow.id, { status: 'failed', attempt: 1 });
    const taskRead = await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`); expect(taskRead.response.status).toBe(200);
    expect(taskRead.data.task).toMatchObject({ id: task.id, status: 'done', buildWorkflow: { id: workflow.id, status: 'failed', attempt: 1, maxAttempts: 1, stopPending: false, resultStatus: null } });
    expect(database.sqlite.prepare('SELECT status FROM tasks WHERE id=?').get(task.id)?.status).toBe('done');
    const detail = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data;
    expect(detail.tasks.find(candidate => candidate.id === task.id)).toEqual(taskRead.data.task);
  });
  it('reflects exact linked result review changes without changing the task response status or edit version', async () => {
    const { project, task } = await setup(), workflow = await start(project.id, task.id);
    await completeWithChecks(workflow.runId!); await tick(); await settled(project.id, workflow.id, { status: 'ready_for_review', attempt: 1 });
    const originalTask = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`)).data.task;
    expect(originalTask.buildWorkflow).toMatchObject({ id: workflow.id, status: 'ready_for_review', resultStatus: 'ready_for_review' });
    let result = (await call<{ results: ProjectResult[] }>(`/api/projects/${project.id}/results`)).data.results[0]!;
    for (const status of ['changes_requested', 'accepted'] as const) {
      const reviewed = await call<{ result: ProjectResult }>(`/api/projects/${project.id}/results/${result.id}/feedback`, 'POST', { content: `Explicit synthetic fixture-owner review: ${status}.`, status, expectedUpdatedAt: result.updatedAt }); expect(reviewed.response.status).toBe(201); result = reviewed.data.result;
      const taskRead = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`)).data.task;
      expect(taskRead).toMatchObject({ status: 'done', updatedAt: originalTask.updatedAt, buildWorkflow: { id: workflow.id, status: 'ready_for_review', resultStatus: status } });
      const detail = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data;
      expect(detail.tasks.find(candidate => candidate.id === task.id)?.buildWorkflow).toEqual(taskRead.buildWorkflow);
    }
    expect(service.start).toHaveBeenCalledTimes(1);
  });
  it.each(['title', 'description', 'assignee'] as const)('marks an accepted build as a changed definition after an owner edits the task %s, preserving the original review', async change => {
    const { project, worker, task } = await setup(), workflow = await start(project.id, task.id);
    await completeWithChecks(workflow.runId!); await tick(); await settled(project.id, workflow.id, { status: 'ready_for_review' });
    const before = (await call<{ results: ProjectResult[] }>(`/api/projects/${project.id}/results`)).data.results[0]!;
    const reviewed = await call<{ result: ProjectResult; feedback: ResultFeedback }>(`/api/projects/${project.id}/results/${before.id}/feedback`, 'POST', { content: 'Explicit synthetic owner acceptance of the original task definition only.', status: 'accepted', expectedUpdatedAt: before.updatedAt }); expect(reviewed.response.status).toBe(201);
    const originalTask = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`)).data.task;
    expect(originalTask.buildWorkflow).toMatchObject({ id: workflow.id, definitionChanged: false, resultStatus: 'accepted' });
    let patch: { title?: string; description?: string; workerId?: string };
    if (change === 'assignee') {
      const replacement = await call<{ worker: Worker }>(`/api/projects/${project.id}/workers`, 'POST', { name: 'Different controlled assignee', role: 'Implementation', connectionId: worker.connectionId, runtime: 'ollama', model: 'fixture-tools:local' }); expect(replacement.response.status).toBe(201);
      patch = { workerId: replacement.data.worker.id };
    } else patch = change === 'title' ? { title: 'A different owner task goal' } : { description: 'New owner requirements that were not covered by the accepted build.' };
    const edited = await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`, 'PATCH', { ...patch, expectedUpdatedAt: originalTask.updatedAt }); expect(edited.response.status).toBe(200);
    expect(edited.data.task.buildWorkflow).toMatchObject({ id: workflow.id, status: 'ready_for_review', definitionChanged: true, resultStatus: 'accepted' });
    const taskRead = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`)).data.task;
    expect(taskRead.buildWorkflow).toEqual(edited.data.task.buildWorkflow); expect(taskRead.updatedAt).not.toBe(originalTask.updatedAt);
    const detail = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data;
    expect(detail.tasks.find(candidate => candidate.id === task.id)?.buildWorkflow).toEqual(taskRead.buildWorkflow);
    const preserved = (await call<{ results: ProjectResult[]; feedback: ResultFeedback[] }>(`/api/projects/${project.id}/results`)).data;
    expect(preserved.results).toEqual([reviewed.data.result]); expect(preserved.feedback).toEqual([reviewed.data.feedback]); expect(service.start).toHaveBeenCalledTimes(1);
    const unrelated = await call<{ task: Task }>(`/api/projects/${project.id}/tasks`, 'POST', { title: 'Ordinary unrelated task', workerId: worker.id, requiresApproval: false }); expect(unrelated.response.status).toBe(201);
    expect(unrelated.data.task).not.toHaveProperty('buildWorkflow');
    expect((await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${unrelated.data.task.id}`)).data.task).not.toHaveProperty('buildWorkflow');
  });
  it.each([{ label: 'omitted', description: undefined }, { label: 'empty', description: '' }, { label: 'whitespace-only', description: ' \n\t  ' }])('publishes a checked build for a task with $label description without a false changed-definition flag', async ({ description }) => {
    const { project, worker, task: unrelated } = await setup();
    const taskResponse = await call<{ task: Task }>(`/api/projects/${project.id}/tasks`, 'POST', { title: 'Build a title-only counter', workerId: worker.id, requiresApproval: false, ...(description === undefined ? {} : { description }) }); expect(taskResponse.response.status).toBe(201);
    const task = taskResponse.data.task; expect(task.description).toBe(description ?? '');
    const workflow = await start(project.id, task.id, 1); expect(workflow.goal).toBe(task.title);
    expect((await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`)).data.task.buildWorkflow).toMatchObject({ id: workflow.id, definitionChanged: false });
    await completeWithChecks(workflow.runId!); await tick(); await settled(project.id, workflow.id, { status: 'ready_for_review', attempt: 1 });
    const taskRead = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`)).data.task;
    expect(taskRead).toMatchObject({ status: 'done', description: description ?? '', buildWorkflow: { id: workflow.id, status: 'ready_for_review', definitionChanged: false, resultStatus: 'ready_for_review' } });
    const results = (await call<{ results: ProjectResult[] }>(`/api/projects/${project.id}/results`)).data.results;
    expect(results).toEqual([expect.objectContaining({ runId: workflow.runId, taskId: task.id, content: html, status: 'ready_for_review' })]);
    const detail = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data;
    expect(detail.tasks.find(candidate => candidate.id === task.id)?.buildWorkflow).toEqual(taskRead.buildWorkflow);
    expect(detail.tasks.find(candidate => candidate.id === unrelated.id)).not.toHaveProperty('buildWorkflow');
  });
  it('does not attach accepted review from another task, another office or a result lacking the exact workflow run', async () => {
    const local = await setup(), foreign = await setup(), workflow = await start(local.project.id, local.task.id, 1), foreignWorkflow = await start(foreign.project.id, foreign.task.id, 1);
    await completeWithChecks(workflow.runId!, { staticOnly: true }); await completeWithChecks(foreignWorkflow.runId!); await tick();
    await settled(local.project.id, workflow.id, { status: 'failed' }); await settled(foreign.project.id, foreignWorkflow.id, { status: 'ready_for_review' });
    const extraTask = await call<{ task: Task }>(`/api/projects/${local.project.id}/tasks`, 'POST', { title: 'Unrelated task without a build workflow', workerId: local.worker.id, requiresApproval: false }); expect(extraTask.response.status).toBe(201);
    const unrelated = await call<{ result: ProjectResult }>(`/api/projects/${local.project.id}/results`, 'POST', { title: 'Explicit synthetic separately reviewed result', kind: 'code', content: html, status: 'accepted', workerId: local.worker.id, taskId: local.task.id }); expect(unrelated.response.status).toBe(201);
    // Controlled record fixtures exercise the join bindings. The result ID can
    // match the workflow run while its actual run/office does not. Existing
    // identity, run-scope triggers and foreign keys remain enabled throughout.
    const readLocal = async () => (await call<{ task: Task }>(`/api/projects/${local.project.id}/tasks/${local.task.id}`)).data.task;
    expect((await readLocal()).buildWorkflow).toMatchObject({ id: workflow.id, status: 'failed', resultStatus: null });
    const insertFixture = database.sqlite.prepare("INSERT INTO project_results(id,project_id,title,kind,status,content,worker_id,task_id,run_id) VALUES(?,?,'Controlled accepted join-binding fixture','code','accepted',?,?,?,?)");
    insertFixture.run(workflow.runId!, local.project.id, html, local.worker.id, local.task.id, null);
    expect((await readLocal()).buildWorkflow?.resultStatus).toBeNull();
    expect(() => database.sqlite.prepare('UPDATE project_results SET run_id=?,task_id=? WHERE id=?').run(workflow.runId!, extraTask.data.task.id, workflow.runId!)).toThrow('OFFICE_RESULT_RUN_SCOPE');
    expect((await readLocal()).buildWorkflow?.resultStatus).toBeNull();
    expect((await call<{ task: Task }>(`/api/projects/${local.project.id}/tasks/${extraTask.data.task.id}`)).data.task).not.toHaveProperty('buildWorkflow');
    database.sqlite.prepare('DELETE FROM project_results WHERE id=?').run(workflow.runId!);
    insertFixture.run(workflow.runId!, foreign.project.id, html, foreign.worker.id, foreign.task.id, foreignWorkflow.runId!);
    expect((await readLocal()).buildWorkflow?.resultStatus).toBeNull();
    const detail = (await call<ProjectDetail>(`/api/projects/${local.project.id}`)).data;
    expect(detail.tasks.find(candidate => candidate.id === local.task.id)?.buildWorkflow).toMatchObject({ id: workflow.id, status: 'failed', resultStatus: null });
    expect(detail.tasks.find(candidate => candidate.id === extraTask.data.task.id)).not.toHaveProperty('buildWorkflow');
    expect(database.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });
  it.each([
    { name: 'empty text assertion', steps: [{ action: 'click' as const, selector: '#add' }, { action: 'assert_text' as const, selector: '#count', text: '   ' }] },
    { name: 'assertion before interaction', steps: [{ action: 'assert_text' as const, selector: '#count', text: '0' }, { action: 'click' as const, selector: '#add' }] },
  ])('rejects $name as behavioral verification', async ({ steps }) => {
    const { project, task } = await setup(), workflow = await start(project.id, task.id, 1); await completeWithChecks(workflow.runId!);
    jobFor(workflow.runId!).info.toolEvidence![0]!.browserSteps = steps;
    await tick(); await settled(project.id, workflow.id, { status: 'failed', attempt: 1 });
    expect((await call<{ results: ProjectResult[] }>(`/api/projects/${project.id}/results`)).data.results).toEqual([]);
  });
  it.each([{ recordedCheck: false, label: 'before recording the workflow observation' }, { recordedCheck: true, label: 'after recording the workflow observation' }])('replays an exact already saved result $label without another attempt or changing owner review', async ({ recordedCheck }) => {
    const { project, task } = await setup(), workflow = await start(project.id, task.id); await completeWithChecks(workflow.runId!); await tick();
    await settled(project.id, workflow.id, { status: 'ready_for_review', attempt: 1 });
    const before = (await call<{ results: ProjectResult[] }>(`/api/projects/${project.id}/results`)).data.results[0]!;
    const reviewed = await call<{ result: ProjectResult; feedback: ResultFeedback }>(`/api/projects/${project.id}/results/${before.id}/feedback`, 'POST', { content: 'Explicit synthetic fixture-owner review; keep this recorded decision.', status: 'accepted', expectedUpdatedAt: before.updatedAt }); expect(reviewed.response.status).toBe(201);
    // Fault injection at a durable checkpoint, not an actual app crash: leave
    // the exact saved run/result and optionally its already recorded check.
    database.sqlite.prepare("UPDATE desktop_workflows SET status='interrupted',phase='stopped',checks_json=CASE WHEN ?=1 THEN checks_json ELSE '[]' END,revision=revision+1 WHERE id=?").run(Number(recordedCheck), workflow.id);
    await office.dispose();
    office = createDesktopOffice({ database, encryptionKey: key, userId: owner, userName: 'Workflow fixture', dataDirectory: directory, version: 'test', platform: 'test', runtimes: service });
    expect(await current(project.id, workflow.id)).toMatchObject({ status: 'interrupted', attempt: 1, runId: workflow.runId }); expect(service.start).toHaveBeenCalledTimes(1);
    const continued = await call<{ workflow: DesktopWorkflow }>(`/api/desktop/projects/${project.id}/workflows/${workflow.id}/continue`, 'POST', {}); expect(continued.response.status).toBe(200);
    expect(continued.data.workflow).toMatchObject({ status: 'ready_for_review', attempt: 1, runId: workflow.runId }); expect(continued.data.workflow.checks).toHaveLength(1); expect(service.start).toHaveBeenCalledTimes(1);
    const after = await call<{ results: ProjectResult[]; feedback: ResultFeedback[] }>(`/api/projects/${project.id}/results`);
    expect(after.data.results).toEqual([reviewed.data.result]); expect(after.data.feedback).toEqual([reviewed.data.feedback]);
    expect(database.sqlite.prepare("SELECT count(*) AS count FROM activity WHERE project_id=? AND kind='workflow.checked'").get(project.id)?.count).toBe(1);
    await call(`/api/desktop/projects/${project.id}/workflows/${workflow.id}/continue`, 'POST', {}); expect(service.start).toHaveBeenCalledTimes(1);
  });
  it('stops on a failed provider result without automatically rerunning or claiming product checks passed', async () => {
    const { project, task } = await setup(), workflow = await start(project.id, task.id);
    const job = jobFor(workflow.runId!); job.result = { ...job.result, status: 'failed', error: 'Controlled owner denied one workspace operation.' }; await tick();
    await settled(project.id, workflow.id, { status: 'blocked', attempt: 1, checks: [] }); expect(service.start).toHaveBeenCalledTimes(1);
    await tick(); expect(service.start).toHaveBeenCalledTimes(1);
  });
  it('blocks changed pending task definitions and does not execute a superseded owner proposal', async () => {
    const { project, task } = await setup(true), workflow = await start(project.id, task.id);
    const latest = await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`);
    const edited = await call(`/api/projects/${project.id}/tasks/${task.id}`, 'PATCH', { title: 'Changed controlled task goal', expectedUpdatedAt: latest.data.task.updatedAt }); expect(edited.response.status).toBe(200);
    expect((await call(`/api/projects/${project.id}/approvals/${workflow.approvalId}/decision`, 'POST', { decision: 'approved' })).response.status).toBe(409);
    const continued = await call(`/api/desktop/projects/${project.id}/workflows/${workflow.id}/continue`, 'POST', {}); expect(continued.response.status).toBe(409);
    expect(await current(project.id, workflow.id)).toMatchObject({ status: 'blocked', attempt: 1 }); expect(service.start).not.toHaveBeenCalled();
    expect((await call(`/api/desktop/projects/${project.id}/workflows/${workflow.id}/cancel`, 'POST', {})).response.status).toBe(200);
  });
  it('rejects cross-office actions, foreign identities and client-supplied execution flags', async () => {
    const original = await setup(), other = await setup(), workflow = await start(original.project.id, original.task.id);
    expect((await call(`/api/desktop/projects/${other.project.id}/workflows/${workflow.id}/cancel`, 'POST', {})).response.status).toBe(404);
    expect((await call(`/api/desktop/projects/${other.project.id}/workflows`, 'POST', { taskId: original.task.id })).response.status).toBe(404);
    expect((await call(`/api/desktop/projects/${original.project.id}/workflows`, 'GET', undefined, 'controlled-foreign-owner')).response.status).toBe(401);
    expect((await call(`/api/desktop/projects/${other.project.id}/workflows`, 'POST', { taskId: other.task.id, workspaceTools: true })).response.status).toBe(400);
    expect(service.cancelJob).not.toHaveBeenCalled();
  });
  it('cancels only the exact active workflow run and keeps the cancelled task visible without repair', async () => {
    const { project, task } = await setup(), workflow = await start(project.id, task.id), job = jobFor(workflow.runId!);
    const cancelled = await call<{ workflow: DesktopWorkflow }>(`/api/desktop/projects/${project.id}/workflows/${workflow.id}/cancel`, 'POST', {});
    expect(cancelled.response.status).toBe(200); expect(cancelled.data.workflow.status).toBe('cancelled'); expect(service.cancelJob).toHaveBeenCalledExactlyOnceWith(job.info.id);
    const run = database.sqlite.prepare('SELECT status FROM runs WHERE id=?').get(workflow.runId!); expect(run?.status).toBe('cancelled');
    await tick(); expect(service.start).toHaveBeenCalledTimes(1); expect(await current(project.id, workflow.id)).toMatchObject({ status: 'cancelled', attempt: 1 });
  });
  it('fits Manager workflow and pending-permission metadata before dispatch without sharing proposed content, worker chats or other offices', async () => {
    const local = await setup(), foreign = await setup();
    const privateChat = await call<{ run: Run }>(`/api/projects/${local.project.id}/workers/${local.worker.id}/messages`, 'POST', { content: 'PRIVATE_WORKER_USER_MESSAGE_DO_NOT_SHARE', requestId: 'controlled-private-chat' }); expect(privateChat.response.status).toBe(200);
    const privateJob = jobFor(privateChat.data.run.id); privateJob.result.status = 'completed'; privateJob.result.output = 'PRIVATE_WORKER_ASSISTANT_MESSAGE_DO_NOT_SHARE'; await call(`/api/projects/${local.project.id}`);
    const workflow = await start(local.project.id, local.task.id), otherWorkflow = await start(foreign.project.id, foreign.task.id);
    const localJob = jobFor(workflow.runId!), foreignJob = jobFor(otherWorkflow.runId!);
    const localPermission: DesktopPermission = { id: randomUUID(), jobId: localJob.info.id, projectId: local.project.id, workerId: local.worker.id, provider: 'ollama', kind: 'file', title: 'Create workspace file index.html', description: 'PRIVATE_EXACT_PROPOSED_SOURCE_DO_NOT_SHARE', command: 'PRIVATE_COMMAND_DO_NOT_SHARE', paths: ['/PRIVATE_PATH_DO_NOT_SHARE'], createdAt: new Date().toISOString() };
    const foreignPermission: DesktopPermission = { ...localPermission, id: randomUUID(), jobId: foreignJob.info.id, projectId: foreign.project.id, workerId: foreign.worker.id, title: 'FOREIGN_PERMISSION_TITLE_DO_NOT_SHARE' };
    pendingPermissions = [localPermission, foreignPermission];
    const detail = (await call<ProjectDetail>(`/api/projects/${local.project.id}`)).data, manager = detail.workers.find(worker => worker.isManager)!; expect(manager).toBeDefined();
    const ownerInstructions = 'Retain this complete owner rule. '.repeat(480);
    const configured = await call(`/api/projects/${local.project.id}/workers/${manager.id}`, 'PATCH', { connectionId: local.worker.connectionId, runtime: 'ollama', model: 'fixture-tools:local', instructions: ownerInstructions, expectedEditRevision: manager.editRevision }); expect(configured.response.status).toBe(200);
    for (let index = 0; index < 16; index++) {
      const added = await call(`/api/projects/${local.project.id}/workers`, 'POST', { name: `Unconfigured teammate ${index} ${'a'.repeat(48)}`, role: `Unconfigured additional role ${'r'.repeat(160)}` }); expect(added.response.status).toBe(201);
    }
    const briefing = await call<{ run: Run }>(`/api/projects/${local.project.id}/manager/briefing`, 'POST', { requestId: 'controlled-private-manager-snapshot' }); expect(briefing.response.status).toBe(200);
    const input = vi.mocked(service.start).mock.calls.at(-1)![0], visibleInput = JSON.stringify({ instructions: input.instructions, messages: input.messages });
    expect(input.instructions).toContain(ownerInstructions); expect(visibleInput).toContain(localPermission.id); expect(visibleInput).toContain(workflow.id);
    for (const excluded of [localPermission.description, localPermission.command!, localPermission.paths![0]!, foreignPermission.id, foreignPermission.title, otherWorkflow.id, foreign.project.id, 'PRIVATE_WORKER_USER_MESSAGE_DO_NOT_SHARE', 'PRIVATE_WORKER_ASSISTANT_MESSAGE_DO_NOT_SHARE']) expect(visibleInput).not.toContain(excluded);
    const heading = input.instructions.indexOf('Current office operational snapshot'); expect(heading).toBeGreaterThan(0);
    const snapshot = JSON.parse(input.instructions.slice(input.instructions.indexOf('\n', heading) + 1)) as { contextBudgetLimited?: boolean; desktopWorkflowCount: number; pendingLocalToolCount: number; pendingLocalToolsExcerptFirst12: Array<Record<string, unknown>>; desktopWorkflowsExcerptFirst12: Array<Record<string, unknown>> };
    expect(snapshot).toMatchObject({ contextBudgetLimited: true, desktopWorkflowCount: 1, pendingLocalToolCount: 1 });
    expect(snapshot.pendingLocalToolsExcerptFirst12).toEqual([expect.objectContaining({ permissionId: localPermission.id, jobId: localJob.info.id, workerId: local.worker.id })]);
    expect(snapshot.pendingLocalToolsExcerptFirst12[0]).not.toHaveProperty('description'); expect(snapshot.pendingLocalToolsExcerptFirst12[0]).not.toHaveProperty('command'); expect(snapshot.pendingLocalToolsExcerptFirst12[0]).not.toHaveProperty('paths');
    expect(snapshot.desktopWorkflowsExcerptFirst12).toEqual([expect.objectContaining({ workflowId: workflow.id, workerId: local.worker.id, taskId: local.task.id, runId: workflow.runId })]);
    expect(new TextEncoder().encode([input.instructions, ...input.messages.map(message => message.content)].join('\n\n')).length).toBeLessThanOrEqual(30_000);
    expect(jobFor(briefing.data.run.id).scope.workspaceTools).not.toBe(true);
  });
});
