import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openDesktopDatabase } from './database.js';
import { createDesktopTaskDefinitionRevisions } from './task-definition-revisions.js';

const databases: ReturnType<typeof openDesktopDatabase>[] = [];
afterEach(() => { for (const database of databases.splice(0)) database.close(); });
const migrations = fileURLToPath(new URL('../../office-api/drizzle/', import.meta.url));

function fixture() {
  const database = openDesktopDatabase(':memory:', migrations); databases.push(database);
  const { sqlite } = database, projectId = randomUUID(), foreignProject = randomUUID(), workerId = randomUUID(), taskId = randomUUID();
  sqlite.prepare("INSERT INTO projects(id,owner_id,name) VALUES(?,'fixture-owner','Owned office'),(?,'other-owner','Foreign office')").run(projectId, foreignProject);
  sqlite.prepare("INSERT INTO workers(id,project_id,name,role) VALUES(?,?,'Synthetic builder','Implementation')").run(workerId, projectId);
  sqlite.prepare("INSERT INTO tasks(id,project_id,worker_id,title,description,requires_approval) VALUES(?,?,?,'Original goal','Original requirements',0)").run(taskId, projectId, workerId);
  const revisions = createDesktopTaskDefinitionRevisions({ sqlite, ownerId: 'fixture-owner' });
  return { sqlite, database, projectId, foreignProject, workerId, taskId, revisions };
}

describe('local monotonic task execution definitions', () => {
  it('detects project goal ABA while excluding unrelated office settings and runtime changes', () => {
    const f = fixture();
    expect(f.revisions.getProject(f.projectId)).toBe(0);
    f.sqlite.prepare("UPDATE projects SET name='Renamed office',theme='violet',description='Cosmetic settings',updated_at=? WHERE id=?").run(new Date().toISOString(), f.projectId);
    expect(f.revisions.getProject(f.projectId)).toBe(0);
    f.sqlite.prepare('UPDATE projects SET goal=goal WHERE id=?').run(f.projectId);
    expect(f.revisions.getProject(f.projectId)).toBe(0);
    for (const goal of ['Different project goal', '']) f.sqlite.prepare('UPDATE projects SET goal=? WHERE id=?').run(goal, f.projectId);
    expect(f.revisions.getProject(f.projectId)).toBe(2);
    expect(createDesktopTaskDefinitionRevisions({ sqlite: f.sqlite, ownerId: 'fixture-owner' }).getProject(f.projectId)).toBe(2);
    expect(() => f.revisions.getProject(f.foreignProject)).toThrow('Task not found');
    const freshProject = randomUUID();
    f.sqlite.prepare("INSERT INTO projects(id,owner_id,name) VALUES(?,'fixture-owner','New project')").run(freshProject);
    expect(f.revisions.getProject(freshProject)).toBe(0);
    f.sqlite.exec('BEGIN');
    f.sqlite.prepare("UPDATE projects SET goal='Rolled back goal' WHERE id=?").run(f.projectId);
    expect(f.revisions.getProject(f.projectId)).toBe(3);
    f.sqlite.exec('ROLLBACK');
    expect(f.revisions.getProject(f.projectId)).toBe(2);
    f.sqlite.prepare('DELETE FROM projects WHERE id=?').run(freshProject);
    expect(() => f.revisions.getProject(freshProject)).toThrow('Task not found');
    expect(f.sqlite.prepare('SELECT 1 FROM desktop_project_definition_revisions WHERE project_id=?').get(freshProject)).toBeUndefined();
  });

  it('detects task definition ABA edits while excluding runtime status, timestamps and true no-ops', () => {
    const f = fixture();
    expect(f.revisions.get(f.projectId, f.taskId)).toBe(0);
    for (const status of ['needs_approval', 'queued', 'running', 'done', 'failed']) {
      f.sqlite.prepare('UPDATE tasks SET status=?,updated_at=? WHERE id=?').run(status, new Date().toISOString(), f.taskId);
      expect(f.revisions.get(f.projectId, f.taskId)).toBe(0);
    }
    f.sqlite.prepare('UPDATE tasks SET title=title,description=description,worker_id=worker_id,requires_approval=requires_approval WHERE id=?').run(f.taskId);
    expect(f.revisions.get(f.projectId, f.taskId)).toBe(0);
    for (const title of ['Different goal', 'Original goal']) f.sqlite.prepare('UPDATE tasks SET title=? WHERE id=?').run(title, f.taskId);
    expect(f.revisions.get(f.projectId, f.taskId)).toBe(2);
    for (const description of ['Different requirements', 'Original requirements']) f.sqlite.prepare('UPDATE tasks SET description=? WHERE id=?').run(description, f.taskId);
    expect(f.revisions.get(f.projectId, f.taskId)).toBe(4);
    for (const worker of [null, f.workerId]) f.sqlite.prepare('UPDATE tasks SET worker_id=? WHERE id=?').run(worker, f.taskId);
    expect(f.revisions.get(f.projectId, f.taskId)).toBe(6);
    for (const requiresApproval of [1, 0]) f.sqlite.prepare('UPDATE tasks SET requires_approval=? WHERE id=?').run(requiresApproval, f.taskId);
    expect(f.revisions.get(f.projectId, f.taskId)).toBe(8);
    f.sqlite.prepare("UPDATE tasks SET title='One atomic edit',description='Both fields' WHERE id=?").run(f.taskId);
    expect(f.revisions.get(f.projectId, f.taskId)).toBe(9);
  });

  it('tracks newly created tasks and refuses wrong-project or wrong-owner revision reads', () => {
    const f = fixture(), freshTask = randomUUID(), foreignTask = randomUUID();
    f.sqlite.prepare("INSERT INTO tasks(id,project_id,title) VALUES(?,?,'Fresh task'),(?,?,'Foreign task')").run(freshTask, f.projectId, foreignTask, f.foreignProject);
    expect(f.revisions.get(f.projectId, freshTask)).toBe(0);
    expect(() => f.revisions.get(f.foreignProject, freshTask)).toThrow('Task not found');
    expect(() => f.revisions.get(f.foreignProject, foreignTask)).toThrow('Task not found');
    const foreign = createDesktopTaskDefinitionRevisions({ sqlite: f.sqlite, ownerId: 'other-owner' });
    expect(foreign.get(f.foreignProject, foreignTask)).toBe(0);
    expect(() => foreign.get(f.projectId, f.taskId)).toThrow('Task not found');
    f.sqlite.prepare('DELETE FROM tasks WHERE id=?').run(freshTask);
    expect(() => f.revisions.get(f.projectId, freshTask)).toThrow('Task not found');
    expect(f.sqlite.prepare('SELECT 1 FROM desktop_task_definition_revisions WHERE task_id=?').get(freshTask)).toBeUndefined();
    f.sqlite.prepare('DELETE FROM projects WHERE id=?').run(f.foreignProject);
    expect(f.sqlite.prepare('SELECT 1 FROM desktop_task_definition_revisions WHERE project_id=?').get(f.foreignProject)).toBeUndefined();
    expect(f.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('keeps revisions atomic with the task edit and preserves them on service reconstruction', () => {
    const f = fixture();
    f.sqlite.prepare("UPDATE tasks SET title='Saved goal' WHERE id=?").run(f.taskId);
    expect(createDesktopTaskDefinitionRevisions({ sqlite: f.sqlite, ownerId: 'fixture-owner' }).get(f.projectId, f.taskId)).toBe(1);
    f.sqlite.exec('BEGIN');
    f.sqlite.prepare("UPDATE tasks SET title='Rolled back goal' WHERE id=?").run(f.taskId);
    expect(f.revisions.get(f.projectId, f.taskId)).toBe(2);
    f.sqlite.exec('ROLLBACK');
    expect(f.revisions.get(f.projectId, f.taskId)).toBe(1);
    expect(f.sqlite.prepare('SELECT title FROM tasks WHERE id=?').get(f.taskId)?.title).toBe('Saved goal');
    expect(() => f.sqlite.prepare('UPDATE tasks SET worker_id=? WHERE id=?').run(randomUUID(), f.taskId)).toThrow(/FOREIGN KEY/);
    expect(f.revisions.get(f.projectId, f.taskId)).toBe(1);
    expect(f.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });
});
