import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createTestDatabase } from './d1-adapter.js';

const migrationDirectory = fileURLToPath(new URL('../drizzle/', import.meta.url));
const profileMigration = readFileSync(join(migrationDirectory, '0006_office-profiles.sql'), 'utf8');

function identifier(name: string) {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error('Unexpected test schema identifier.');
  return `"${name}"`;
}

function legacyFixture() {
  const database = createTestDatabase({ migrate: false });
  const { sqlite } = database;
  const run = (statement: string, ...values: SQLInputValue[]) => sqlite.prepare(statement).run(...values);
  const migrations = readdirSync(migrationDirectory).filter((name) => /^000[0-5]_.*\.sql$/.test(name)).sort();
  expect(migrations).toHaveLength(6);
  for (const name of migrations) sqlite.exec(readFileSync(join(migrationDirectory, name), 'utf8'));

  run("INSERT INTO projects(id,owner_id,name,goal) VALUES ('office-a','owner','Existing office','Original project goal'),('office-b','owner','Other office','Independent project goal')");
  run("INSERT INTO provider_connections(id,owner_id,name,provider,encrypted_key,status,models_json) VALUES ('connection','owner','Existing provider','openai','encrypted:v1:legacy-test-ciphertext','connected','[\"original-model\"]')");
  run("INSERT INTO workers(id,project_id,name,role,instructions,connection_id,is_manager,status) VALUES ('manager','office-a','Original manager','Lead','Original manager instructions','connection',1,'working'),('analyst','office-a','Analyst','Analyze','Original analyst instructions','connection',0,'idle'),('other-manager','office-b','Other manager','Lead','Other office instructions','connection',1,'idle')");
  run("INSERT INTO tasks(id,project_id,worker_id,title,description,status) VALUES ('task','office-a','manager','Original task','Original task instructions','running')");
  run("INSERT INTO runs(id,project_id,worker_id,task_id,connection_id,request_id,provider,runtime,model,provider_session_id,cursor,last_polled_at) VALUES ('run','office-a','manager','task','connection','original-request','openai','codex','original-model','provider-session-original','cursor-original','2026-11-10T00:00:00.000Z')");
  run("INSERT INTO messages(id,project_id,worker_id,role,content,run_id) VALUES ('message','office-a','manager','user',?,'run')", 'Original conversation\nתוכן קיים');
  run("INSERT INTO approvals(id,project_id,task_id,worker_id,title,description,proposal_hash) VALUES ('approval','office-a','task','manager','Original proposal','Original proposal details',?)", 'a'.repeat(64));
  run("UPDATE approvals SET status='approved',decided_at='2026-11-10T00:00:00.000Z' WHERE id='approval'");
  run("UPDATE approvals SET consumed_run_id='run' WHERE id='approval'");
  run("INSERT INTO project_memory(project_id,content) VALUES ('office-a','Original shared memory'),('office-b','Other office private memory')");
  run("INSERT INTO files(id,project_id,name,mime_type,content,size) VALUES ('file','office-a','notes.txt','text/plain','hello',5)");
  run("INSERT INTO activity(id,project_id,worker_id,kind,title,detail) VALUES ('activity','office-a','manager','run_started','Original event','Original activity detail')");
  return { ...database, run };
}

function upgrade(sqlite: ReturnType<typeof createTestDatabase>['sqlite']) {
  sqlite.exec('BEGIN');
  try {
    sqlite.exec(profileMigration);
    sqlite.exec('COMMIT');
  } catch (error) {
    sqlite.exec('ROLLBACK');
    throw error;
  }
}

function snapshot(sqlite: ReturnType<typeof createTestDatabase>['sqlite']) {
  const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  return tables.map((table) => {
    const name = String(table.name);
    const columns = sqlite.prepare(`PRAGMA table_info(${identifier(name)})`).all().map((column) => String(column.name));
    return { name, columns, rows: sqlite.prepare(`SELECT * FROM ${identifier(name)} ORDER BY rowid`).all() };
  });
}

function existingTriggers(sqlite: ReturnType<typeof createTestDatabase>['sqlite']) {
  return sqlite.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' ORDER BY name").all();
}

describe('office profile migration upgrades populated databases', () => {
  it('preserves all existing records, ciphertext, context and custom triggers', () => {
    const database = legacyFixture();
    try {
      const { sqlite } = database;
      const before = snapshot(sqlite);
      const triggers = existingTriggers(sqlite);
      expect(before).toHaveLength(10);
      expect(triggers.map((trigger) => trigger.name)).toContain('workers_keep_active_status');
      expect(profileMigration).not.toMatch(/DROP TABLE|foreign_keys\s*=\s*(?:OFF|0)/i);

      upgrade(sqlite);

      for (const table of before) {
        const projection = table.columns.map(identifier).join(', ');
        const rows = sqlite.prepare(`SELECT ${projection} FROM ${identifier(table.name)} ORDER BY rowid`).all();
        expect(rows, `${table.name} records changed during the upgrade`).toStrictEqual(table.rows);
      }
      for (const trigger of triggers) {
        expect(sqlite.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger.name!)).toStrictEqual(trigger);
      }
      expect(sqlite.prepare("SELECT encrypted_key FROM provider_connections WHERE id='connection'").get()?.encrypted_key).toBe('encrypted:v1:legacy-test-ciphertext');
      expect(sqlite.prepare("SELECT content FROM messages WHERE id='message'").get()?.content).toBe('Original conversation\nתוכן קיים');
      expect(sqlite.prepare("SELECT content FROM project_memory WHERE project_id='office-b'").get()?.content).toBe('Other office private memory');
      expect(sqlite.prepare("SELECT consumed_run_id FROM approvals WHERE id='approval'").get()?.consumed_run_id).toBe('run');
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(sqlite.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1);
    } finally { database.close(); }
  });

  it('leaves old profiles unassigned and enforces new field and category bounds', () => {
    const database = legacyFixture();
    try {
      const { sqlite, run } = database;
      upgrade(sqlite);
      expect({ ...sqlite.prepare("SELECT job_title,department,reporting_manager_id,workspace FROM workers WHERE id='manager'").get() }).toEqual({
        job_title: '', department: '', reporting_manager_id: null, workspace: '',
      });
      expect(sqlite.prepare("SELECT categories_json FROM projects WHERE id='office-a'").get()?.categories_json).toBe('[]');
      for (const field of ['job_title', 'department', 'workspace']) {
        expect(() => run(`UPDATE workers SET ${identifier(field)}=? WHERE id='analyst'`, 'x'.repeat(101))).toThrow(/CHECK constraint/);
      }
      run("UPDATE workers SET job_title=?,department=? WHERE id='analyst'", 'x'.repeat(100), 'y'.repeat(100));
      run("UPDATE workers SET workspace='desk-a' WHERE id='manager'");
      expect(() => run("UPDATE workers SET workspace='desk-a' WHERE id='analyst'")).toThrow(/UNIQUE constraint/);
      run("UPDATE workers SET workspace='desk-a' WHERE id='other-manager'");
      run("INSERT INTO workers(id,project_id,name,role) VALUES ('unassigned','office-a','Unassigned','Build')");
      expect(sqlite.prepare("SELECT count(*) AS count FROM workers WHERE project_id='office-a' AND workspace=''").get()?.count).toBe(2);

      for (const invalid of ['not-json', '{}', 'null', '[1,2,3,4,5,6,7,8,9]']) {
        expect(() => run("UPDATE projects SET categories_json=? WHERE id='office-a'", invalid)).toThrow();
      }
      const categories = JSON.stringify(['Engineering', 'Monitoring', 'Backend', 'Frontend', 'QA', 'Security', 'Ops', 'Docs']);
      run("UPDATE projects SET categories_json=? WHERE id='office-a'", categories);
      expect(sqlite.prepare("SELECT categories_json FROM projects WHERE id='office-a'").get()?.categories_json).toBe(categories);
    } finally { database.close(); }
  });

  it('rejects foreign-office managers, self reporting, longer cycles and manager demotion', () => {
    const database = legacyFixture();
    try {
      const { sqlite, run } = database;
      upgrade(sqlite);
      expect(() => run("UPDATE workers SET reporting_manager_id='other-manager' WHERE id='analyst'")).toThrow(/OFFICE_PROFILE_REPORTING_SCOPE/);
      expect(() => run("INSERT INTO workers(id,project_id,name,role,reporting_manager_id) VALUES ('foreign-report','office-a','Foreign report','Build','other-manager')")).toThrow(/OFFICE_PROFILE_REPORTING_SCOPE/);
      expect(() => run("UPDATE workers SET reporting_manager_id='analyst' WHERE id='analyst'")).toThrow(/OFFICE_PROFILE_REPORTING_CYCLE/);
      expect(() => run("INSERT INTO workers(id,project_id,name,role,reporting_manager_id) VALUES ('self','office-a','Self','Build','self')")).toThrow(/OFFICE_PROFILE_REPORTING_CYCLE/);
      run("UPDATE workers SET reporting_manager_id='manager' WHERE id='analyst'");
      run("INSERT INTO workers(id,project_id,name,role,reporting_manager_id) VALUES ('designer','office-a','Designer','Design','analyst')");
      expect(() => run("UPDATE workers SET reporting_manager_id='designer' WHERE id='manager'")).toThrow(/OFFICE_PROFILE_REPORTING_CYCLE/);
      expect(() => run("UPDATE workers SET reporting_manager_id='designer' WHERE id='analyst'")).toThrow(/OFFICE_PROFILE_REPORTING_CYCLE/);
      expect(() => run("UPDATE workers SET is_manager=0 WHERE id='manager'")).toThrow(/OFFICE_PROFILE_MANAGER_REQUIRED/);

      // A manager's own project must not be changed underneath existing reports.
      run("UPDATE workers SET reporting_manager_id=NULL WHERE id='analyst'");
      expect(() => run("UPDATE workers SET project_id='office-b' WHERE id='analyst'")).toThrow(/OFFICE_PROFILE_REPORTING_SCOPE/);
      expect(() => run("DELETE FROM workers WHERE id='analyst'")).toThrow(/FOREIGN KEY constraint/);
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { database.close(); }
  });

  it('retains pre-existing run, approval and transactional credential protections', async () => {
    const database = legacyFixture();
    try {
      const { sqlite, db, run } = database;
      upgrade(sqlite);
      expect(() => run("UPDATE workers SET status='idle' WHERE id='manager'")).toThrow(/OFFICE_CONFLICT_ACTIVE_WORKER/);
      expect(() => run("UPDATE projects SET archived=1 WHERE id='office-a'")).toThrow(/OFFICE_CONFLICT_ACTIVE_OFFICE/);
      expect(() => run("UPDATE tasks SET title='Replaced' WHERE id='task'")).toThrow(/OFFICE_CONFLICT_ACTIVE_TASK/);
      expect(() => run("UPDATE approvals SET consumed_run_id=NULL WHERE id='approval'")).toThrow(/Approval consumption/);
      expect(() => run("UPDATE approvals SET status='rejected' WHERE id='approval'")).toThrow(/Approval decisions are immutable/);
      expect(() => run("INSERT INTO runs(id,project_id,worker_id,task_id,request_id,provider,runtime,model) VALUES ('another-run','office-a','analyst','task','another-request','openai','chat','test')")).toThrow(/UNIQUE constraint/);
      await expect(db.batch([
        db.prepare("UPDATE workers SET connection_id=NULL WHERE connection_id='connection'"),
        db.prepare("DELETE FROM provider_connections WHERE id='connection'"),
      ])).rejects.toThrow(/OFFICE_CONFLICT_ACTIVE_CONNECTION/);
      expect(sqlite.prepare("SELECT connection_id FROM workers WHERE id='manager'").get()?.connection_id).toBe('connection');
      expect(sqlite.prepare("SELECT encrypted_key FROM provider_connections WHERE id='connection'").get()?.encrypted_key).toBe('encrypted:v1:legacy-test-ciphertext');
    } finally { database.close(); }
  });
});
