import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { loadDesktopConfiguration } from './config.js';
import { openDesktopDatabase } from './database.js';
import { createPortableBackup, restorePortableBackup } from './portable-backup.js';
import { createDesktopTaskDefinitionRevisions } from './task-definition-revisions.js';
import { createDesktopWorkflows } from './workflows.js';

const migrationsDirectory = fileURLToPath(new URL('../../office-api/drizzle/', import.meta.url));
const roots: string[] = [], databases: ReturnType<typeof openDesktopDatabase>[] = [];
afterEach(() => {
  for (const database of databases.splice(0).reverse()) database.close();
  for (const directory of roots.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('portable backup build delivery semantics (controlled owner and checks)', () => {
  it.each(['failed checks', 'unaccepted review', 'accepted current', 'accepted task changed', 'accepted project goal ABA', 'accepted legacy unknown'] as const)('restores %s to fresh review while preserving historical Results', async outcome => {
    const parent = mkdtempSync(join(tmpdir(), 'office-workflow-backup-')); roots.push(parent);
    const dataDirectory = join(parent, 'source'), config = loadDesktopConfiguration(dataDirectory);
    const database = openDesktopDatabase(join(dataDirectory, 'office.sqlite'), migrationsDirectory); databases.push(database);
    const db = database.sqlite, projectId = randomUUID(), workerId = randomUUID(), taskId = randomUUID(), runId = randomUUID();
    db.prepare("INSERT INTO projects(id,owner_id,name,goal) VALUES(?,?,'Synthetic recovery office','Original project goal')").run(projectId, config.userId);
    db.prepare("INSERT INTO workers(id,project_id,name,role) VALUES(?,?,'Synthetic builder','Implementation')").run(workerId, projectId);
    db.prepare("INSERT INTO tasks(id,project_id,worker_id,title,description,status,requires_approval) VALUES(?,?,?,'Original task goal','Original requirements','done',0)").run(taskId, projectId, workerId);
    // A controlled completed response is not evidence of a successful product.
    db.prepare("INSERT INTO runs(id,project_id,worker_id,task_id,request_id,provider,runtime,model,status,output,finished_at) VALUES(?,?,?,?,?,'ollama','ollama','fixture:local','completed','Explicit synthetic response fixture','2026-11-17T09:00:00.000Z')").run(runId, projectId, workerId, taskId, randomUUID());
    const revisions = createDesktopTaskDefinitionRevisions({ sqlite: db, ownerId: config.userId });
    const workflows = createDesktopWorkflows({
      sqlite: db, ownerId: config.userId,
      validateScope: async () => ({ definitionHash: 'a'.repeat(64), taskDefinitionRevision: revisions.get(projectId, taskId), projectDefinitionRevision: revisions.getProject(projectId) }),
      dispatch: async () => ({ runId }), poll: async () => ({ status: 'completed' }), cancel: async () => {},
      verify: async () => ({ passed: outcome !== 'failed checks', scope: 'Explicit synthetic syntax fixture only', detail: 'Controlled stored verification observation; no live model or browser run is claimed.' }),
    });
    const workflow = await workflows.create({ projectId, workerId, taskId, goal: 'Original task goal\n\nOriginal requirements', maxAttempts: 1 });
    await workflows.start(projectId, workflow.id); await workflows.tick();
    expect((await workflows.get(projectId, workflow.id)).status).toBe(outcome === 'failed checks' ? 'failed' : 'ready_for_review');
    if (outcome !== 'failed checks') {
      db.prepare("INSERT INTO project_results(id,project_id,title,kind,status,content,worker_id,task_id,run_id) VALUES(?,?,'Explicit synthetic recovery artifact','code','ready_for_review','<html><body>Stored fixture artifact</body></html>',?,?,?)").run(runId, projectId, workerId, taskId, runId);
      if (outcome.startsWith('accepted')) {
        // Explicit synthetic fixture-owner acceptance, never a real owner decision.
        db.prepare("UPDATE project_results SET status='accepted' WHERE id=?").run(runId);
        db.prepare("INSERT INTO result_feedback(id,project_id,result_id,content) VALUES(?,?,?,'Explicit synthetic fixture-owner acceptance of the exact saved definition.')").run(randomUUID(), projectId, runId);
      }
    }
    if (outcome === 'accepted legacy unknown') db.prepare('UPDATE desktop_workflows SET task_definition_revision=NULL,project_definition_revision=NULL WHERE id=?').run(workflow.id);
    if (outcome === 'accepted task changed') db.prepare("UPDATE tasks SET title='A different requested product' WHERE id=?").run(taskId);
    if (outcome === 'accepted project goal ABA') for (const goal of ['A different overall goal', 'Original project goal']) db.prepare('UPDATE projects SET goal=? WHERE id=?').run(goal, projectId);
    const originalTask = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId), originalResults = db.prepare('SELECT * FROM project_results').all(), originalFeedback = db.prepare('SELECT * FROM result_feedback').all();
    await workflows.dispose();
    const archivePath = join(parent, 'fixture.aobackup'), destinationDirectory = join(parent, 'restored'), passphrase = 'synthetic recovery fixture passphrase';
    await createPortableBackup({ database: db, dataDirectory, userId: config.userId, passphrase, archivePath });
    await restorePortableBackup({ archivePath, destinationDirectory, migrationsDirectory, passphrase });
    const restored = openDesktopDatabase(join(destinationDirectory, 'office.sqlite'), migrationsDirectory); databases.push(restored);
    expect(restored.sqlite.prepare('SELECT status FROM tasks WHERE id=?').get(taskId)?.status).toBe('failed');
    expect(restored.sqlite.prepare('SELECT * FROM project_results').all()).toEqual(originalResults);
    expect(restored.sqlite.prepare('SELECT * FROM result_feedback').all()).toEqual(originalFeedback);
    expect(restored.sqlite.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'desktop_%definition_revision%' OR name='desktop_workflows'").all()).toEqual([]);
    expect(restored.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // This installation starts with fresh local definition fences. Editing a
    // restored request must not inherit Done from a historical accepted Result.
    const freshRevisions = createDesktopTaskDefinitionRevisions({ sqlite: restored.sqlite, ownerId: config.userId });
    expect(freshRevisions.get(projectId, taskId)).toBe(0);
    expect(freshRevisions.getProject(projectId)).toBe(0);
    restored.sqlite.prepare("UPDATE tasks SET title='New request on the restored computer' WHERE id=?").run(taskId);
    expect(freshRevisions.get(projectId, taskId)).toBe(1);
    expect(restored.sqlite.prepare('SELECT status FROM tasks WHERE id=?').get(taskId)?.status).toBe('failed');
    expect(restored.sqlite.prepare('SELECT * FROM project_results').all()).toEqual(originalResults);
    expect(restored.sqlite.prepare('SELECT * FROM result_feedback').all()).toEqual(originalFeedback);
    expect(db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId)).toEqual(originalTask);
    expect(db.prepare('SELECT * FROM project_results').all()).toEqual(originalResults);
    expect(db.prepare('SELECT id FROM desktop_workflows WHERE id=?').get(workflow.id)?.id).toBe(workflow.id);
  });
});
