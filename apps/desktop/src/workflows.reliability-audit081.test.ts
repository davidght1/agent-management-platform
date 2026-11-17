import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDesktopWorkflows, DesktopWorkflowError, type DesktopWorkflowCheck, type DesktopWorkflowOptions, type DesktopWorkflowScope } from './workflows.js';

const databases: DatabaseSync[] = [];
afterEach(() => { for (const database of databases.splice(0)) database.close(); });
const definition = 'a'.repeat(64);
const passedCheck: DesktopWorkflowCheck = { passed: true, scope: 'fixture HTML syntax only', detail: 'Controlled verification fixture: syntax accepted. Browser behavior has not been tested.', sourceHash: 'b'.repeat(64), artifact: 'index.html' };

function fixture(overrides: Partial<DesktopWorkflowOptions> = {}) {
  const sqlite = overrides.sqlite ?? new DatabaseSync(':memory:');
  if (!overrides.sqlite) databases.push(sqlite);
  const scope = { projectId: randomUUID(), workerId: randomUUID(), taskId: randomUUID() };
  const scopes = new Map<string, DesktopWorkflowScope>([[scope.taskId, scope]]);
  const state = { time: Date.parse('2026-11-16T12:00:00.000Z'), definition, outcome: 'run' as 'run' | 'approval', check: passedCheck, allowed: true, runStatus: 'running' as 'running' | 'completed' | 'failed' | 'cancelled' };
  const validateScope = vi.fn(async (input: DesktopWorkflowScope) => {
    const owned = scopes.get(input.taskId);
    if (!state.allowed || !owned || owned.projectId !== input.projectId || owned.workerId !== input.workerId) throw new DesktopWorkflowError('not_found', 'Scoped task not found.', 404);
    return { definitionHash: state.definition };
  });
  const dispatch = vi.fn(async (input: Parameters<DesktopWorkflowOptions['dispatch']>[0]) => { void input; return state.outcome === 'approval' ? { approvalId: randomUUID() } : { runId: randomUUID() }; });
  const poll = vi.fn(async (runId: string) => { void runId; return { status: state.runStatus, output: 'Controlled response fixture, not a real model.' }; });
  const verify = vi.fn(async (input: Parameters<DesktopWorkflowOptions['verify']>[0]) => { void input; return state.check; });
  const cancel = vi.fn(async (runId: string) => { void runId; });
  const options: DesktopWorkflowOptions = { sqlite, ownerId: 'owner-a', validateScope, dispatch, poll, verify, cancel, now: () => state.time, ...overrides };
  const workflows = createDesktopWorkflows(options);
  const create = (extra: Partial<Parameters<typeof workflows.create>[0]> = {}) => workflows.create({ ...scope, goal: 'Create a usable task board and check the saved artifact.', ...extra });
  return { sqlite, scope, scopes, state, options, workflows, create, validateScope, dispatch, poll, verify, cancel };
}

describe('workflow scheduler reliability audit (synthetic dispatch only)', () => {
  it('does not let twenty future approvals starve an already completed run', async () => {
    const f = fixture();
    f.state.outcome = 'approval';
    for (let n = 0; n < 20; n++) {
      const scope = { projectId: randomUUID(), workerId: randomUUID(), taskId: randomUUID() };
      f.scopes.set(scope.taskId, scope);
      const approval = await f.create({ ...scope, maxDurationMinutes: 30 });
      expect((await f.workflows.start(scope.projectId, approval.id)).status).toBe('waiting_approval');
      f.state.time += 10;
    }
    f.state.outcome = 'run';
    const target = await f.create({ maxDurationMinutes: 1 });
    expect((await f.workflows.start(f.scope.projectId, target.id)).phase).toBe('generating');
    f.state.runStatus = 'completed';
    await f.workflows.tick(); await f.workflows.tick(); await f.workflows.tick();
    expect(await f.workflows.get(f.scope.projectId, target.id)).toMatchObject({ status: 'ready_for_review' });
    expect(f.poll).toHaveBeenCalledTimes(1); expect(f.verify).toHaveBeenCalledTimes(1);
  });

  it.each(['taskDefinitionRevision', 'projectDefinitionRevision'] as const)('captures private %s and blocks ABA even when the definition hash returns to the same value', async field => {
    let revision = 0;
    const f = fixture({ validateScope: async () => ({ definitionHash: definition, taskDefinitionRevision: 0, projectDefinitionRevision: 0, [field]: revision }) });
    const created = await f.create();
    expect(created).not.toHaveProperty('taskDefinitionRevision'); expect(created).not.toHaveProperty('projectDefinitionRevision');
    expect(f.sqlite.prepare('SELECT task_definition_revision,project_definition_revision FROM desktop_workflows WHERE id=?').get(created.id)).toMatchObject({ task_definition_revision: 0, project_definition_revision: 0 });
    revision = 2;
    await expect(f.workflows.start(f.scope.projectId, created.id)).rejects.toMatchObject({ code: 'workflow_definition_changed' });
    expect(await f.workflows.get(f.scope.projectId, created.id)).toMatchObject({ status: 'blocked', attempt: 0 });
    expect(f.dispatch).not.toHaveBeenCalled();
  });

  it.each(['taskDefinitionRevision', 'projectDefinitionRevision'] as const)('treats legacy workflows without %s as requiring fresh review', async field => {
    const f = fixture(), created = await f.create();
    expect(f.sqlite.prepare('SELECT task_definition_revision FROM desktop_workflows WHERE id=?').get(created.id)?.task_definition_revision).toBeNull();
    const revised = createDesktopWorkflows({ ...f.options, validateScope: async () => ({ definitionHash: definition, [field]: 0 }) });
    await expect(revised.start(f.scope.projectId, created.id)).rejects.toMatchObject({ code: 'workflow_definition_changed' });
    expect(f.dispatch).not.toHaveBeenCalled();
  });

  it('still expires due approvals without submitting inference', async () => {
    const f = fixture(); f.state.outcome = 'approval';
    const created = await f.create({ maxDurationMinutes: 1 });
    expect((await f.workflows.start(f.scope.projectId, created.id)).status).toBe('waiting_approval');
    f.state.time += 60_001;
    await f.workflows.tick();
    expect(await f.workflows.get(f.scope.projectId, created.id)).toMatchObject({ status: 'failed', attempt: 1 });
    expect(f.dispatch).toHaveBeenCalledTimes(1); expect(f.poll).not.toHaveBeenCalled();
  });

  it('upgrades an existing v0.8 workflow table without discarding its history or dispatching unknown definitions', async () => {
    const f = fixture(), created = await f.create();
    f.sqlite.exec('ALTER TABLE desktop_workflows DROP COLUMN task_definition_revision; ALTER TABLE desktop_workflows DROP COLUMN project_definition_revision;');
    const upgraded = createDesktopWorkflows({ ...f.options, validateScope: async () => ({ definitionHash: definition, taskDefinitionRevision: 0, projectDefinitionRevision: 0 }) });
    expect(await upgraded.get(f.scope.projectId, created.id)).toMatchObject({ id: created.id, status: 'idle', attempt: 0 });
    const restored = f.sqlite.prepare('SELECT task_definition_revision,project_definition_revision FROM desktop_workflows WHERE id=?').get(created.id);
    expect(restored).toMatchObject({ task_definition_revision: null, project_definition_revision: null });
    await expect(upgraded.continue(f.scope.projectId, created.id)).rejects.toMatchObject({ code: 'workflow_definition_changed' });
    expect(f.dispatch).not.toHaveBeenCalled();
  });
});
