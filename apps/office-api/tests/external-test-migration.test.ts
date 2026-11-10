import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createTestDatabase } from './d1-adapter.js';

const directory = fileURLToPath(new URL('../drizzle/', import.meta.url));
const migration = readFileSync(join(directory, '0008_external-assisted-tests.sql'), 'utf8');
const digest = 'a'.repeat(64);
const leaseDigest = 'b'.repeat(64);
const quoted = (value: string) => `"${value.replaceAll('"', '""')}"`;

function legacyDatabase() {
  const database = createTestDatabase({ migrate: false });
  const run = (sql: string, ...values: SQLInputValue[]) => database.sqlite.prepare(sql).run(...values);
  for (const name of readdirSync(directory).filter(name => /^000[0-7]_.*\.sql$/.test(name)).sort()) database.sqlite.exec(readFileSync(join(directory, name), 'utf8'));
  run("INSERT INTO projects(id,owner_id,name) VALUES ('real-office','owner','Existing real office'),('foreign-office','other-owner','Other real office')");
  run("INSERT INTO provider_connections(id,owner_id,name,provider,encrypted_key,status) VALUES ('real-key','owner','Existing connection','openai','encrypted-legacy-test-data','connected')");
  run("INSERT INTO workers(id,project_id,name,role,instructions,connection_id,is_manager,status,department,workspace) VALUES ('real-worker','real-office','Existing manager','Manager','Keep original instructions','real-key',1,'working','Operations','CEO')");
  run("INSERT INTO workers(id,project_id,name,role,is_manager) VALUES ('foreign-worker','foreign-office','Other manager','Manager',1)");
  run("INSERT INTO tasks(id,project_id,worker_id,title,description,status) VALUES ('real-task','real-office','real-worker','Existing task','Original task detail','running')");
  run("INSERT INTO runs(id,project_id,worker_id,task_id,connection_id,request_id,provider,runtime,model,provider_session_id,status) VALUES ('real-run','real-office','real-worker','real-task','real-key','real-request','openai','codex','original-model','original-session','running')");
  run("INSERT INTO messages(id,project_id,worker_id,role,content,run_id) VALUES ('real-message','real-office','real-worker','user','Keep original conversation תוכן','real-run')");
  run("INSERT INTO approvals(id,project_id,task_id,worker_id,title,description,proposal_hash) VALUES ('real-approval','real-office','real-task','real-worker','Original proposal','Original details',?)", digest);
  run("UPDATE approvals SET status='approved',decided_at='2026-11-10T01:00:00.000Z' WHERE id='real-approval'");
  run("UPDATE approvals SET consumed_run_id='real-run' WHERE id='real-approval'");
  run("INSERT INTO project_memory(project_id,content) VALUES ('real-office','Original shared memory')");
  run("INSERT INTO files(id,project_id,name,content,size) VALUES ('real-file','real-office','notes.txt','hello',5)");
  run("INSERT INTO activity(id,project_id,worker_id,kind,title,detail) VALUES ('real-activity','real-office','real-worker','office.note','Original activity','Original detail')");
  run("INSERT INTO project_results(id,project_id,title,kind,status,summary,content,worker_id,task_id,run_id,file_id) VALUES ('real-result','real-office','Original result','document','ready_for_review','Original summary','Original result body','real-worker','real-task','real-run','real-file')");
  run("INSERT INTO result_feedback(id,project_id,result_id,content) VALUES ('real-feedback','real-office','real-result','Original review')");
  return { ...database, run };
}

function upgrade(database: ReturnType<typeof legacyDatabase>) {
  database.sqlite.exec('BEGIN');
  try { database.sqlite.exec(migration); database.sqlite.exec('COMMIT'); }
  catch (error) { database.sqlite.exec('ROLLBACK'); throw error; }
}

function testOffice(database: ReturnType<typeof legacyDatabase>, suffix = '') {
  const projectId = `test-office${suffix}`, workerId = `test-worker${suffix}`, taskId = `test-task${suffix}`;
  database.run('INSERT INTO projects(id,owner_id,name) VALUES (?,?,?)', projectId, 'owner', 'ChatGPT-assisted test office');
  database.run('INSERT INTO external_test_offices(project_id,owner_id,request_id) VALUES (?,?,?)', projectId, 'owner', `create${suffix}`);
  database.run('INSERT INTO workers(id,project_id,name,role,model) VALUES (?,?,?,?,?)', workerId, projectId, 'Test worker', 'Analyst', 'ChatGPT-assisted test');
  database.run('INSERT INTO tasks(id,project_id,worker_id,title,requires_approval) VALUES (?,?,?,?,0)', taskId, projectId, workerId, 'Summarize synthetic fixture');
  return { projectId, workerId, taskId };
}

function claim(database: ReturnType<typeof legacyDatabase>, office: ReturnType<typeof testOffice>, options: { id?: string; taskId?: string | null; approvalId?: string | null; hash?: string; createdAt?: string; expiresAt?: string } = {}) {
  const id = options.id ?? crypto.randomUUID();
  database.run(`INSERT INTO external_test_runs(id,project_id,worker_id,task_id,request_id,approval_id,context_hash,input_content,lease_token_hash,lease_expires_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`, id, office.projectId, office.workerId, options.taskId === undefined ? office.taskId : options.taskId, id, options.approvalId ?? null, options.hash ?? digest, 'Read only the synthetic test fixture.', leaseDigest, options.expiresAt ?? new Date(Date.now() + 600_000).toISOString(), options.createdAt ?? new Date().toISOString());
  return id;
}

function finish(database: ReturnType<typeof legacyDatabase>, id: string, resultId: string | null = null) {
  database.run("UPDATE external_test_runs SET status='completed',output='A real externally submitted test reply.',submission_hash=?,result_id=?,finished_at=? WHERE id=?", 'c'.repeat(64), resultId, new Date().toISOString(), id);
}

describe('external assisted test migration preserves real offices', () => {
  it('adds separate records without rewriting any of the twelve existing tables, ciphertext or guards', () => {
    const database = legacyDatabase();
    try {
      const tables = database.sqlite.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' ORDER BY name").all();
      expect(tables).toHaveLength(12);
      const snapshot = tables.map(table => ({ name: String(table.name), sql: table.sql, rows: database.sqlite.prepare(`SELECT * FROM ${quoted(String(table.name))} ORDER BY rowid`).all() }));
      const triggers = database.sqlite.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' ORDER BY name").all();
      expect(migration).not.toMatch(/DROP TABLE|ALTER TABLE|foreign_keys\s*=\s*(OFF|0)/i);
      upgrade(database);
      for (const table of snapshot) {
        expect(database.sqlite.prepare(`SELECT * FROM ${quoted(table.name)} ORDER BY rowid`).all()).toStrictEqual(table.rows);
        expect(database.sqlite.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table.name)!.sql).toBe(table.sql);
      }
      for (const trigger of triggers) expect(database.sqlite.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger.name!)).toStrictEqual(trigger);
      expect(database.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(database.sqlite.prepare("SELECT consumed_run_id FROM approvals WHERE id='real-approval'").get()!.consumed_run_id).toBe('real-run');
      expect(() => database.run("UPDATE tasks SET title='Not allowed' WHERE id='real-task'")).toThrow('OFFICE_CONFLICT_ACTIVE_TASK');
    } finally { database.close(); }
  });

  it('allows only new empty owner-matched test offices and makes the marker permanent', () => {
    const database = legacyDatabase();
    try {
      upgrade(database);
      expect(() => database.run("INSERT INTO external_test_offices(project_id,owner_id,request_id) VALUES ('real-office','owner','convert')")).toThrow('OFFICE_EXTERNAL_TEST_NEW_ONLY');
      expect(() => database.run("INSERT INTO external_test_offices(project_id,owner_id,request_id) VALUES ('foreign-office','owner','steal')")).toThrow('OFFICE_EXTERNAL_TEST_OWNER');
      const office = testOffice(database);
      expect(() => database.run('DELETE FROM external_test_offices WHERE project_id=?', office.projectId)).toThrow('OFFICE_EXTERNAL_TEST_IDENTITY_IMMUTABLE');
      expect(() => database.run("UPDATE external_test_offices SET request_id='different' WHERE project_id=?", office.projectId)).toThrow('OFFICE_EXTERNAL_TEST_IDENTITY_IMMUTABLE');
      expect(() => database.run("UPDATE projects SET owner_id='other-owner' WHERE id=?", office.projectId)).toThrow('OFFICE_EXTERNAL_TEST_OWNER');
      database.run("INSERT INTO projects(id,owner_id,name) VALUES ('second-new','owner','Second new office')");
      expect(() => database.run("INSERT INTO external_test_offices(project_id,owner_id,request_id) VALUES ('second-new','owner','create')")).toThrow(/UNIQUE constraint/);
    } finally { database.close(); }
  });

  it('forbids normal provider runs or provider credentials in a test office and rejects foreign task scope', () => {
    const database = legacyDatabase();
    try {
      upgrade(database); const office = testOffice(database);
      expect(() => database.run("UPDATE workers SET connection_id='real-key' WHERE id=?", office.workerId)).toThrow('OFFICE_EXTERNAL_TEST_PROVIDER_DISABLED');
      expect(() => database.run("INSERT INTO runs(id,project_id,worker_id,request_id,provider,runtime,model) VALUES ('fake-provider',?,?,?,'openai','chat','not-a-provider-model')", office.projectId, office.workerId, 'provider')).toThrow('OFFICE_EXTERNAL_TEST_PROVIDER_DISABLED');
      expect(() => claim(database, office, { taskId: 'real-task' })).toThrow('OFFICE_EXTERNAL_TEST_TASK_SCOPE');
      expect(database.sqlite.prepare('SELECT count(*) AS count FROM provider_connections').get()!.count).toBe(1);
      expect(database.sqlite.prepare('SELECT count(*) AS count FROM runs').get()!.count).toBe(1);
    } finally { database.close(); }
  });

  it('binds required approval to the exact approved task, worker and digest, then consumes it at most once', () => {
    const database = legacyDatabase();
    try {
      upgrade(database); const office = testOffice(database);
      database.run('UPDATE tasks SET requires_approval=1 WHERE id=?', office.taskId);
      expect(() => claim(database, office)).toThrow('OFFICE_EXTERNAL_TEST_APPROVAL_REQUIRED');
      database.run("INSERT INTO approvals(id,project_id,task_id,worker_id,title,description,proposal_hash) VALUES ('test-approval',?,?,?,'Review exact task','ChatGPT-assisted test',?)", office.projectId, office.taskId, office.workerId, digest);
      expect(() => claim(database, office, { approvalId: 'test-approval' })).toThrow('OFFICE_EXTERNAL_TEST_APPROVAL_SCOPE');
      database.run("UPDATE approvals SET status='approved',decided_at=? WHERE id='test-approval'", new Date().toISOString());
      expect(() => claim(database, office, { approvalId: 'test-approval', hash: 'd'.repeat(64) })).toThrow('OFFICE_EXTERNAL_TEST_APPROVAL_SCOPE');
      expect(() => claim(database, office, { approvalId: 'real-approval' })).toThrow('OFFICE_EXTERNAL_TEST_APPROVAL_SCOPE');
      const id = claim(database, office, { approvalId: 'test-approval' });
      finish(database, id);
      expect(() => claim(database, office, { approvalId: 'test-approval' })).toThrow(/UNIQUE constraint/);
      expect(database.sqlite.prepare("SELECT consumed_run_id FROM approvals WHERE id='test-approval'").get()!.consumed_run_id).toBeNull();
      expect(database.sqlite.prepare("SELECT approval_id FROM external_test_runs WHERE id=?").get(id)!.approval_id).toBe('test-approval');
    } finally { database.close(); }
  });

  it('rejects superseded approvals even when the old approval still says approved', () => {
    const database = legacyDatabase();
    try {
      upgrade(database); const office = testOffice(database);
      const createdAt = new Date().toISOString();
      database.run('UPDATE tasks SET requires_approval=1 WHERE id=?', office.taskId);
      for (const id of ['older-proposal', 'newer-proposal']) {
        database.run("INSERT INTO approvals(id,project_id,task_id,worker_id,title,description,proposal_hash,created_at) VALUES (?,?,?,?,'Same task','A proposal',?,?)", id, office.projectId, office.taskId, office.workerId, digest, createdAt);
        if (id === 'older-proposal') database.run("UPDATE approvals SET status='approved',decided_at=? WHERE id=?", createdAt, id);
      }
      expect(() => claim(database, office, { approvalId: 'older-proposal' })).toThrow('OFFICE_EXTERNAL_TEST_APPROVAL_SCOPE');
    } finally { database.close(); }
  });

  it('protects working snapshots, rotates only hashed lease proof, and keeps completed evidence immutable', () => {
    const database = legacyDatabase();
    try {
      upgrade(database); const office = testOffice(database); const id = claim(database, office);
      database.run("UPDATE workers SET status='working' WHERE id=?", office.workerId);
      database.run("UPDATE tasks SET status='running' WHERE id=?", office.taskId);
      expect(() => claim(database, office, { taskId: null })).toThrow(/UNIQUE constraint/);
      expect(() => database.run("UPDATE workers SET instructions='Changed' WHERE id=?", office.workerId)).toThrow('OFFICE_EXTERNAL_TEST_ACTIVE_WORKER');
      expect(() => database.run("UPDATE workers SET status='idle' WHERE id=?", office.workerId)).toThrow('OFFICE_EXTERNAL_TEST_ACTIVE_WORKER');
      expect(() => database.run("UPDATE tasks SET status='done' WHERE id=?", office.taskId)).toThrow('OFFICE_EXTERNAL_TEST_ACTIVE_TASK');
      expect(() => database.run('UPDATE projects SET archived=1 WHERE id=?', office.projectId)).toThrow('OFFICE_EXTERNAL_TEST_ACTIVE_OFFICE');
      expect(() => database.run('UPDATE external_test_offices SET closed_at=? WHERE project_id=?', new Date().toISOString(), office.projectId)).toThrow('OFFICE_EXTERNAL_TEST_CLOSE_CONFLICT');
      expect(() => database.run("UPDATE external_test_runs SET context_hash=? WHERE id=?", 'd'.repeat(64), id)).toThrow('OFFICE_EXTERNAL_TEST_RUN_IMMUTABLE');
      database.run("UPDATE workers SET department='Review' WHERE id=?", office.workerId);
      database.run('UPDATE external_test_runs SET lease_token_hash=? WHERE id=?', 'e'.repeat(64), id);
      expect(() => database.run("UPDATE external_test_runs SET exact_model_id='invented-model' WHERE id=?", id)).toThrow(/CHECK constraint/);
      finish(database, id);
      database.run("UPDATE tasks SET status='done' WHERE id=?", office.taskId);
      database.run("UPDATE workers SET status='idle' WHERE id=?", office.workerId);
      expect(() => database.run("UPDATE external_test_runs SET output='rewritten' WHERE id=?", id)).toThrow('OFFICE_EXTERNAL_TEST_TERMINAL_IMMUTABLE');
      database.run('UPDATE external_test_offices SET closed_at=? WHERE project_id=?', new Date().toISOString(), office.projectId);
      expect(() => database.run('UPDATE external_test_offices SET closed_at=NULL WHERE project_id=?', office.projectId)).toThrow('OFFICE_EXTERNAL_TEST_CLOSE_CONFLICT');
      expect(() => claim(database, office)).toThrow('OFFICE_EXTERNAL_TEST_OFFICE_UNAVAILABLE');
      expect(database.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { database.close(); }
  });

  it('requires completion evidence within the lease and matches any linked result to the same test task', () => {
    const database = legacyDatabase();
    try {
      upgrade(database); const office = testOffice(database); const id = claim(database, office);
      expect(() => database.run("UPDATE external_test_runs SET status='completed',output='Reply',finished_at=? WHERE id=?", new Date().toISOString(), id)).toThrow(/CHECK constraint/);
      expect(() => finish(database, id, 'real-result')).toThrow('OFFICE_EXTERNAL_TEST_RESULT_SCOPE');
      database.run("INSERT INTO project_results(id,project_id,title,kind,worker_id,task_id,content) VALUES ('test-result',?,'Assisted test output','report',?,?,'Actual reply content')", office.projectId, office.workerId, office.taskId);
      finish(database, id);
      database.run("UPDATE external_test_runs SET result_id='test-result' WHERE id=?", id);
      expect(() => database.run('UPDATE external_test_runs SET result_id=NULL WHERE id=?', id)).toThrow('OFFICE_EXTERNAL_TEST_TERMINAL_IMMUTABLE');
      expect(() => database.run("UPDATE external_test_runs SET result_id='real-result' WHERE id=?", id)).toThrow();
      expect(database.sqlite.prepare('SELECT status,result_id,exact_model_id FROM external_test_runs WHERE id=?').get(id)).toMatchObject({ status: 'completed', result_id: 'test-result', exact_model_id: null });
      const expired = claim(database, office, { createdAt: new Date(Date.now() - 600_000).toISOString(), expiresAt: new Date(Date.now() - 60_000).toISOString() });
      expect(() => finish(database, expired)).toThrow(/CHECK constraint/);
      database.run("UPDATE external_test_runs SET status='expired',error='The assisted test lease expired.',finished_at=? WHERE id=?", new Date().toISOString(), expired);
      expect(database.sqlite.prepare('SELECT status FROM external_test_runs WHERE id=?').get(expired)!.status).toBe('expired');
    } finally { database.close(); }
  });
});
