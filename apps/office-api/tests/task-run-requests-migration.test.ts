import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createTestDatabase } from './d1-adapter.js';

const directory = fileURLToPath(new URL('../drizzle/', import.meta.url));
const migration = readFileSync(join(directory, '0009_task-run-requests.sql'), 'utf8');
function existingDatabase() {
  const database = createTestDatabase({ migrate: false });
  for (const filename of readdirSync(directory).filter(name => /^000[0-8]_.*\.sql$/.test(name)).sort()) database.sqlite.exec(readFileSync(join(directory, filename), 'utf8'));
  database.sqlite.exec(`
    INSERT INTO projects(id,owner_id,name) VALUES ('office-a','owner-a','Existing office'),('office-b','owner-b','Other office');
    INSERT INTO workers(id,project_id,name,role,is_manager) VALUES ('worker-a','office-a','Existing manager','Manager',1),('worker-b','office-b','Other manager','Manager',1);
    INSERT INTO tasks(id,project_id,worker_id,title,description,status) VALUES ('task-a','office-a','worker-a','Original task','Original instructions','done'),('task-a2','office-a','worker-a','Other task','Other instructions','queued'),('task-b','office-b','worker-b','Foreign task','','queued');
    INSERT INTO runs(id,project_id,worker_id,task_id,request_id,provider,runtime,model,status,output,finished_at) VALUES ('run-a','office-a','worker-a','task-a','request-a','openai','chat','fixture-model','completed','Original saved result','2026-11-11T12:00:00.000Z');
    INSERT INTO messages(id,project_id,worker_id,role,content,run_id) VALUES ('message-a','office-a','worker-a','assistant','Existing saved conversation','run-a');
    INSERT INTO approvals(id,project_id,task_id,worker_id,title,description,proposal_hash,status) VALUES ('approval-a','office-a','task-a','worker-a','Existing proposal','Existing context','${'a'.repeat(64)}','pending');
  `);
  return database;
}
function allExistingRows(database: ReturnType<typeof createTestDatabase>) {
  const tables = database.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(row => String(row.name));
  return new Map(tables.map(name => {
    if (!/^[a-z_]+$/.test(name)) throw new Error('Unexpected fixture table.');
    return [name, database.sqlite.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all()];
  }));
}
const hash = 'b'.repeat(64);
describe('task submission receipt migration upgrade', () => {
  it('adds the receipt table and guards without changing existing office data or foreign keys', () => {
    const database = existingDatabase();
    try {
      const before = allExistingRows(database); database.sqlite.exec(migration);
      const after = allExistingRows(database);
      for (const [name, rows] of before) expect(after.get(name), name).toEqual(rows);
      expect(after.get('task_run_requests')).toEqual([]);
      expect(database.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(database.sqlite.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1);
    } finally { database.close(); }
  });

  it('enforces same-office outcome scope and immutable receipt bindings', () => {
    const database = existingDatabase();
    try {
      database.sqlite.exec(migration);
      const insert = database.sqlite.prepare('INSERT INTO task_run_requests(project_id,request_id,claim_id,task_id,worker_id,input_hash,run_id) VALUES (?,?,?,?,?,?,?)');
      expect(() => insert.run('office-b', 'request-a', 'claim', 'task-a', 'worker-a', hash, null)).toThrow(/FOREIGN KEY/);
      expect(() => insert.run('office-a', 'wrong-request', 'claim', 'task-a', 'worker-a', hash, 'run-a')).toThrow(/OUTCOME_SCOPE/);
      expect(() => insert.run('office-a', 'request-a', 'claim', 'task-a2', 'worker-a', hash, 'run-a')).toThrow(/OUTCOME_SCOPE/);
      insert.run('office-a', 'request-a', 'claim', 'task-a', 'worker-a', hash, 'run-a');
      expect(() => database.sqlite.prepare("UPDATE task_run_requests SET input_hash=? WHERE project_id='office-a'").run('c'.repeat(64))).toThrow(/IMMUTABLE/);
      expect(() => database.sqlite.prepare("UPDATE task_run_requests SET run_id=NULL WHERE project_id='office-a'").run()).toThrow(/IMMUTABLE/);
      expect(database.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { database.close(); }
  });

  it('permanently invalidates receipts when task or worker definitions change, including an ABA edit', () => {
    const database = existingDatabase();
    try {
      database.sqlite.exec(migration);
      const insert = database.sqlite.prepare('INSERT INTO task_run_requests(project_id,request_id,claim_id,task_id,worker_id,input_hash) VALUES (?,?,?,?,?,?)');
      insert.run('office-a', 'task-edit', 'claim-a', 'task-a', 'worker-a', hash);
      database.sqlite.exec("UPDATE tasks SET description='Changed instructions' WHERE id='task-a'; UPDATE tasks SET description='Original instructions' WHERE id='task-a';");
      const invalidated = database.sqlite.prepare("SELECT invalidated_at FROM task_run_requests WHERE request_id='task-edit'").get()?.invalidated_at;
      expect(invalidated).toBeTypeOf('string');
      expect(() => database.sqlite.prepare("UPDATE task_run_requests SET invalidated_at=NULL WHERE request_id='task-edit'").run()).toThrow(/IMMUTABLE/);
      insert.run('office-a', 'worker-edit', 'claim-b', 'task-a', 'worker-a', hash);
      database.sqlite.exec("UPDATE workers SET instructions='Changed worker policy' WHERE id='worker-a'");
      expect(database.sqlite.prepare("SELECT invalidated_at FROM task_run_requests WHERE request_id='worker-edit'").get()?.invalidated_at).toBeTypeOf('string');
      database.sqlite.exec("DELETE FROM projects WHERE id='office-a'");
      expect(database.sqlite.prepare('SELECT * FROM task_run_requests').all()).toEqual([]);
      expect(database.sqlite.prepare("SELECT name FROM projects WHERE id='office-b'").get()?.name).toBe('Other office');
      expect(database.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { database.close(); }
  });
});
