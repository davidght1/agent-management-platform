import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection, DesktopJobInfo, DesktopPermission, DesktopProviderStatus, Project, ProjectDetail, ProjectResult, ResultFeedback, Task, Worker } from '@amp/office-contracts';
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
describe('desktop workflow reliability audit (synthetic owner and runtime)', () => {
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


  it.each(['title ABA', 'description ABA', 'assignee ABA', 'goal boundary collision', 'project goal ABA'] as const)('does not revive an old accepted build after a %s edit', async change => {
    const { project, worker, task } = await setup(), workflow = await start(project.id, task.id);
    await completeWithChecks(workflow.runId!); await tick(); await settled(project.id, workflow.id, { status: 'ready_for_review' });
    const before = (await call<{ results: ProjectResult[] }>(`/api/projects/${project.id}/results`)).data.results[0]!;
    const reviewed = await call<{ result: ProjectResult; feedback: ResultFeedback }>(`/api/projects/${project.id}/results/${before.id}/feedback`, 'POST', { content: 'Explicit synthetic fixture-owner acceptance of this exact definition.', status: 'accepted', expectedUpdatedAt: before.updatedAt });
    expect(reviewed.response.status).toBe(201);
    let currentTask = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`)).data.task;
    expect(currentTask.buildWorkflow).toMatchObject({ definitionChanged: false, resultStatus: 'accepted' });
    const patch = async (changes: Partial<Pick<Task, 'title' | 'description' | 'workerId'>>) => {
      const changed = await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`, 'PATCH', { ...changes, expectedUpdatedAt: currentTask.updatedAt });
      expect(changed.response.status).toBe(200); currentTask = changed.data.task;
    };
    if (change === 'title ABA') {
      await patch({ title: 'A different owner task goal' }); expect(currentTask.buildWorkflow?.definitionChanged).toBe(true);
      await patch({ title: task.title });
    } else if (change === 'description ABA') {
      await patch({ description: 'A different requested product' }); expect(currentTask.buildWorkflow?.definitionChanged).toBe(true);
      await patch({ description: task.description });
    } else if (change === 'assignee ABA') {
      const replacement = await call<{ worker: Worker }>(`/api/projects/${project.id}/workers`, 'POST', { name: 'Another controlled assignee', role: 'Implementation', connectionId: worker.connectionId, runtime: 'ollama', model: 'fixture-tools:local' });
      expect(replacement.response.status).toBe(201);
      await patch({ workerId: replacement.data.worker.id }); expect(currentTask.buildWorkflow?.definitionChanged).toBe(true);
      await patch({ workerId: worker.id });
    } else if (change === 'project goal ABA') {
      let officeProject = project;
      for (const goal of ['Different overall project goal', project.goal]) {
        const edited = await call<{ project: Project }>(`/api/projects/${project.id}`, 'PATCH', { goal, expectedUpdatedAt: officeProject.updatedAt });
        expect(edited.response.status).toBe(200); officeProject = edited.data.project;
      }
      currentTask = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`)).data.task;
    } else {
      // Same concatenated prompt, different exact fields. Multi-line titles are
      // accepted by the route and task definitions hash them as separate fields.
      await patch({ title: `${task.title}\n\n${task.description}`, description: '' });
    }
    expect(currentTask.buildWorkflow).toMatchObject({ id: workflow.id, definitionChanged: true, resultStatus: 'accepted' });
    const reread = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`)).data.task;
    expect(reread.buildWorkflow?.definitionChanged).toBe(true);
    const preserved = (await call<{ results: ProjectResult[]; feedback: ResultFeedback[] }>(`/api/projects/${project.id}/results`)).data;
    expect(preserved.results).toEqual([reviewed.data.result]); expect(preserved.feedback).toEqual([reviewed.data.feedback]);
    expect(service.start).toHaveBeenCalledTimes(1);
  });

  it.each(['task title', 'project goal'] as const)('does not automatically dispatch a queued workflow after %s ABA edits', async change => {
    const { project, worker } = await setup(true);
    const blockerTask = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data.tasks[0]!;
    const blocker = await start(project.id, blockerTask.id);
    expect(blocker.status).toBe('waiting_approval');
    const targetCreated = await call<{ task: Task }>(`/api/projects/${project.id}/tasks`, 'POST', { title: 'Original queued goal', description: 'Original queued requirements.', workerId: worker.id, requiresApproval: false });
    expect(targetCreated.response.status).toBe(201);
    let task = targetCreated.data.task;
    const queued = await start(project.id, task.id);
    expect(queued).toMatchObject({ status: 'running', phase: 'idle', attempt: 0, runId: null });
    expect(service.start).not.toHaveBeenCalled();
    if (change === 'task title') {
      for (const title of ['Owner changed the queued goal', 'Original queued goal']) {
        const edited = await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`, 'PATCH', { title, expectedUpdatedAt: task.updatedAt });
        expect(edited.response.status).toBe(200); task = edited.data.task;
      }
    } else {
      let officeProject = project;
      for (const goal of ['Different overall queued goal', project.goal]) {
        const edited = await call<{ project: Project }>(`/api/projects/${project.id}`, 'PATCH', { goal, expectedUpdatedAt: officeProject.updatedAt });
        expect(edited.response.status).toBe(200); officeProject = edited.data.project;
      }
    }
    // Stopping the unrelated blocker should free capacity, not restore consent
    // to silently execute a workflow whose saved definition was superseded.
    expect((await call(`/api/desktop/projects/${project.id}/workflows/${blocker.id}/cancel`, 'POST', {})).response.status).toBe(200);
    await tick();
    expect(await current(project.id, queued.id)).toMatchObject({ status: 'blocked', attempt: 0, runId: null });
    expect(service.start).not.toHaveBeenCalled();
  });

  it.each(['unchanged accepted', 'task title ABA', 'project goal ABA'] as const)('gives the actual Manager prompt a separate delivery-definition scope for %s', async change => {
    const { project, worker, task } = await setup(), workflow = await start(project.id, task.id);
    await completeWithChecks(workflow.runId!); await tick(); await settled(project.id, workflow.id, { status: 'ready_for_review' });
    const before = (await call<{ results: ProjectResult[] }>(`/api/projects/${project.id}/results`)).data.results[0]!;
    const reviewed = await call<{ result: ProjectResult; feedback: ResultFeedback }>(`/api/projects/${project.id}/results/${before.id}/feedback`, 'POST', { content: 'Explicit synthetic fixture-owner acceptance of this exact definition.', status: 'accepted', expectedUpdatedAt: before.updatedAt });
    expect(reviewed.response.status).toBe(201);
    if (change === 'task title ABA') {
      let currentTask = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`)).data.task;
      for (const title of ['Different task requested by the fixture owner', task.title]) {
        const edited = await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`, 'PATCH', { title, expectedUpdatedAt: currentTask.updatedAt });
        expect(edited.response.status).toBe(200); currentTask = edited.data.task;
      }
    } else if (change === 'project goal ABA') {
      let currentProject = project;
      for (const goal of ['Different overall project goal', project.goal]) {
        const edited = await call<{ project: Project }>(`/api/projects/${project.id}`, 'PATCH', { goal, expectedUpdatedAt: currentProject.updatedAt });
        expect(edited.response.status).toBe(200); currentProject = edited.data.project;
      }
    }
    const definitionChanged = change !== 'unchanged accepted';
    const taskRead = (await call<{ task: Task }>(`/api/projects/${project.id}/tasks/${task.id}`)).data.task;
    expect(taskRead.buildWorkflow).toMatchObject({ definitionChanged, resultStatus: 'accepted' });
    const detail = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data, manager = detail.workers.find(item => item.isManager)!;
    expect((await call(`/api/projects/${project.id}/workers/${manager.id}`, 'PATCH', { connectionId: worker.connectionId, runtime: 'ollama', model: 'fixture-tools:local', expectedEditRevision: manager.editRevision })).response.status).toBe(200);
    expect((await call(`/api/projects/${project.id}/manager/briefing`, 'POST', { requestId: 'synthetic-manager-definition-scope' })).response.status).toBe(200);
    const input = vi.mocked(service.start).mock.calls.at(-1)![0], heading = input.instructions.indexOf('Current office operational snapshot');
    expect(heading).toBeGreaterThan(0);
    const snapshot = JSON.parse(input.instructions.slice(input.instructions.indexOf('\n', heading) + 1));
    expect(snapshot.desktopBuildDefinitionSummary).toMatchObject({ latestTaskBuildCount: 1, currentDefinitionCount: Number(!definitionChanged), changedDefinitionCount: Number(definitionChanged), definitionReviewRequiredCount: Number(definitionChanged), priorWorkflowCount: 0 });
    expect(snapshot.desktopWorkflowsExcerptFirst12).toEqual([expect.objectContaining({ workflowId: workflow.id, status: 'ready_for_review', resultStatus: 'accepted', definitionChanged, buildDefinitionScope: definitionChanged ? 'changed' : 'current', taskWorkflowScope: 'latest', lastCheck: expect.objectContaining({ passed: true }) })]);
    expect(snapshot.currentResultCounts).toEqual([{ status: 'accepted', count: 1 }]);
    expect(snapshot.resultsMetadataExcerptFirst12).toContainEqual(expect.objectContaining({ resultId: before.id, status: 'accepted', reviewScope: 'current' }));
    expect(snapshot.resultReviewPolicy).toContain('artifact lineage');
    expect(snapshot.desktopBuildDefinitionSummary.policy).toContain('do not fulfill a revised task or project goal');
    const preserved = (await call<{ results: ProjectResult[]; feedback: ResultFeedback[] }>(`/api/projects/${project.id}/results`)).data;
    expect(preserved.results).toEqual([reviewed.data.result]); expect(preserved.feedback).toEqual([reviewed.data.feedback]);
    expect(jobFor(database.sqlite.prepare('SELECT id FROM runs WHERE worker_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1').get(manager.id)!.id as string).scope.workspaceTools).not.toBe(true);
  });
});
