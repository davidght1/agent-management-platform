import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { loadDesktopConfiguration, type DesktopSecretStorage } from './config.js';
import { openDesktopDatabase } from './database.js';
import { createPortableBackup, portableBackupLimits, restorePortableBackup } from './portable-backup.js';

const migrationsDirectory = fileURLToPath(new URL('../../office-api/drizzle/', import.meta.url));
const passphrase = 'portable fixture passphrase 2026';
const roots: string[] = [], databases: { close(): void }[] = [];
const temp = () => { const directory = mkdtempSync(join(tmpdir(), 'office-portable-')); roots.push(directory); return directory; };
afterEach(() => {
  for (const database of databases.splice(0).reverse()) database.close();
  for (const directory of roots.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function workspace() {
  const parent = temp(), dataDirectory = join(parent, 'source');
  const config = loadDesktopConfiguration(dataDirectory);
  const database = openDesktopDatabase(join(dataDirectory, 'office.sqlite'), migrationsDirectory); databases.push(database);
  const db = database.sqlite;
  const project = randomUUID(), worker = randomUUID(), connection = randomUUID(), task = randomUUID(), waiting = randomUUID(), run = randomUUID();
  const usedApproval = randomUUID(), pendingApproval = randomUUID(), approvedUnused = randomUUID(), rejected = randomUUID();
  const credentialMarker = 'PRIVATE_PROVIDER_CREDENTIAL_CIPHERTEXT_FIXTURE_'.repeat(100);
  db.prepare("INSERT INTO projects(id,owner_id,name,goal) VALUES (?,?,'Portable office','Preserve real local work')").run(project, config.userId);
  db.prepare("INSERT INTO provider_connections(id,owner_id,name,provider,encrypted_key,status,models_json) VALUES (?,?,'Local model','ollama',?,'connected','[\"qwen3:0.6b\"]')").run(connection, config.userId, credentialMarker);
  db.prepare("INSERT INTO workers(id,project_id,name,role,connection_id,runtime,model,is_manager,workspace) VALUES (?,?,'Manager','Builder',?,'ollama','qwen3:0.6b',1,'CEO')").run(worker, project, connection);
  db.prepare("INSERT INTO project_memory(project_id,content) VALUES (?,'Saved shared project memory')").run(project);
  db.prepare("INSERT INTO tasks(id,project_id,worker_id,title,status) VALUES (?,?,?,'Historical task','done'),(?,?,?,'Pending delivery','needs_approval')").run(task, project, worker, waiting, project, worker);
  db.prepare("INSERT INTO runs(id,project_id,worker_id,task_id,connection_id,request_id,provider,runtime,model,status,provider_session_id,cursor,output,finished_at) VALUES (?,?,?,?,?,?,'ollama','ollama','qwen3:0.6b','completed','private-native-job-handle-fixture','private-cursor-fixture','Saved original result','2026-11-15T12:00:00.000Z')").run(run, project, worker, task, connection, randomUUID());
  db.prepare("INSERT INTO messages(id,project_id,worker_id,role,content,run_id) VALUES (?,?,?,'assistant','Saved original result',?)").run(randomUUID(), project, worker, run);
  db.prepare("INSERT INTO project_results(id,project_id,title,kind,status,content,worker_id,task_id,run_id) VALUES (?,?, 'Original delivery','code','ready_for_review','<!doctype html><html><body>Original app</body></html>',?,?,?)").run(randomUUID(), project, worker, task, run);
  for (const [id, boundTask] of [[usedApproval, task], [pendingApproval, waiting], [approvedUnused, waiting], [rejected, waiting]]) db.prepare("INSERT INTO approvals(id,project_id,task_id,worker_id,title,description,proposal_hash) VALUES (?,?,?,?,'Exact recorded proposal','Original scope',?)").run(id!, project, boundTask!, worker, 'a'.repeat(64));
  db.prepare("UPDATE approvals SET status='approved',decided_at='2026-11-15T11:59:00.000Z' WHERE id IN (?,?)").run(usedApproval, approvedUnused);
  db.prepare('UPDATE approvals SET consumed_run_id=? WHERE id=?').run(run, usedApproval);
  db.prepare("UPDATE approvals SET status='rejected',decided_at='2026-11-15T11:59:00.000Z' WHERE id=?").run(rejected);
  db.prepare('INSERT INTO task_run_requests(project_id,request_id,claim_id,task_id,worker_id,input_hash,approval_id) VALUES (?,?,?,?,?,?,?)').run(project, randomUUID(), randomUUID(), waiting, worker, 'b'.repeat(64), pendingApproval);
  db.exec('CREATE TABLE desktop_connections(id TEXT PRIMARY KEY REFERENCES provider_connections(id) ON DELETE CASCADE,backend TEXT,account TEXT,generation INTEGER); CREATE UNIQUE INDEX desktop_connections_backend_unique ON desktop_connections(backend); CREATE TABLE desktop_approval_bindings(approval_id TEXT PRIMARY KEY REFERENCES approvals(id) ON DELETE CASCADE,connection_id TEXT,generation INTEGER,account TEXT); CREATE TABLE desktop_workflows(id TEXT PRIMARY KEY,secret_context TEXT);');
  db.prepare("INSERT INTO desktop_connections VALUES (?,'ollama','native-account-fixture',4)").run(connection);
  db.prepare("INSERT INTO desktop_approval_bindings VALUES (?,?,4,'native-account-fixture')").run(pendingApproval, connection);
  db.prepare("INSERT INTO desktop_workflows VALUES ('transient-workflow','Old automatic execution context')").run();
  const workDirectory = join(dataDirectory, 'workspaces', project, worker);
  mkdirSync(join(workDirectory, 'src'), { recursive: true });
  writeFileSync(join(workDirectory, 'index.html'), '<!doctype html><html><body>Working delivery</body></html>');
  writeFileSync(join(workDirectory, 'src', 'app.js'), 'export const message = "תוצר מקומי";');
  writeFileSync(join(workDirectory, '.env'), 'PRIVATE_USER_SUPPLIED_SECRET_FIXTURE');
  writeFileSync(join(workDirectory, 'auth.json'), 'PRIVATE_AUTH_FILE_FIXTURE');
  mkdirSync(join(workDirectory, 'node_modules')); writeFileSync(join(workDirectory, 'node_modules', 'ignored.js'), 'Dependency fixture');
  mkdirSync(join(dataDirectory, 'runtime')); writeFileSync(join(dataDirectory, 'runtime', 'jobs.json'), 'PRIVATE_NATIVE_SESSION_STORE_FIXTURE');
  const archivePath = join(parent, 'office.aobackup');
  const create = (overrides: Partial<Parameters<typeof createPortableBackup>[0]> = {}) => createPortableBackup({ database: db, dataDirectory, userId: config.userId, passphrase, archivePath, appVersion: '0.8.0-test', ...overrides });
  const restore = (overrides: Partial<Parameters<typeof restorePortableBackup>[0]> = {}) => restorePortableBackup({ archivePath, destinationDirectory: join(parent, 'restored'), migrationsDirectory, passphrase, ...overrides });
  return { parent, dataDirectory, config, database, db, project, worker, connection, task, waiting, run, usedApproval, pendingApproval, approvedUnused, rejected, credentialMarker, workDirectory, archivePath, create, restore };
}

const magic = Buffer.from('AGENT-OFFICE-BACKUP\0\x01', 'binary'), header = magic.length + 16 + 12 + 16;
interface FixtureEntry { path: string; bytes: number; sha256: string; content: string; }
interface FixtureManifest { version: number; database: FixtureEntry; files: FixtureEntry[]; [key: string]: unknown; }

/** Explicit archive-authoring fixtures test hostile input, never provider execution. */
function manifest(path: string): FixtureManifest {
  const bytes = readFileSync(path), salt = bytes.subarray(magic.length, magic.length + 16), nonce = bytes.subarray(magic.length + 16, magic.length + 28), tag = bytes.subarray(header - 16, header);
  const key = scryptSync(passphrase, salt, 32, { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const decipher = createDecipheriv('aes-256-gcm', key, nonce); decipher.setAAD(magic); decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(header)), decipher.final()]).toString()) as FixtureManifest;
}

function author(path: string, data: FixtureManifest) {
  const salt = randomBytes(16), nonce = randomBytes(12), key = scryptSync(passphrase, salt, 32, { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const cipher = createCipheriv('aes-256-gcm', key, nonce); cipher.setAAD(magic);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
  writeFileSync(path, Buffer.concat([magic, salt, nonce, cipher.getAuthTag(), ciphertext]));
}

function authoredDatabase(path: string, data: FixtureManifest, mutate: (db: DatabaseSync) => void) {
  const file = join(temp(), 'fixture.sqlite'); writeFileSync(file, Buffer.from(data.database.content, 'base64'));
  const db = new DatabaseSync(file); try { mutate(db); } finally { db.close(); }
  const bytes = readFileSync(file); data.database = { path: 'office.sqlite', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), content: bytes.toString('base64') };
  author(path, data);
}

describe('encrypted portable desktop data backups', () => {
  it('round-trips offices, model assignments, conversation/results and regular workspace files without credentials or live consent', async () => {
    const fixture = workspace();
    const originalOwner = fixture.config.userId, originalConnection = fixture.db.prepare('SELECT * FROM provider_connections').all(), originalApprovals = fixture.db.prepare('SELECT * FROM approvals ORDER BY id').all();
    const created = await fixture.create();
    expect(created).toMatchObject({ projects: 1, workers: 1, workspaceFiles: 2, excludedPaths: 3, reconnectRequired: true });
    const encrypted = readFileSync(fixture.archivePath);
    expect(encrypted.includes(Buffer.from('Working delivery'))).toBe(false);
    expect(encrypted.includes(Buffer.from(fixture.config.encryptionKey))).toBe(false);
    if (process.platform !== 'win32') expect(statSync(fixture.archivePath).mode & 0o777).toBe(0o600);
    const decoded = manifest(fixture.archivePath), snapshot = Buffer.from(decoded.database.content, 'base64');
    expect(snapshot.includes(Buffer.from(fixture.credentialMarker))).toBe(false);
    expect(snapshot.includes(Buffer.from('private-native-job-handle-fixture'))).toBe(false);
    expect(snapshot.includes(Buffer.from('native-account-fixture'))).toBe(false);
    expect(decoded.files.map(file => file.path)).toEqual([`workspaces/${fixture.project}/${fixture.worker}/index.html`, `workspaces/${fixture.project}/${fixture.worker}/src/app.js`]);
    const restored = await fixture.restore();
    expect(restored).toEqual(created);
    const destination = join(fixture.parent, 'restored'), config = loadDesktopConfiguration(destination);
    expect(config.userId).toBe(originalOwner); expect(config.encryptionKey).not.toBe(fixture.config.encryptionKey);
    const restoredDatabase = openDesktopDatabase(join(destination, 'office.sqlite'), migrationsDirectory); databases.push(restoredDatabase);
    const db = restoredDatabase.sqlite;
    expect(db.prepare('SELECT * FROM provider_connections').all()).toEqual([]);
    expect(db.prepare('SELECT connection_id,runtime,model FROM workers').get()).toEqual({ connection_id: null, runtime: 'ollama', model: 'qwen3:0.6b' });
    expect(db.prepare('SELECT provider_session_id,cursor,output FROM runs').get()).toEqual({ provider_session_id: null, cursor: null, output: 'Saved original result' });
    expect(db.prepare('SELECT content FROM project_memory').get()!.content).toBe('Saved shared project memory');
    expect(db.prepare('SELECT content FROM messages').get()!.content).toBe('Saved original result');
    expect(db.prepare('SELECT run_id,status FROM project_results').get()).toEqual({ run_id: fixture.run, status: 'ready_for_review' });
    expect(db.prepare('SELECT id,status,consumed_run_id FROM approvals ORDER BY id').all()).toEqual([
      { id: fixture.usedApproval, status: 'approved', consumed_run_id: fixture.run }, { id: fixture.rejected, status: 'rejected', consumed_run_id: null },
    ].sort((a, b) => a.id.localeCompare(b.id)));
    expect(db.prepare('SELECT status FROM tasks WHERE id=?').get(fixture.waiting)!.status).toBe('queued');
    expect(db.prepare('SELECT * FROM task_run_requests').all()).toEqual([]);
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name IN ('desktop_connections','desktop_approval_bindings','desktop_workflows')").all()).toEqual([]);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(readFileSync(join(destination, 'workspaces', fixture.project, fixture.worker, 'src', 'app.js'), 'utf8')).toContain('תוצר מקומי');
    expect(existsSync(join(destination, 'runtime'))).toBe(false);
    expect(existsSync(join(destination, 'workspaces', fixture.project, fixture.worker, '.env'))).toBe(false);
    expect(fixture.db.prepare('SELECT * FROM provider_connections').all()).toEqual(originalConnection);
    expect(fixture.db.prepare('SELECT * FROM approvals ORDER BY id').all()).toEqual(originalApprovals);
    expect(fixture.db.prepare('SELECT secret_context FROM desktop_workflows').get()!.secret_context).toBe('Old automatic execution context');
  });

  it('wraps a new target key in target OS protection instead of copying an OS-bound source config', async () => {
    const fixture = workspace(); await fixture.create();
    const secretStorage: DesktopSecretStorage = { encryptString: value => Buffer.from(value).reverse(), decryptString: value => Buffer.from(value).reverse().toString() };
    await fixture.restore({ secretStorage });
    const directory = join(fixture.parent, 'restored'), config = loadDesktopConfiguration(directory, secretStorage), stored = readFileSync(join(directory, 'desktop-config.json'), 'utf8');
    expect(config.userId).toBe(fixture.config.userId); expect(config.encryptionKey).not.toBe(fixture.config.encryptionKey);
    expect(stored).toContain('"protection": "os"'); expect(stored).not.toContain(config.encryptionKey);
    expect(() => loadDesktopConfiguration(directory)).toThrow('cannot unlock');
  });

  it('keeps immutable assisted-test office identity and historical records usable', async () => {
    const fixture = workspace(), project = randomUUID();
    fixture.db.prepare("INSERT INTO projects(id,owner_id,name) VALUES (?,?,'Historical assisted office')").run(project, fixture.config.userId);
    fixture.db.prepare('INSERT INTO external_test_offices(project_id,owner_id,request_id) VALUES (?,?,?)').run(project, fixture.config.userId, randomUUID());
    await fixture.create(); await fixture.restore();
    const restored = openDesktopDatabase(join(fixture.parent, 'restored', 'office.sqlite'), migrationsDirectory); databases.push(restored);
    expect(restored.sqlite.prepare('SELECT owner_id FROM external_test_offices').get()!.owner_id).toBe(fixture.config.userId);
    expect(() => restored.sqlite.prepare('UPDATE projects SET owner_id=? WHERE id=?').run(randomUUID(), project)).toThrow('OFFICE_EXTERNAL_TEST_OWNER');
  });

  it('uses fresh salts and nonces for repeated exports and never overwrites a backup', async () => {
    const fixture = workspace(); await fixture.create();
    const first = readFileSync(fixture.archivePath);
    await expect(fixture.create()).rejects.toThrow('already exists'); expect(readFileSync(fixture.archivePath)).toEqual(first);
    const other = join(fixture.parent, 'second.aobackup'); await fixture.create({ archivePath: other });
    expect(readFileSync(other)).not.toEqual(first);
  });

  it.each(['short', '            ', 'x'.repeat(1_025)])('rejects weak or oversized backup passphrases without writing an archive', async passphrase => {
    const fixture = workspace(); await expect(fixture.create({ passphrase })).rejects.toThrow('at least 12 characters');
    expect(existsSync(fixture.archivePath)).toBe(false);
  });

  it('rejects an incorrect passphrase and leaves no destination or restore staging directory', async () => {
    const fixture = workspace(); await fixture.create();
    await expect(fixture.restore({ passphrase: 'different valid passphrase' })).rejects.toThrow('incorrect or');
    expect(existsSync(join(fixture.parent, 'restored'))).toBe(false);
    expect(readdirSync(fixture.parent).some(name => name.startsWith('.agent-office-restore-'))).toBe(false);
  });

  it('authenticates encrypted bytes and rejects modified ciphertext before restoring anything', async () => {
    const fixture = workspace(); await fixture.create();
    const archive = readFileSync(fixture.archivePath); archive[archive.length - 1] = archive[archive.length - 1]! ^ 1; writeFileSync(fixture.archivePath, archive);
    await expect(fixture.restore()).rejects.toThrow('incorrect or');
    expect(existsSync(join(fixture.parent, 'restored'))).toBe(false);
  });

  it('rejects unsupported manifest and archive versions', async () => {
    const fixture = workspace(); await fixture.create();
    const data = manifest(fixture.archivePath); data.version = 2; author(fixture.archivePath, data);
    await expect(fixture.restore()).rejects.toThrow('unsupported');
    const bytes = readFileSync(fixture.archivePath); bytes[magic.length - 1] = 2; writeFileSync(fixture.archivePath, bytes);
    await expect(fixture.restore()).rejects.toThrow('not a supported');
  });

  it('never replaces or merges an existing destination', async () => {
    const fixture = workspace(); await fixture.create();
    const destination = join(fixture.parent, 'restored'); mkdirSync(destination); writeFileSync(join(destination, 'keep.txt'), 'Keep original files');
    await expect(fixture.restore()).rejects.toThrow('Existing workspaces are never replaced');
    expect(readdirSync(destination)).toEqual(['keep.txt']);
    expect(readFileSync(join(destination, 'keep.txt'), 'utf8')).toBe('Keep original files');
  });

  it('blocks export during a real active run and keeps its original database unchanged', async () => {
    const fixture = workspace();
    fixture.db.prepare("UPDATE runs SET status='running',finished_at=NULL WHERE id=?").run(fixture.run);
    await expect(fixture.create()).rejects.toThrow('Finish or cancel active runs');
    expect(fixture.db.prepare('SELECT status FROM runs').get()!.status).toBe('running');
    expect(existsSync(fixture.archivePath)).toBe(false);
  });

  it('rejects another owner’s records and a database/data-directory mismatch', async () => {
    const fixture = workspace();
    fixture.db.prepare("INSERT INTO projects(id,owner_id,name) VALUES (?,?,'Other owner')").run(randomUUID(), randomUUID());
    await expect(fixture.create()).rejects.toThrow('another owner');
    const other = workspace(); await expect(fixture.create({ database: other.db })).rejects.toThrow('does not belong');
  });

  it.skipIf(process.platform === 'win32')('rejects source workspace symlinks rather than following files outside the worker workspace', async () => {
    const fixture = workspace(), outside = join(fixture.parent, 'outside.txt'); writeFileSync(outside, 'Private external file');
    symlinkSync(outside, join(fixture.workDirectory, 'linked.txt'));
    await expect(fixture.create()).rejects.toThrow('symbolic links');
    expect(readFileSync(outside, 'utf8')).toBe('Private external file');
    expect(readdirSync(fixture.dataDirectory).some(name => name.startsWith('.portable-backup-'))).toBe(false);
  });

  it('rejects hardlinked source files and oversized workspace files', async () => {
    const fixture = workspace(), outside = join(fixture.parent, 'outside.txt'); writeFileSync(outside, 'Private external file');
    const link = join(fixture.workDirectory, 'hardlink.txt'); linkSync(outside, link);
    await expect(fixture.create()).rejects.toThrow('linked'); rmSync(link);
    writeFileSync(join(fixture.workDirectory, 'large.bin'), Buffer.alloc(portableBackupLimits.fileBytes + 1));
    await expect(fixture.create()).rejects.toThrow('size limit');
  });

  it.each(['../outside.txt', '/outside.txt', 'workspaces/../../outside.txt', 'workspaces/invalid/project/file.txt', 'workspaces/PROJECT/WORKER/.env'])('rejects hostile archive path %s before creating a destination', async path => {
    const fixture = workspace(); await fixture.create(); const data = manifest(fixture.archivePath);
    data.files[0]!.path = path.replace('PROJECT', fixture.project).replace('WORKER', fixture.worker); author(fixture.archivePath, data);
    await expect(fixture.restore()).rejects.toThrow('unsafe or excluded');
    expect(existsSync(join(fixture.parent, 'restored'))).toBe(false);
    expect(existsSync(join(fixture.parent, 'outside.txt'))).toBe(false);
  });

  it('rejects duplicate, case-colliding and file/directory-overlapping archive entries', async () => {
    const fixture = workspace(); await fixture.create(); const original = manifest(fixture.archivePath);
    for (const path of [original.files[0]!.path, original.files[0]!.path.replace('index.html', 'INDEX.html'), original.files[0]!.path + '/child.js', original.files[1]!.path.replace('/src/app.js', '/src')]) {
      const data = structuredClone(original); data.files.push({ ...data.files[0]!, path }); author(fixture.archivePath, data);
      await expect(fixture.restore()).rejects.toThrow('colliding, duplicate or overlapping');
    }
  });

  it('rejects archive entries for an unknown worker even when the path and hashes are valid', async () => {
    const fixture = workspace(); await fixture.create(); const data = manifest(fixture.archivePath);
    data.files[0]!.path = data.files[0]!.path.replace(fixture.worker, randomUUID()); author(fixture.archivePath, data);
    await expect(fixture.restore()).rejects.toThrow('unknown worker or office');
    expect(existsSync(join(fixture.parent, 'restored'))).toBe(false);
  });

  it('checks file integrity and rejects oversized entry counts/metadata', async () => {
    const fixture = workspace(); await fixture.create(); const original = manifest(fixture.archivePath);
    const corrupt = structuredClone(original); corrupt.files[0]!.sha256 = '0'.repeat(64); author(fixture.archivePath, corrupt);
    await expect(fixture.restore()).rejects.toThrow('content integrity');
    const excessive = structuredClone(original); excessive.files = Array.from({ length: portableBackupLimits.files + 1 }, () => original.files[0]!); author(fixture.archivePath, excessive);
    await expect(fixture.restore()).rejects.toThrow('manifest is unsupported');
    const oversized = structuredClone(original); oversized.files[0]!.bytes = portableBackupLimits.fileBytes + 1; author(fixture.archivePath, oversized);
    await expect(fixture.restore()).rejects.toThrow('oversized file metadata');
  });

  it('rejects database schema changes, altered migration hashes and smuggled connection credentials', async () => {
    const fixture = workspace(); await fixture.create(); const original = manifest(fixture.archivePath);
    authoredDatabase(fixture.archivePath, structuredClone(original), db => db.exec("CREATE TRIGGER untrusted_backup_trigger AFTER INSERT ON projects BEGIN DELETE FROM messages; END;"));
    await expect(fixture.restore()).rejects.toThrow('schema does not match');
    authoredDatabase(fixture.archivePath, structuredClone(original), db => db.exec("UPDATE _desktop_schema_migrations SET sha256='untrusted'"));
    await expect(fixture.restore()).rejects.toThrow('migration history');
    authoredDatabase(fixture.archivePath, structuredClone(original), db => db.prepare("INSERT INTO provider_connections(id,owner_id,name,provider,encrypted_key,status) VALUES (?,?,'Smuggled API key','openai','PRIVATE_FIXTURE','connected')").run(randomUUID(), fixture.config.userId));
    await expect(fixture.restore()).rejects.toThrow('connection credentials');
    expect(existsSync(join(fixture.parent, 'restored'))).toBe(false);
    expect(readdirSync(fixture.parent).some(name => name.startsWith('.agent-office-restore-'))).toBe(false);
  });
});
