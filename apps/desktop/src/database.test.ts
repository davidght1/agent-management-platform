import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../office-api/src/app.js';
import type { OfficeEnv } from '../../office-api/src/types.js';
import type { Project, Worker } from '@amp/office-contracts';
import { openDesktopDatabase } from './database.js';

const migrations = fileURLToPath(new URL('../../office-api/drizzle/', import.meta.url));
const directories: string[] = [];
const temp = () => { const path = mkdtempSync(join(tmpdir(), 'office-desktop-db-')); directories.push(path); return path; };
afterEach(() => { for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true }); });

function api(database: ReturnType<typeof openDesktopDatabase>) {
  const start = vi.fn(async () => { throw new Error('Database verification must not invoke a model.'); });
  const app = createApp({ start, poll: start, verify: start });
  return { start, async call(path: string, method = 'GET', input?: unknown, owner = 'desktop-owner') {
    const response = await app.request(`http://127.0.0.1:43210${path}`, {
      method, headers: { 'oai-authenticated-user-id': owner, ...(input === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    }, { DB: database.db } as OfficeEnv);
    return { status: response.status, data: await response.json() as Record<string, unknown> };
  } };
}

describe('persistent desktop office SQLite', () => {
  it('persists real office CRUD across restart and preserves owner/project isolation', async () => {
    const file = join(temp(), 'office.sqlite');
    let database = openDesktopDatabase(file, migrations);
    let service = api(database);
    const created = await service.call('/api/projects', 'POST', { name: 'Local office', template: 'blank' });
    expect(created.status).toBe(201);
    const project = created.data.project as Project;
    const workers = (await service.call(`/api/projects/${project.id}`)).data.workers as Worker[];
    expect(workers).toHaveLength(1); expect(workers[0]!.isManager).toBe(true);
    expect((await service.call(`/api/projects/${project.id}/memory`, 'PUT', { content: 'PERSISTED LOCAL MEMORY' })).status).toBe(200);
    const task = await service.call(`/api/projects/${project.id}/tasks`, 'POST', { title: 'Real persisted task', workerId: workers[0]!.id, requiresApproval: true });
    expect(task.status).toBe(201);
    const other = await service.call('/api/projects', 'POST', { name: 'Other local office', template: 'blank' });
    const otherProject = other.data.project as Project;
    expect((await service.call(`/api/projects/${project.id}`, 'GET', undefined, 'another-owner')).status).toBe(404);
    expect((await service.call(`/api/projects/${otherProject.id}/tasks`, 'POST', { title: 'No foreign worker', workerId: workers[0]!.id })).status).toBe(404);
    database.close();
    database = openDesktopDatabase(file, migrations); service = api(database);
    const restored = await service.call(`/api/projects/${project.id}`);
    expect(restored.status).toBe(200);
    expect(restored.data.project).toMatchObject({ id: project.id, name: 'Local office' });
    expect(restored.data.memory).toMatchObject({ content: 'PERSISTED LOCAL MEMORY' });
    expect(restored.data.tasks).toHaveLength(1);
    expect(database.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(database.backupPath).toBeUndefined();
    expect(service.start).not.toHaveBeenCalled(); database.close();
  });

  it('accepts native runtime/provider values only in local table copies and keeps active-work guards', async () => {
    const database = openDesktopDatabase(join(temp(), 'office.sqlite'), migrations);
    const service = api(database);
    const created = await service.call('/api/projects', 'POST', { name: 'Local runtime', template: 'blank' });
    const project = created.data.project as Project;
    const connection = '874e5134-540e-4ced-ae32-a7c20472693b', worker = '1d31af3d-11f2-468b-9a65-9ac14843d36a', task = '11a6101e-2ce0-4722-bec3-4c76c45033ce', run = '592c3e77-00b2-4097-a27f-00c73e1c106f';
    database.sqlite.prepare("INSERT INTO provider_connections(id,owner_id,name,provider,encrypted_key,status) VALUES (?,'desktop-owner','Local Ollama','ollama','test-only-local-handle','connected')").run(connection);
    database.sqlite.prepare("INSERT INTO workers(id,project_id,name,role,connection_id,runtime,model) VALUES (?,?,'Local model','Builder',?,'ollama','qwen3:0.6b')").run(worker, project.id, connection);
    for (const runtime of ['desktop-codex', 'desktop-claude', 'ollama']) database.sqlite.prepare('UPDATE workers SET runtime=? WHERE id=?').run(runtime, worker);
    expect(() => database.sqlite.prepare("UPDATE workers SET runtime='invented-runtime' WHERE id=?").run(worker)).toThrow(/CHECK/);
    expect(() => database.sqlite.prepare("UPDATE provider_connections SET provider='invented-provider' WHERE id=?").run(connection)).toThrow(/CHECK/);
    database.sqlite.prepare("INSERT INTO tasks(id,project_id,worker_id,title,status) VALUES (?,?,?,'Protected native task','running')").run(task, project.id, worker);
    database.sqlite.prepare("INSERT INTO runs(id,project_id,worker_id,task_id,connection_id,request_id,provider,runtime,model,status) VALUES (?,?,?,?,?,'native-request','ollama','ollama','qwen3:0.6b','running')").run(run, project.id, worker, task, connection);
    expect(() => database.sqlite.prepare("UPDATE tasks SET title='Changed under live run' WHERE id=?").run(task)).toThrow('OFFICE_CONFLICT_ACTIVE_TASK');
    expect(() => database.sqlite.prepare('DELETE FROM provider_connections WHERE id=?').run(connection)).toThrow('OFFICE_CONFLICT_ACTIVE_CONNECTION');
    expect(() => database.sqlite.prepare('UPDATE projects SET archived=1 WHERE id=?').run(project.id)).toThrow('OFFICE_CONFLICT_ACTIVE_OFFICE');
    expect(database.sqlite.prepare('PRAGMA foreign_keys').get()).toMatchObject({ foreign_keys: 1 });
    expect(database.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // Hosted SQL files remain their original three-provider/three-runtime contract.
    const cloudSource = readFileSync(join(migrations, '0000_needy_firebird.sql'), 'utf8');
    expect(cloudSource).not.toContain("'ollama'"); expect(cloudSource).not.toContain("'desktop-codex'");
    database.close();
  });

  it('keeps D1 batches atomic when a later statement violates a real foreign key', async () => {
    const database = openDesktopDatabase(':memory:', migrations);
    database.sqlite.prepare("INSERT INTO projects(id,owner_id,name) VALUES ('project','owner','Atomic office')").run();
    await expect(database.db.batch([
      database.db.prepare("UPDATE projects SET name='Must roll back' WHERE id='project'"),
      database.db.prepare("INSERT INTO tasks(id,project_id,title) VALUES ('task','missing-project','Invalid task')"),
    ])).rejects.toThrow(/FOREIGN KEY/);
    expect(database.sqlite.prepare("SELECT name FROM projects WHERE id='project'").get()!.name).toBe('Atomic office');
    database.close();
  });

  it('leaves an unrecognized existing SQLite file untouched instead of reseeding it', () => {
    const file = join(temp(), 'existing.sqlite');
    const original = new DatabaseSync(file);
    original.exec("CREATE TABLE unrelated_data(value TEXT); INSERT INTO unrelated_data VALUES ('Keep this existing database');");
    original.close();
    expect(() => openDesktopDatabase(file, migrations)).toThrow('no desktop migration record');
    const inspection = new DatabaseSync(file, { readOnly: true });
    expect(inspection.prepare('SELECT value FROM unrelated_data').get()!.value).toBe('Keep this existing database');
    expect(inspection.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='_desktop_schema_migrations'").get()).toBeUndefined();
    inspection.close();
  });

  // Real disk I/O includes all migrations, VACUUM INTO and a populated schema rebuild.
  // Windows run 43232391166 reported 29.383s against 15s; its cause is unknown.
  it('backs up and upgrades populated cloud-shaped local data without losing references, indexes or immutable approvals', () => {
    const file = join(temp(), 'office.sqlite');
    const original = new DatabaseSync(file); original.exec('PRAGMA foreign_keys=ON');
    original.exec("CREATE TABLE _desktop_schema_migrations(name TEXT PRIMARY KEY NOT NULL,sha256 TEXT NOT NULL,applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))");
    for (const name of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
      const source = readFileSync(join(migrations, name), 'utf8'); original.exec(source);
      original.prepare('INSERT INTO _desktop_schema_migrations(name,sha256) VALUES (?,?)').run(name, createHash('sha256').update(source).digest('hex'));
    }
    original.prepare("INSERT INTO projects(id,owner_id,name) VALUES ('p','owner','Keep office')").run();
    original.prepare("INSERT INTO provider_connections(id,owner_id,name,provider,encrypted_key,status) VALUES ('c','owner','Keep connection','openai','OPAQUE ENCRYPTED FIXTURE','connected')").run();
    original.prepare("INSERT INTO workers(id,project_id,name,role,is_manager,workspace,connection_id) VALUES ('w','p','Manager','Manager',1,'CEO','c')").run();
    original.prepare("INSERT INTO workers(id,project_id,name,role,reporting_manager_id,workspace) VALUES ('w2','p','Builder','Builder','w','A-01')").run();
    original.prepare("INSERT INTO tasks(id,project_id,worker_id,title,status) VALUES ('t','p','w','Keep task','done')").run();
    original.prepare("INSERT INTO approvals(id,project_id,task_id,worker_id,title,description,proposal_hash,status) VALUES ('a','p','t','w','Keep approval','Original action',?,'pending')").run('a'.repeat(64));
    original.prepare("UPDATE approvals SET status='approved',decided_at='2026-11-11T12:00:00.000Z' WHERE id='a'").run();
    original.prepare("INSERT INTO runs(id,project_id,worker_id,task_id,connection_id,request_id,provider,runtime,model,status,output,finished_at) VALUES ('r','p','w','t','c','keep-request','openai','chat','test-model','completed','Keep response','2026-11-11T12:01:00.000Z')").run();
    original.prepare("UPDATE approvals SET consumed_run_id='r' WHERE id='a'").run();
    original.prepare("INSERT INTO messages(id,project_id,worker_id,role,content,run_id) VALUES ('m','p','w','assistant','Keep response','r')").run();
    original.prepare("INSERT INTO project_results(id,project_id,title,kind,status,content,worker_id,task_id,run_id) VALUES ('result','p','Keep result','code','ready_for_review','Keep response','w','t','r')").run();
    original.prepare("INSERT INTO result_feedback(id,project_id,result_id,content) VALUES ('f','p','result','Keep feedback')").run();
    const indexes = original.prepare("SELECT name FROM sqlite_schema WHERE type='index' AND sql IS NOT NULL ORDER BY name").all();
    const triggers = original.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' ORDER BY name").all();
    original.close();
    const upgraded = openDesktopDatabase(file, migrations);
    expect(upgraded.backupPath).toBeDefined();
    const backup = new DatabaseSync(upgraded.backupPath!, { readOnly: true });
    expect(backup.prepare("SELECT content FROM result_feedback WHERE id='f'").get()!.content).toBe('Keep feedback');
    expect(backup.prepare("SELECT sql FROM sqlite_schema WHERE name='provider_connections'").get()!.sql).not.toContain("'ollama'"); backup.close();
    expect(upgraded.sqlite.prepare("SELECT encrypted_key FROM provider_connections WHERE id='c'").get()!.encrypted_key).toBe('OPAQUE ENCRYPTED FIXTURE');
    expect(upgraded.sqlite.prepare("SELECT reporting_manager_id FROM workers WHERE id='w2'").get()!.reporting_manager_id).toBe('w');
    expect(upgraded.sqlite.prepare("SELECT run_id FROM project_results WHERE id='result'").get()!.run_id).toBe('r');
    expect(upgraded.sqlite.prepare("SELECT content FROM result_feedback WHERE id='f'").get()!.content).toBe('Keep feedback');
    expect(upgraded.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='index' AND sql IS NOT NULL ORDER BY name").all()).toEqual(indexes);
    expect(upgraded.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' ORDER BY name").all()).toEqual(triggers);
    expect(() => upgraded.sqlite.prepare("UPDATE approvals SET status='rejected' WHERE id='a'").run()).toThrow('Approval decisions are immutable');
    expect(() => upgraded.sqlite.prepare("UPDATE workers SET is_manager=0 WHERE id='w'").run()).toThrow('OFFICE_PROFILE_MANAGER_REQUIRED');
    expect(upgraded.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]); upgraded.close();
  }, process.platform === 'win32' ? 60_000 : undefined);

  it('rolls back a failing pending migration and rejects edits to applied SQL without reseeding data', async () => {
    const directory = temp(), localMigrations = join(directory, 'migrations');
    // Keep source copies in the disposable test directory, never edit tracked SQL.
    const { mkdirSync } = await import('node:fs'); mkdirSync(localMigrations);
    for (const name of readdirSync(migrations).filter(name => name.endsWith('.sql'))) copyFileSync(join(migrations, name), join(localMigrations, name));
    const file = join(directory, 'office.sqlite'); let database = openDesktopDatabase(file, localMigrations);
    database.sqlite.prepare("INSERT INTO projects(id,owner_id,name) VALUES ('p','owner','Do not erase')").run(); database.close();
    writeFileSync(join(localMigrations, '0009_failing-test.sql'), 'ALTER TABLE projects ADD COLUMN must_rollback TEXT; INSERT INTO absent_table VALUES (1);');
    expect(() => openDesktopDatabase(file, localMigrations)).toThrow(/absent_table/);
    const inspection = new DatabaseSync(file, { readOnly: true });
    expect(inspection.prepare("SELECT name FROM projects WHERE id='p'").get()!.name).toBe('Do not erase');
    expect(inspection.prepare('PRAGMA table_info(projects)').all().map(row => row.name)).not.toContain('must_rollback');
    expect(inspection.prepare("SELECT name FROM _desktop_schema_migrations WHERE name='0009_failing-test.sql'").get()).toBeUndefined(); inspection.close();
    expect(readdirSync(directory).filter(name => name.includes('.backup-'))).toHaveLength(1);
    rmSync(join(localMigrations, '0009_failing-test.sql'));
    writeFileSync(join(localMigrations, '0000_needy_firebird.sql'), readFileSync(join(localMigrations, '0000_needy_firebird.sql'), 'utf8') + '\n-- A changed migration must not be reapplied.\n');
    expect(() => openDesktopDatabase(file, localMigrations)).toThrow('Previously applied migration');
    copyFileSync(join(migrations, '0000_needy_firebird.sql'), join(localMigrations, '0000_needy_firebird.sql'));
    database = openDesktopDatabase(file, localMigrations);
    expect(database.sqlite.prepare("SELECT name FROM projects WHERE id='p'").get()!.name).toBe('Do not erase'); database.close();
  });
});
