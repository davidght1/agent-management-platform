import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openDesktopDatabase } from '../../desktop/src/database.js';
import { createTestDatabase } from './d1-adapter.js';

const directory = fileURLToPath(new URL('../drizzle/', import.meta.url));
const migration = readFileSync(join(directory, '0011_result-supersession.sql'), 'utf8');
const oldMigrations = readdirSync(directory).filter(name => /^\d{4}_.*\.sql$/.test(name) && Number(name.slice(0, 4)) <= 10).sort();
const temporary: string[] = [];
const temp = (prefix: string) => { const path = mkdtempSync(join(tmpdir(), prefix)); temporary.push(path); return path; };
afterEach(() => { for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true }); });
function oldDatabase() {
  const database = createTestDatabase({ migrate: false });
  for (const filename of oldMigrations) database.sqlite.exec(readFileSync(join(directory, filename), 'utf8'));
  database.sqlite.exec(`
    INSERT INTO projects(id,owner_id,name) VALUES ('office-a','owner','Existing office'),('office-b','owner','Other office');
    INSERT INTO workers(id,project_id,name,role,is_manager) VALUES ('manager','office-a','Existing Manager','Lead',1);
    INSERT INTO tasks(id,project_id,worker_id,title,status) VALUES ('task','office-a','manager','Previous task','done');
    INSERT INTO runs(id,project_id,worker_id,task_id,request_id,provider,runtime,model,status,output,finished_at) VALUES ('run','office-a','manager','task','previous-request','openai','chat','original-model','completed','Original output','2026-11-12T00:00:00.000Z');
    INSERT INTO project_results(id,project_id,title,kind,status,content,worker_id,task_id,run_id) VALUES ('original','office-a','Old artifact','code','changes_requested','Original output','manager','task','run');
    INSERT INTO project_results(id,project_id,title,kind,status,content) VALUES ('corrected','office-a','New artifact','code','accepted','Actual corrected output'),('foreign','office-b','Foreign artifact','report','draft','Private foreign content');
    INSERT INTO result_feedback(id,project_id,result_id,content) VALUES ('feedback','office-a','original','Original change request');
    CREATE INDEX qa_existing_result_index ON project_results(title);
    CREATE TRIGGER qa_existing_result_guard BEFORE UPDATE OF content ON project_results WHEN OLD.id='original' AND NEW.content IS NOT OLD.content BEGIN SELECT RAISE(ABORT,'QA_HISTORY_UNCHANGED'); END;
  `);
  return database;
}
function originalRows(sqlite: DatabaseSync) {
  return new Map(['projects', 'workers', 'tasks', 'runs', 'project_results', 'result_feedback'].map(table => [table, sqlite.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
}

describe('additive result version history migration', () => {
  it('preserves all existing result provenance, feedback and custom schema protections in place', () => {
    const db = oldDatabase();
    try {
      const before = originalRows(db.sqlite), guards = db.sqlite.prepare("SELECT name,sql FROM sqlite_schema WHERE type IN ('index','trigger') AND sql IS NOT NULL ORDER BY name").all();
      expect(migration).not.toMatch(/DROP TABLE|foreign_keys\s*=\s*(?:OFF|0)/i);
      db.sqlite.exec(migration);
      for (const [table, rows] of before) {
        const after = db.sqlite.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
        expect(after).toHaveLength(rows.length);
        rows.forEach((row, index) => { for (const key of Object.keys(row)) expect(after[index]?.[key], `${table}.${key}`).toEqual(row[key]); });
      }
      for (const guard of guards) expect(db.sqlite.prepare('SELECT name,sql FROM sqlite_schema WHERE name=?').get(guard.name!)).toEqual(guard);
      expect(db.sqlite.prepare('SELECT supersedes_result_id FROM project_results').all().every(row => row.supersedes_result_id === null)).toBe(true);
      expect(() => db.sqlite.prepare("UPDATE project_results SET content='overwrite' WHERE id='original'").run()).toThrow(/QA_HISTORY_UNCHANGED/);
      expect(db.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { db.close(); }
  });

  it('enforces owner-office linkage, single successors, self/cycle and identity guards even outside the API', () => {
    const db = oldDatabase();
    try {
      db.sqlite.exec(migration);
      const update = (id: string, parent: string | null) => db.sqlite.prepare('UPDATE project_results SET supersedes_result_id=? WHERE id=?').run(parent, id);
      expect(() => update('corrected', 'foreign')).toThrow(/OFFICE_RESULT_LINEAGE_SCOPE/);
      expect(() => update('corrected', 'missing')).toThrow(/OFFICE_RESULT_LINEAGE_SCOPE/);
      expect(() => update('corrected', 'corrected')).toThrow(/OFFICE_RESULT_LINEAGE_CYCLE|project_results_not_self_replacement/);
      update('corrected', 'original');
      expect(() => update('original', 'corrected')).toThrow(/OFFICE_RESULT_LINEAGE_CYCLE/);
      expect(() => db.sqlite.prepare("INSERT INTO project_results(id,project_id,title,kind,supersedes_result_id) VALUES ('fork','office-a','Fork','code','original')").run()).toThrow(/UNIQUE constraint/);
      expect(() => db.sqlite.prepare("UPDATE project_results SET project_id='office-b' WHERE id='original'").run()).toThrow(/OFFICE_RESULT_LINEAGE_IDENTITY/);
      expect(() => db.sqlite.prepare("UPDATE project_results SET id='different' WHERE id='original'").run()).toThrow(/OFFICE_RESULT_LINEAGE_IDENTITY/);
      expect(() => db.sqlite.prepare("DELETE FROM project_results WHERE id='original'").run()).toThrow(/FOREIGN KEY constraint/);
      expect(db.sqlite.prepare("SELECT content,status FROM project_results WHERE id='original'").get()).toEqual({ content: 'Original output', status: 'changes_requested' });
      expect(db.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { db.close(); }
  });

  it('allows an entire office and its version history to be deleted together without a cross-office cascade', () => {
    const db = oldDatabase();
    try {
      db.sqlite.exec(migration);
      db.sqlite.exec("UPDATE project_results SET supersedes_result_id='original' WHERE id='corrected'");
      db.sqlite.exec("DELETE FROM projects WHERE id='office-a'");
      expect(db.sqlite.prepare("SELECT count(*) AS count FROM project_results WHERE project_id='office-a'").get()?.count).toBe(0);
      expect(db.sqlite.prepare("SELECT content FROM project_results WHERE id='foreign'").get()?.content).toBe('Private foreign content');
      expect(db.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { db.close(); }
  });

  it('backs up and upgrades an actual old desktop profile while preserving native runtime values and saved artifacts', () => {
    const oldDirectory = temp('office-result-old-migrations-'), profile = temp('office-result-profile-'), filename = join(profile, 'office.sqlite');
    for (const name of oldMigrations) copyFileSync(join(directory, name), join(oldDirectory, name));
    let db = openDesktopDatabase(filename, oldDirectory);
    db.sqlite.exec(`
      INSERT INTO projects(id,owner_id,name) VALUES ('desktop-office','desktop-owner','Native office');
      INSERT INTO provider_connections(id,owner_id,name,provider,encrypted_key,status) VALUES ('native-connection','desktop-owner','Native Ollama','ollama','encrypted:fixture-preserved','connected');
      INSERT INTO workers(id,project_id,name,role,is_manager,connection_id,runtime,model) VALUES ('native-worker','desktop-office','Native worker','Builder',1,'native-connection','ollama','namespace/local-model:small');
      INSERT INTO project_results(id,project_id,title,kind,status,content,worker_id) VALUES ('native-result','desktop-office','Original native artifact','code','changes_requested','Original UTF-8 source שלום','native-worker');
      INSERT INTO result_feedback(id,project_id,result_id,content) VALUES ('native-feedback','desktop-office','native-result','Preserved feedback');
    `);
    const before = originalRows(db.sqlite); db.close();
    db = openDesktopDatabase(filename, directory);
    try {
      expect(db.backupPath).toBeDefined();
      for (const [table, rows] of before) {
        const after = db.sqlite.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
        expect(after).toHaveLength(rows.length);
        rows.forEach((row, index) => { for (const key of Object.keys(row)) expect(after[index]?.[key], `${table}.${key}`).toEqual(row[key]); });
      }
      expect(db.sqlite.prepare("SELECT encrypted_key FROM provider_connections WHERE id='native-connection'").get()?.encrypted_key).toBe('encrypted:fixture-preserved');
      expect(db.sqlite.prepare("SELECT runtime,model FROM workers WHERE id='native-worker'").get()).toEqual({ runtime: 'ollama', model: 'namespace/local-model:small' });
      const backup = new DatabaseSync(db.backupPath!, { readOnly: true });
      try { expect(backup.prepare('PRAGMA table_info(project_results)').all().some(column => column.name === 'supersedes_result_id')).toBe(false); }
      finally { backup.close(); }
      db.sqlite.exec("INSERT INTO project_results(id,project_id,title,kind,status,content,supersedes_result_id) VALUES ('native-v2','desktop-office','Accepted revision','code','accepted','Corrected output','native-result')");
      expect(db.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { db.close(); }
    db = openDesktopDatabase(filename, directory);
    try { expect(db.backupPath).toBeUndefined(); expect(db.sqlite.prepare("SELECT supersedes_result_id FROM project_results WHERE id='native-v2'").get()?.supersedes_result_id).toBe('native-result'); expect(db.sqlite.prepare("SELECT content FROM result_feedback WHERE id='native-feedback'").get()?.content).toBe('Preserved feedback'); }
    finally { db.close(); }
  });
});
