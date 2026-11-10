import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createTestDatabase } from './d1-adapter.js';

const migrationDirectory = fileURLToPath(new URL('../drizzle/', import.meta.url));
const resultMigration = readFileSync(join(migrationDirectory, '0007_office-results.sql'), 'utf8');
const identifier = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error('Unexpected test schema identifier.');
  return `"${name}"`;
};

function existingOffice() {
  const database = createTestDatabase({ migrate: false });
  const { sqlite } = database;
  const run = (statement: string, ...values: SQLInputValue[]) => sqlite.prepare(statement).run(...values);
  const migrations = readdirSync(migrationDirectory).filter(name => /^000[0-6]_.*\.sql$/.test(name)).sort();
  expect(migrations).toHaveLength(7);
  for (const name of migrations) sqlite.exec(readFileSync(join(migrationDirectory, name), 'utf8'));
  run("INSERT INTO projects(id,owner_id,name,goal,categories_json) VALUES ('office-a','owner','Existing office','Original goal','[\"Engineering\"]'),('office-b','owner','Independent office','Other goal','[]')");
  run("INSERT INTO provider_connections(id,owner_id,name,provider,encrypted_key,status,models_json) VALUES ('connection','owner','Existing provider','openai','encrypted:v1:preserved-results-test','connected','[\"original-model\"]')");
  run("INSERT INTO workers(id,project_id,name,role,department,workspace,instructions,connection_id,is_manager,status) VALUES ('manager','office-a','Original manager','Lead','Executive','CEO','Original instructions','connection',1,'working'),('analyst','office-a','Analyst','Analyze','Engineering','A-01','Original analyst instructions','connection',0,'idle'),('other-manager','office-b','Independent manager','Lead','Executive','CEO','Other office instructions','connection',1,'idle')");
  run("UPDATE workers SET reporting_manager_id='manager' WHERE id='analyst'");
  run("INSERT INTO tasks(id,project_id,worker_id,title,description,status) VALUES ('task','office-a','manager','Original task','Original task details','running'),('other-task','office-a','analyst','Different task','Different task details','queued'),('foreign-task','office-b','other-manager','Foreign task','Foreign details','queued')");
  run("INSERT INTO runs(id,project_id,worker_id,task_id,connection_id,request_id,provider,runtime,model,provider_session_id,cursor,last_polled_at) VALUES ('run','office-a','manager','task','connection','original-request','openai','codex','original-model','provider-session-original','cursor-original','2026-11-10T00:00:00.000Z')");
  run("INSERT INTO messages(id,project_id,worker_id,role,content,run_id) VALUES ('message','office-a','manager','user',?,'run')", 'Original conversation\nתוכן קיים');
  run("INSERT INTO approvals(id,project_id,task_id,worker_id,title,description,proposal_hash) VALUES ('approval','office-a','task','manager','Original proposal','Original proposal details',?)", 'a'.repeat(64));
  run("UPDATE approvals SET status='approved',decided_at='2026-11-10T00:00:00.000Z' WHERE id='approval'");
  run("UPDATE approvals SET consumed_run_id='run' WHERE id='approval'");
  run("INSERT INTO project_memory(project_id,content) VALUES ('office-a','Original shared memory'),('office-b','Foreign office memory')");
  run("INSERT INTO files(id,project_id,name,mime_type,content,size) VALUES ('file','office-a','source.txt','text/plain','hello',5),('foreign-file','office-b','private.txt','text/plain','other',5)");
  run("INSERT INTO activity(id,project_id,worker_id,kind,title,detail) VALUES ('activity','office-a','manager','run.requested','Original event','Original metadata')");
  return { ...database, run };
}

function upgrade(sqlite: ReturnType<typeof createTestDatabase>['sqlite']) {
  sqlite.exec('BEGIN');
  try { sqlite.exec(resultMigration); sqlite.exec('COMMIT'); }
  catch (error) { sqlite.exec('ROLLBACK'); throw error; }
}

function snapshot(sqlite: ReturnType<typeof createTestDatabase>['sqlite']) {
  return sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(table => {
    const name = String(table.name);
    const columns = sqlite.prepare(`PRAGMA table_info(${identifier(name)})`).all().map(column => String(column.name));
    return { name, columns, rows: sqlite.prepare(`SELECT * FROM ${identifier(name)} ORDER BY rowid`).all() };
  });
}

function saveResult(run: ReturnType<typeof existingOffice>['run'], id = 'result') {
  run('INSERT INTO project_results(id,project_id,title,kind,status,summary,content,worker_id,task_id,run_id,file_id) VALUES (?,\'office-a\',\'Delivered report\',\'report\',\'ready_for_review\',\'Summary\',\'Adopted content snapshot\',\'manager\',\'task\',\'run\',\'file\')', id);
}

describe('results migration upgrades populated offices', () => {
  it('adds result tables without changing existing records, ciphertext or protections', () => {
    const database = existingOffice();
    try {
      const { sqlite, run } = database;
      const before = snapshot(sqlite);
      const triggers = sqlite.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' ORDER BY name").all();
      expect(before).toHaveLength(10);
      expect(resultMigration).not.toMatch(/DROP TABLE|foreign_keys\s*=\s*(?:OFF|0)/i);
      upgrade(sqlite);
      expect(snapshot(sqlite)).toHaveLength(12);
      for (const table of before) {
        const projection = table.columns.map(identifier).join(',');
        expect(sqlite.prepare(`SELECT ${projection} FROM ${identifier(table.name)} ORDER BY rowid`).all(), `${table.name} data changed`).toStrictEqual(table.rows);
      }
      for (const trigger of triggers) expect(sqlite.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger.name!)).toStrictEqual(trigger);
      expect(sqlite.prepare("SELECT encrypted_key FROM provider_connections WHERE id='connection'").get()?.encrypted_key).toBe('encrypted:v1:preserved-results-test');
      expect(sqlite.prepare("SELECT content FROM messages WHERE id='message'").get()?.content).toBe('Original conversation\nתוכן קיים');
      expect(() => run("UPDATE workers SET status='idle' WHERE id='manager'")).toThrow(/OFFICE_CONFLICT_ACTIVE_WORKER/);
      expect(() => run("UPDATE approvals SET status='rejected' WHERE id='approval'")).toThrow(/Approval decisions are immutable/);
      expect(() => run("UPDATE workers SET is_manager=0 WHERE id='manager'")).toThrow(/OFFICE_PROFILE_MANAGER_REQUIRED/);
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(sqlite.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1);
    } finally { database.close(); }
  });

  it('enforces same-office references and consistent run provenance combinations', () => {
    const database = existingOffice();
    try {
      const { sqlite, run } = database;
      upgrade(sqlite); saveResult(run);
      expect(() => run("INSERT INTO project_results(id,project_id,title,kind,worker_id) VALUES ('foreign-worker','office-a','Invalid','other','other-manager')")).toThrow(/FOREIGN KEY constraint/);
      expect(() => run("INSERT INTO project_results(id,project_id,title,kind,task_id) VALUES ('foreign-task-result','office-a','Invalid','other','foreign-task')")).toThrow(/FOREIGN KEY constraint/);
      expect(() => run("INSERT INTO project_results(id,project_id,title,kind,file_id) VALUES ('foreign-file-result','office-a','Invalid','other','foreign-file')")).toThrow(/FOREIGN KEY constraint/);
      expect(() => run("INSERT INTO project_results(id,project_id,title,kind,run_id,worker_id,task_id) VALUES ('wrong-run-worker','office-a','Invalid','report','run','analyst','task')")).toThrow(/OFFICE_RESULT_RUN_SCOPE/);
      expect(() => run("INSERT INTO project_results(id,project_id,title,kind,run_id,worker_id,task_id) VALUES ('wrong-run-task','office-a','Invalid','report','run','manager','other-task')")).toThrow(/OFFICE_RESULT_RUN_SCOPE/);
      expect(() => run("UPDATE project_results SET task_id='other-task' WHERE id='result'")).toThrow(/OFFICE_RESULT_RUN_SCOPE/);
      expect(() => run("UPDATE project_results SET worker_id='analyst' WHERE id='result'")).toThrow(/OFFICE_RESULT_RUN_SCOPE/);
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { database.close(); }
  });

  it('keeps adopted content and feedback when its original project file is deleted', () => {
    const database = existingOffice();
    try {
      const { sqlite, run } = database;
      upgrade(sqlite); saveResult(run);
      run("INSERT INTO result_feedback(id,project_id,result_id,content) VALUES ('feedback','office-a','result','Please change the title')");
      const before = sqlite.prepare("SELECT content,updated_at FROM project_results WHERE id='result'").get();
      run("DELETE FROM files WHERE id='file'");
      expect({ ...sqlite.prepare("SELECT file_id,content,updated_at FROM project_results WHERE id='result'").get() }).toEqual({ file_id: null, ...before });
      expect(sqlite.prepare("SELECT content FROM result_feedback WHERE id='feedback'").get()?.content).toBe('Please change the title');
      expect(sqlite.prepare("SELECT content FROM files WHERE id='foreign-file'").get()?.content).toBe('other');
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { database.close(); }
  });

  it('scopes feedback to its result and enforces result/status and UTF-8 content bounds', () => {
    const database = existingOffice();
    try {
      const { sqlite, run } = database;
      upgrade(sqlite); saveResult(run);
      expect(() => run("INSERT INTO result_feedback(id,project_id,result_id,content) VALUES ('foreign-feedback','office-b','result','Invalid')")).toThrow(/FOREIGN KEY constraint/);
      expect(() => run("INSERT INTO result_feedback(id,project_id,result_id,content) VALUES ('empty-feedback','office-a','result','')")).toThrow(/CHECK constraint/);
      expect(() => run("INSERT INTO result_feedback(id,project_id,result_id,content) VALUES ('large-feedback','office-a','result',?)", 'א'.repeat(4_001))).toThrow(/CHECK constraint/);
      expect(() => run("UPDATE project_results SET content=? WHERE id='result'", 'א'.repeat(40_001))).toThrow(/CHECK constraint/);
      expect(() => run("UPDATE project_results SET summary=? WHERE id='result'", 'א'.repeat(4_001))).toThrow(/CHECK constraint/);
      expect(() => run("UPDATE project_results SET status='published' WHERE id='result'")).toThrow(/CHECK constraint/);
      expect(() => run("UPDATE project_results SET kind='unknown' WHERE id='result'")).toThrow(/CHECK constraint/);
      expect(() => run("INSERT INTO project_results(id,project_id,title,kind) VALUES ('website-without-url','office-a','Site','website')")).toThrow(/CHECK constraint/);
      run("INSERT INTO project_results(id,project_id,title,kind,url) VALUES ('website','office-a','Site','website','https://example.test')");
      run("UPDATE project_results SET status='accepted' WHERE id='result'");
      expect(sqlite.prepare("SELECT status FROM project_results WHERE id='result'").get()?.status).toBe('accepted');
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { database.close(); }
  });
});
