import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { fitManagerSnapshot } from '../../office-api/src/manager.js';
import { openDesktopDatabase } from './database.js';
import { desktopManagerBuildContext } from './manager-build-definitions.js';
import { createDesktopTaskDefinitionRevisions } from './task-definition-revisions.js';
import { createDesktopWorkflows } from './workflows.js';

const databases: ReturnType<typeof openDesktopDatabase>[] = [];
afterEach(() => { for (const database of databases.splice(0)) database.close(); });
const migrations = fileURLToPath(new URL('../../office-api/drizzle/', import.meta.url));
async function fixture() {
  const database = openDesktopDatabase(':memory:', migrations); databases.push(database);
  const sqlite = database.sqlite, ownerId = 'manager-definition-fixture-owner', projectId = randomUUID(), taskId = randomUUID(), workerId = randomUUID();
  sqlite.prepare("INSERT INTO projects(id,owner_id,name) VALUES(?,?,'Synthetic Manager office')").run(projectId, ownerId);
  sqlite.prepare("INSERT INTO workers(id,project_id,name,role) VALUES(?,?,'Synthetic builder','Implementation')").run(workerId, projectId);
  sqlite.prepare("INSERT INTO tasks(id,project_id,worker_id,title,requires_approval) VALUES(?,?,?,'Original goal',0)").run(taskId, projectId, workerId);
  const revisions = createDesktopTaskDefinitionRevisions({ sqlite, ownerId });
  const workflows = createDesktopWorkflows({ sqlite, ownerId, validateScope: async () => ({ definitionHash: 'a'.repeat(64), taskDefinitionRevision: revisions.get(projectId, taskId), projectDefinitionRevision: revisions.getProject(projectId) }), dispatch: async () => ({ runId: randomUUID() }), poll: async () => ({ status: 'running' }), verify: async () => ({ passed: false, scope: 'Synthetic fixture only', detail: 'No actual verification was performed.' }), cancel: async () => {} });
  const input = { projectId, workerId, taskId, goal: 'Original goal' }, workflow = await workflows.create(input);
  const summary = () => desktopManagerBuildContext({ sqlite, ownerId, projectId });
  return { sqlite, ownerId, projectId, taskId, workerId, revisions, workflows, input, workflow, summary };
}

describe('Manager local build definition context (synthetic records)', () => {
  it('matches task/project revisions while leaving unrelated worker profile edits outside delivery scope', async () => {
    const f = await fixture();
    f.sqlite.prepare("UPDATE workers SET name='Renamed synthetic builder',model='another-local-model' WHERE id=?").run(f.workerId);
    expect(f.summary().desktopBuildDefinitionSummary).toMatchObject({ latestTaskBuildCount: 1, currentDefinitionCount: 1, definitionReviewRequiredCount: 0 });
    expect(f.summary().desktopWorkflowsExcerptFirst12[0]).toMatchObject({ taskWorkflowScope: 'latest', buildDefinitionScope: 'current', definitionChanged: false });
    for (const title of ['Changed goal', 'Original goal']) f.sqlite.prepare('UPDATE tasks SET title=? WHERE id=?').run(title, f.taskId);
    expect(f.summary().desktopBuildDefinitionSummary).toMatchObject({ changedDefinitionCount: 1, definitionReviewRequiredCount: 1, currentDefinitionCount: 0 });
    expect(f.summary().desktopWorkflowsExcerptFirst12[0]).toMatchObject({ buildDefinitionScope: 'changed', definitionChanged: true });
  });

  it('reports legacy unknown and deleted unavailable definitions without leaking another owner or office', async () => {
    const f = await fixture();
    f.sqlite.prepare('UPDATE desktop_workflows SET task_definition_revision=NULL WHERE id=?').run(f.workflow.id);
    expect(f.summary().desktopBuildDefinitionSummary).toMatchObject({ unknownDefinitionCount: 1, definitionReviewRequiredCount: 1 });
    expect(f.summary().desktopWorkflowsExcerptFirst12[0]).toMatchObject({ buildDefinitionScope: 'unknown', definitionChanged: true });
    expect(desktopManagerBuildContext({ sqlite: f.sqlite, ownerId: 'foreign-owner', projectId: f.projectId }).desktopWorkflowCount).toBe(0);
    expect(desktopManagerBuildContext({ sqlite: f.sqlite, ownerId: f.ownerId, projectId: randomUUID() }).desktopWorkflowsExcerptFirst12).toEqual([]);
    f.sqlite.prepare('DELETE FROM tasks WHERE id=?').run(f.taskId);
    expect(f.summary().desktopBuildDefinitionSummary).toMatchObject({ unavailableDefinitionCount: 1, unknownDefinitionCount: 0, definitionReviewRequiredCount: 1 });
    expect(f.summary().desktopWorkflowsExcerptFirst12[0]).toMatchObject({ buildDefinitionScope: 'unavailable', definitionChanged: true });
  });

  it('counts beyond the old 200-row list cap and excludes prior attempts from latest-definition attention', async () => {
    const f = await fixture();
    f.sqlite.prepare("UPDATE desktop_workflows SET status='failed',phase='stopped' WHERE id=?").run(f.workflow.id);
    const copy = f.sqlite.prepare(`INSERT INTO desktop_workflows(id,owner_id,project_id,worker_id,task_id,goal,definition_hash,task_definition_revision,project_definition_revision,status,phase,attempt,max_attempts,max_duration_minutes,detail,checks_json,created_at,updated_at)
      SELECT ?,owner_id,project_id,worker_id,task_id,goal,definition_hash,task_definition_revision,project_definition_revision,status,phase,attempt,max_attempts,max_duration_minutes,detail,checks_json,created_at,updated_at FROM desktop_workflows WHERE id=?`);
    for (let index = 0; index < 205; index++) copy.run(randomUUID(), f.workflow.id);
    for (const goal of ['Changed overall goal', '']) f.sqlite.prepare('UPDATE projects SET goal=? WHERE id=?').run(goal, f.projectId);
    const latest = await f.workflows.create(f.input);
    f.sqlite.prepare('UPDATE desktop_workflows SET stop_pending=1 WHERE id=?').run(f.workflow.id);
    const snapshot = f.summary();
    expect(snapshot.desktopWorkflowCount).toBe(207);
    expect(snapshot.desktopBuildDefinitionSummary).toMatchObject({ latestTaskBuildCount: 1, currentDefinitionCount: 1, changedDefinitionCount: 0, definitionReviewRequiredCount: 0, priorWorkflowCount: 206, unconfirmedStopWorkflowCount: 1 });
    expect(snapshot.desktopWorkflowsExcerptFirst12).toHaveLength(12);
    expect(snapshot.desktopWorkflowsExcerptFirst12[0]).toMatchObject({ workflowId: f.workflow.id, stopPending: true, taskWorkflowScope: 'prior', buildDefinitionScope: 'changed' });
    expect(snapshot.desktopWorkflowsExcerptFirst12).toContainEqual(expect.objectContaining({ workflowId: latest.id, taskWorkflowScope: 'latest', buildDefinitionScope: 'current' }));
    const compact = JSON.parse(fitManagerSnapshot(JSON.stringify({ ...snapshot, resultReviewPolicy: 'Other context '.repeat(2_000) }), 1_200));
    expect(compact.desktopBuildDefinitionSummary).toMatchObject({ definitionReviewRequiredCount: 0, unconfirmedStopWorkflowCount: 1 });
  });

  it('retains definition attention flags and counts while trimming large excerpts and compact fallbacks', async () => {
    const f = await fixture();
    f.sqlite.prepare("UPDATE tasks SET title='Changed goal' WHERE id=?").run(f.taskId);
    const context = f.summary(), excerpt = context.desktopWorkflowsExcerptFirst12[0]!;
    const serialized = JSON.stringify({ ...context, pendingApprovalCount: 0, workersNeedingAttentionCount: 0, currentResultCounts: [{ status: 'accepted', count: 1 }], resultReviewPolicy: 'Artifact lineage is separate from current goal fulfillment.', desktopWorkflowsExcerptFirst12: [excerpt, ...Array.from({ length: 50 }, () => ({ ...excerpt, taskWorkflowScope: 'prior', detail: 'Unneeded bounded historical prose. '.repeat(50) }))], rosterExcerptFirst20: Array.from({ length: 20 }, () => ({ name: 'Long unconfigured worker '.repeat(30) })) });
    const fitted = fitManagerSnapshot(serialized, 4_096), snapshot = JSON.parse(fitted);
    expect(fitted.length).toBeLessThanOrEqual(4_096);
    expect(snapshot.desktopBuildDefinitionSummary).toEqual(context.desktopBuildDefinitionSummary);
    expect(snapshot.desktopWorkflowsExcerptFirst12[0]).toMatchObject({ buildDefinitionScope: 'changed', definitionChanged: true, taskWorkflowScope: 'latest' });
    const compact = fitManagerSnapshot(JSON.stringify({ ...JSON.parse(serialized), resultReviewPolicy: 'Other generated context '.repeat(1_000) }), 1_200);
    expect(compact.length).toBeLessThanOrEqual(1_200);
    expect(JSON.parse(compact).desktopBuildDefinitionSummary).toEqual(context.desktopBuildDefinitionSummary);
    expect(JSON.parse(compact).desktopWorkflowCount).toBe(1);
    for (const budget of [800, 512]) {
      const small = fitManagerSnapshot(JSON.stringify({ ...JSON.parse(serialized), pendingApprovalCount: 1, pendingLocalToolCount: 1 }), budget), retained = JSON.parse(small);
      expect(small.length).toBeLessThanOrEqual(budget);
      expect(retained).toMatchObject({ pendingApprovalCount: 1, pendingLocalToolCount: 1, desktopBuildDefinitionSummary: { definitionReviewRequiredCount: 1, unconfirmedStopWorkflowCount: 0 } });
      expect(retained.desktopBuildDefinitionSummary.policy).toContain('Artifact acceptance is separate');
    }
  });
});
