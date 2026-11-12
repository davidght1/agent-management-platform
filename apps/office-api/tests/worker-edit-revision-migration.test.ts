import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openDesktopDatabase } from '../../desktop/src/database.js';
import { createTestDatabase } from './d1-adapter.js';

const migrations = fileURLToPath(new URL('../drizzle/', import.meta.url));
const revisionMigration = readFileSync(join(migrations, '0010_worker-edit-revision.sql'), 'utf8');
const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
function temporary(prefix: string) { const directory = mkdtempSync(join(tmpdir(), prefix)); directories.push(directory); return directory; }
function oldDatabase() {
  const database = createTestDatabase({ migrate: false });
  for (const filename of readdirSync(migrations).filter(name => /^000\d_.*\.sql$/.test(name)).sort()) database.sqlite.exec(readFileSync(join(migrations, filename), 'utf8'));
  database.sqlite.exec(`
    INSERT INTO projects(id,owner_id,name,goal) VALUES ('office-a','owner','Existing office','Preserve this goal'),('office-b','other-owner','Foreign office','Other goal');
    INSERT INTO provider_connections(id,owner_id,name,provider,encrypted_key,status) VALUES ('connection-a','owner','Fixture connection','openai','OPAQUE ENCRYPTED FIXTURE','connected');
    INSERT INTO workers(id,project_id,name,role,is_manager,workspace,connection_id) VALUES ('worker-a','office-a','Existing manager','Manager',1,'CEO','connection-a'),('worker-a2','office-a','Builder','Builder',0,'A-01',NULL),('worker-b','office-b','Foreign manager','Manager',1,'CEO',NULL);
    INSERT INTO tasks(id,project_id,worker_id,title,description,status) VALUES ('task-a','office-a','worker-a','Existing task','Original task instructions','done');
    INSERT INTO runs(id,project_id,worker_id,task_id,connection_id,request_id,provider,runtime,model,status,output,finished_at) VALUES ('run-a','office-a','worker-a','task-a','connection-a','original-request','openai','chat','fixture-model','completed','Preserved output','2026-11-11T12:00:00.000Z');
    INSERT INTO messages(id,project_id,worker_id,role,content,run_id) VALUES ('message-a','office-a','worker-a','assistant','Preserved conversation','run-a');
    INSERT INTO approvals(id,project_id,task_id,worker_id,title,description,proposal_hash,status) VALUES ('approval-a','office-a','task-a','worker-a','Existing proposal','Original proposal','${'a'.repeat(64)}','pending');
    UPDATE approvals SET status='approved',decided_at='2026-11-11T12:00:00.000Z' WHERE id='approval-a';
    UPDATE approvals SET consumed_run_id='run-a' WHERE id='approval-a';
    INSERT INTO task_run_requests(project_id,request_id,claim_id,task_id,worker_id,input_hash,run_id) VALUES ('office-a','original-request','claim-a','task-a','worker-a','${'b'.repeat(64)}','run-a');
  `);
  return database;
}
function schemaObjects(sqlite: DatabaseSync) { return sqlite.prepare("SELECT type,name FROM sqlite_schema WHERE sql IS NOT NULL AND type IN ('index','trigger','view') ORDER BY type,name").all().map(row => `${row.type}:${row.name}`); }
function revision(sqlite: DatabaseSync, workerId = 'worker-a') { return Number(sqlite.prepare('SELECT edit_revision FROM workers WHERE id=?').get(workerId)?.edit_revision); }

describe('worker edit revision additive migration', () => {
  it('upgrades existing offices in place without changing their records, references or existing guards', () => {
    const database = oldDatabase();
    try {
      const tables = database.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(row => String(row.name));
      const before = new Map(tables.map(name => {
        if (!/^[a-z_]+$/.test(name)) throw new Error('Unexpected fixture table.');
        return [name, database.sqlite.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all()];
      }));
      const guards = schemaObjects(database.sqlite);
      database.sqlite.exec(revisionMigration);
      for (const [table, rows] of before) {
        const after = database.sqlite.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all();
        expect(after).toHaveLength(rows.length);
        for (let index = 0; index < rows.length; index++) for (const key of Object.keys(rows[index]!)) expect(after[index]?.[key], `${table}.${key}`).toEqual(rows[index]?.[key]);
      }
      expect(database.sqlite.prepare('SELECT edit_revision FROM workers').all().every(row => row.edit_revision === 0)).toBe(true);
      expect(schemaObjects(database.sqlite)).toEqual(expect.arrayContaining(guards));
      expect(database.sqlite.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1);
      expect(database.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(() => database.sqlite.prepare("UPDATE approvals SET title='Changed proposal' WHERE id='approval-a'").run()).toThrow(/Approval proposals are immutable/);
    } finally { database.close(); }
  });

  it('increments once for each actual editable definition or profile change and once for a multi-field update', () => {
    const database = oldDatabase();
    try {
      const { sqlite } = database; sqlite.exec(revisionMigration);
      const changes: Array<[string, SQLInputValue]> = [
        ['name', 'Updated manager'], ['role', 'Lead'], ['instructions', 'Updated policy'], ['connection_id', null], ['runtime', 'codex'], ['model', 'new-model'], ['color', '#123456'], ['avatar', 7], ['job_title', 'Delivery lead'], ['department', 'Engineering'], ['reporting_manager_id', 'worker-a2'], ['workspace', 'B-02'],
      ];
      let expected = 0;
      for (const [column, value] of changes) {
        sqlite.prepare(`UPDATE workers SET "${column}"=? WHERE id='worker-a'`).run(value);
        expect(revision(sqlite), column).toBe(++expected);
        sqlite.prepare(`UPDATE workers SET "${column}"=? WHERE id='worker-a'`).run(value);
        expect(revision(sqlite), `${column} no-op`).toBe(expected);
      }
      sqlite.exec("UPDATE workers SET name='Another name',role='Another role',avatar=8 WHERE id='worker-a'");
      expect(revision(sqlite)).toBe(expected + 1);
      expect(() => sqlite.exec("UPDATE workers SET is_manager=0 WHERE id='worker-a'")).toThrow(/OFFICE_PROFILE_MANAGER_REQUIRED/);
      sqlite.exec("INSERT INTO projects(id,owner_id,name) VALUES ('promotion-office','owner','New office'); INSERT INTO workers(id,project_id,name,role) VALUES ('promoted-worker','promotion-office','Future manager','Manager'); UPDATE workers SET is_manager=1 WHERE id='promoted-worker'");
      expect(revision(sqlite, 'promoted-worker')).toBe(1);
      expect(revision(sqlite, 'worker-b')).toBe(0);
    } finally { database.close(); }
  });

  it('ignores automatic runtime/current-task transitions but advances across paused-state changes', () => {
    const database = oldDatabase();
    try {
      const { sqlite } = database; sqlite.exec(revisionMigration);
      for (const status of ['working', 'waiting_approval', 'error', 'idle', 'working']) {
        sqlite.prepare("UPDATE workers SET status=?,current_task=? WHERE id='worker-a'").run(status, `Runtime status ${status}`);
        expect(revision(sqlite), status).toBe(0);
      }
      sqlite.exec("UPDATE workers SET status='paused' WHERE id='worker-a'"); expect(revision(sqlite)).toBe(1);
      sqlite.exec("UPDATE workers SET status='paused',current_task='Still paused' WHERE id='worker-a'"); expect(revision(sqlite)).toBe(1);
      sqlite.exec("UPDATE workers SET status='idle' WHERE id='worker-a'"); expect(revision(sqlite)).toBe(2);
      sqlite.exec("UPDATE workers SET status='working' WHERE id='worker-a'"); expect(revision(sqlite)).toBe(2);
      sqlite.exec("UPDATE workers SET name='Profile change while working',status='error' WHERE id='worker-a'"); expect(revision(sqlite)).toBe(3);
    } finally { database.close(); }
  });

  it('prevents revision resets, skipped values and non-integer writes while allowing a conservative +1', () => {
    const database = oldDatabase();
    try {
      const { sqlite } = database; sqlite.exec(revisionMigration);
      sqlite.exec("UPDATE workers SET edit_revision=edit_revision+1 WHERE id='worker-a'"); expect(revision(sqlite)).toBe(1);
      for (const value of [0, -1, 3, 1.5, 'invalid']) expect(() => sqlite.prepare("UPDATE workers SET edit_revision=? WHERE id='worker-a'").run(value)).toThrow(/OFFICE_WORKER_REVISION_MONOTONIC/);
      expect(revision(sqlite)).toBe(1);
      sqlite.exec("UPDATE workers SET edit_revision=edit_revision WHERE id='worker-a'"); expect(revision(sqlite)).toBe(1);
      for (const value of [-1, 0.5, 'invalid']) expect(() => sqlite.prepare("INSERT INTO workers(id,project_id,name,role,edit_revision) VALUES ('invalid-worker','office-a','Invalid','Invalid',?)").run(value)).toThrow(/CHECK/);
    } finally { database.close(); }
  });

  it('upgrades an older persistent desktop profile without losing native values or resetting data', () => {
    const oldMigrations = temporary('office-old-migrations-'), profile = temporary('office-revision-profile-'), filename = join(profile, 'office.sqlite');
    for (const name of readdirSync(migrations).filter(name => /^000\d_.*\.sql$/.test(name))) copyFileSync(join(migrations, name), join(oldMigrations, name));
    let database = openDesktopDatabase(filename, oldMigrations);
    database.sqlite.exec(`
      INSERT INTO projects(id,owner_id,name) VALUES ('local-office','local-owner','Keep local office');
      INSERT INTO provider_connections(id,owner_id,name,provider,encrypted_key,status) VALUES ('local-connection','local-owner','Local model','ollama','OPAQUE LOCAL FIXTURE','connected');
      INSERT INTO workers(id,project_id,name,role,connection_id,runtime,model) VALUES ('local-worker','local-office','Local builder','Builder','local-connection','ollama','namespace/model:small');
      INSERT INTO tasks(id,project_id,worker_id,title,status) VALUES ('local-task','local-office','local-worker','Keep local task','done');
      INSERT INTO runs(id,project_id,worker_id,task_id,connection_id,request_id,provider,runtime,model,status,output,finished_at) VALUES ('local-run','local-office','local-worker','local-task','local-connection','local-request','ollama','ollama','namespace/model:small','completed','Keep local response','2026-11-11T12:00:00.000Z');
      INSERT INTO task_run_requests(project_id,request_id,claim_id,task_id,worker_id,input_hash,run_id) VALUES ('local-office','local-request','local-claim','local-task','local-worker','${'c'.repeat(64)}','local-run');
    `);
    const oldGuards = schemaObjects(database.sqlite); database.close();
    database = openDesktopDatabase(filename, migrations);
    try {
      expect(database.backupPath).toBeDefined();
      expect(database.sqlite.prepare("SELECT runtime,model,edit_revision FROM workers WHERE id='local-worker'").get()).toMatchObject({ runtime: 'ollama', model: 'namespace/model:small', edit_revision: 0 });
      expect(database.sqlite.prepare("SELECT output FROM runs WHERE id='local-run'").get()?.output).toBe('Keep local response');
      expect(database.sqlite.prepare("SELECT run_id FROM task_run_requests WHERE request_id='local-request'").get()?.run_id).toBe('local-run');
      expect(schemaObjects(database.sqlite)).toEqual(expect.arrayContaining(oldGuards));
      expect(database.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      const backup = new DatabaseSync(database.backupPath!, { readOnly: true });
      try { expect(backup.prepare('PRAGMA table_info(workers)').all().some(column => column.name === 'edit_revision')).toBe(false); expect(backup.prepare("SELECT model FROM workers WHERE id='local-worker'").get()?.model).toBe('namespace/model:small'); }
      finally { backup.close(); }
      database.sqlite.exec("UPDATE workers SET runtime='desktop-codex' WHERE id='local-worker'");
      expect(revision(database.sqlite, 'local-worker')).toBe(1);
    } finally { database.close(); }
    database = openDesktopDatabase(filename, migrations);
    try { expect(database.backupPath).toBeUndefined(); expect(revision(database.sqlite, 'local-worker')).toBe(1); expect(database.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]); }
    finally { database.close(); }
  });
});
