import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openDesktopDatabase } from '../../desktop/src/database.js';
import { createTestDatabase } from './d1-adapter.js';

const directory = fileURLToPath(new URL('../drizzle/', import.meta.url));
const migration = readFileSync(join(directory, '0012_result-preview-state.sql'), 'utf8');
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const temp = (prefix: string) => { const root = mkdtempSync(join(tmpdir(), prefix)); roots.push(root); return root; };
function oldDatabase() {
  const db = createTestDatabase({ migrate: false });
  for (const filename of readdirSync(directory).filter(name => /^(?:000\d|001[01])_.*\.sql$/.test(name)).sort()) db.sqlite.exec(readFileSync(join(directory, filename), 'utf8'));
  db.sqlite.exec(`INSERT INTO projects(id,owner_id,name) VALUES ('office-a','owner-a','Office A'),('office-b','owner-b','Office B');
    INSERT INTO project_results(id,project_id,title,kind,content) VALUES ('result-a','office-a','Original','code','<html>Original</html>'),('result-b','office-b','Private','code','<html>Private</html>');
    INSERT INTO result_feedback(id,project_id,result_id,content) VALUES ('feedback-a','office-a','result-a','Keep this original review');`);
  return db;
}

describe('additive saved-preview-state migration', () => {
  it('preserves existing results/feedback/guards and creates isolated state without rebuilding a table', () => {
    const db = oldDatabase();
    try {
      const before = db.sqlite.prepare('SELECT * FROM project_results ORDER BY id').all();
      const feedback = db.sqlite.prepare('SELECT * FROM result_feedback').all();
      const objects = db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type IN ('trigger','index') ORDER BY name").all().map(row => row.name);
      db.sqlite.exec(migration);
      const after = db.sqlite.prepare('SELECT * FROM project_results ORDER BY id').all();
      for (let i = 0; i < before.length; i++) for (const key of Object.keys(before[i]!)) expect(after[i]?.[key]).toEqual(before[i]?.[key]);
      expect(after.map(row => row.preview_source_revision)).toEqual([0, 0]);
      expect(db.sqlite.prepare('SELECT * FROM result_feedback').all()).toEqual(feedback);
      expect(db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type IN ('trigger','index')").all().map(row => row.name)).toEqual(expect.arrayContaining(objects));
      expect(db.sqlite.prepare('PRAGMA foreign_keys').get()!.foreign_keys).toBe(1); expect(db.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(migration).not.toMatch(/DROP TABLE|PRAGMA foreign_keys=OFF|__new_/i);
    } finally { db.close(); }
  });

  it('changes source revisions only for actual content/kind edits and prevents source-version reset/skip', () => {
    const db = oldDatabase();
    try {
      const { sqlite } = db; sqlite.exec(migration);
      const revision = () => sqlite.prepare("SELECT preview_source_revision FROM project_results WHERE id='result-a'").get()!.preview_source_revision;
      sqlite.exec("UPDATE project_results SET title='New title',summary='Summary',status='accepted',updated_at='2026-11-12T12:00:00.000Z' WHERE id='result-a'"); expect(revision()).toBe(0);
      sqlite.exec("UPDATE project_results SET content=content,kind=kind WHERE id='result-a'"); expect(revision()).toBe(0);
      sqlite.exec("UPDATE project_results SET content='<html>New</html>' WHERE id='result-a'"); expect(revision()).toBe(1);
      sqlite.exec("UPDATE project_results SET content='<html>Original</html>' WHERE id='result-a'"); expect(revision()).toBe(2);
      sqlite.exec("UPDATE project_results SET kind='document',content='New document' WHERE id='result-a'"); expect(revision()).toBe(3);
      for (const value of [0, 2, 5, 3.5, 'invalid']) expect(() => sqlite.prepare("UPDATE project_results SET preview_source_revision=? WHERE id='result-a'").run(value)).toThrow(/OFFICE_PREVIEW_SOURCE_REVISION_MONOTONIC/);
      sqlite.exec("UPDATE project_results SET preview_source_revision=preview_source_revision+1 WHERE id='result-a'"); expect(revision()).toBe(4);
      expect(sqlite.prepare("SELECT preview_source_revision FROM project_results WHERE id='result-b'").get()!.preview_source_revision).toBe(0);
    } finally { db.close(); }
  });

  it('enforces database string-map bounds, monotonic writes, identity and scoped foreign keys', () => {
    const db = oldDatabase();
    try {
      const { sqlite } = db; sqlite.exec(migration);
      const insert = sqlite.prepare("INSERT INTO result_preview_state(project_id,result_id,source_hash,revision,state_json) VALUES (?,?,?,?,?)");
      const hash = 'a'.repeat(64);
      expect(() => insert.run('office-a', 'result-a', hash, 2, '{}')).toThrow(/OFFICE_PREVIEW_STATE_REVISION_MONOTONIC/);
      for (const json of ['bad json', '[]', 'null', '{"number":1}', '{"nested":{}}', JSON.stringify({ ['x'.repeat(513)]: '' }), JSON.stringify({ large: 'x'.repeat(131_073) }), JSON.stringify(Object.fromEntries(Array.from({ length: 257 }, (_, i) => [String(i), '']))), JSON.stringify({ a: 'x'.repeat(100_000), b: 'x'.repeat(100_000), c: 'x'.repeat(100_000) })]) expect(() => insert.run('office-a', 'result-a', hash, 1, json)).toThrow();
      expect(() => insert.run('office-a', 'result-b', hash, 1, '{}')).toThrow(/FOREIGN KEY/);
      expect(() => insert.run('office-a', 'result-a', 'invalid', 1, '{}')).toThrow(/CHECK/);
      insert.run('office-a', 'result-a', hash, 1, '{"valid":"UTF-8 עברית"}');
      for (const revision of [0, 1, 3, 1.5]) expect(() => sqlite.prepare("UPDATE result_preview_state SET revision=?,state_json='{}' WHERE result_id='result-a'").run(revision)).toThrow(/OFFICE_PREVIEW_STATE_REVISION_MONOTONIC/);
      expect(() => sqlite.exec("UPDATE result_preview_state SET project_id='office-b',result_id='result-b',revision=2 WHERE result_id='result-a'")).toThrow(/OFFICE_PREVIEW_STATE_REVISION_MONOTONIC/);
      sqlite.exec("UPDATE result_preview_state SET revision=2,state_json='{}' WHERE result_id='result-a'");
      sqlite.exec("DELETE FROM project_results WHERE id='result-a'");
      expect(sqlite.prepare('SELECT count(*) AS count FROM result_preview_state').get()!.count).toBe(0);
    } finally { db.close(); }
  });

  it('backs up and upgrades an existing desktop profile while retaining native state and saved preview data after restart', () => {
    const old = temp('office-preview-old-migrations-'), profile = temp('office-preview-profile-'), file = join(profile, 'office.sqlite');
    for (const filename of readdirSync(directory).filter(name => /^(?:000\d|001[01])_.*\.sql$/.test(name))) copyFileSync(join(directory, filename), join(old, filename));
    let db = openDesktopDatabase(file, old);
    db.sqlite.exec(`INSERT INTO projects(id,owner_id,name) VALUES ('local-office','local-owner','Preserved office');
      INSERT INTO provider_connections(id,owner_id,name,provider,encrypted_key,status) VALUES ('local-provider','local-owner','Local model','ollama','OPAQUE TEST DATA','connected');
      INSERT INTO workers(id,project_id,name,role,connection_id,runtime,model) VALUES ('local-worker','local-office','Builder','Builder','local-provider','ollama','namespace/local:model');
      INSERT INTO project_results(id,project_id,title,kind,content,worker_id) VALUES ('local-result','local-office','Preserved artifact','code','<html>Preserved</html>','local-worker');
      INSERT INTO result_feedback(id,project_id,result_id,content) VALUES ('local-feedback','local-office','local-result','Preserved review');`);
    db.close();
    db = openDesktopDatabase(file, directory);
    try {
      expect(db.backupPath).toBeDefined();
      expect(db.sqlite.prepare("SELECT runtime,model FROM workers WHERE id='local-worker'").get()).toMatchObject({ runtime: 'ollama', model: 'namespace/local:model' });
      expect(db.sqlite.prepare("SELECT content,preview_source_revision FROM project_results WHERE id='local-result'").get()).toMatchObject({ content: '<html>Preserved</html>', preview_source_revision: 0 });
      expect(db.sqlite.prepare("SELECT content FROM result_feedback WHERE id='local-feedback'").get()!.content).toBe('Preserved review');
      const backup = new DatabaseSync(db.backupPath!, { readOnly: true });
      try { expect(backup.prepare('PRAGMA table_info(project_results)').all().some(row => row.name === 'preview_source_revision')).toBe(false); } finally { backup.close(); }
      db.sqlite.prepare('INSERT INTO result_preview_state(project_id,result_id,source_hash,revision,state_json) VALUES (?,?,?,?,?)').run('local-office', 'local-result', 'b'.repeat(64), 1, '{"tasks":"saved"}');
      expect(db.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { db.close(); }
    db = openDesktopDatabase(file, directory);
    try { expect(db.backupPath).toBeUndefined(); expect(db.sqlite.prepare("SELECT revision,state_json FROM result_preview_state WHERE result_id='local-result'").get()).toMatchObject({ revision: 1, state_json: '{"tasks":"saved"}' }); expect(db.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]); } finally { db.close(); }
  });
});
