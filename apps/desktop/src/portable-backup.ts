import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt } from 'node:crypto';
import { constants, closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadDesktopConfiguration, type DesktopSecretStorage } from './config.js';
import { openDesktopDatabase } from './database.js';

const magic = Buffer.from('AGENT-OFFICE-BACKUP\0\x01', 'binary');
const saltBytes = 16, nonceBytes = 12, tagBytes = 16;
const headerBytes = magic.length + saltBytes + nonceBytes + tagBytes;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Deliberate in-memory bounds. Model weights and dependency trees are not backups. */
export const portableBackupLimits = {
  databaseBytes: 64 * 1024 * 1024,
  fileBytes: 4 * 1024 * 1024,
  workspaceBytes: 32 * 1024 * 1024,
  files: 2_000,
  payloadBytes: 132 * 1024 * 1024,
  archiveBytes: 133 * 1024 * 1024,
} as const;

interface BackupEntry { path: string; bytes: number; sha256: string; content: string; }
interface BackupPayload {
  format: 'agent-office-data-backup';
  version: 1;
  createdAt: string;
  appVersion: string;
  ownerId: string;
  excludedPaths: number;
  database: BackupEntry;
  files: BackupEntry[];
}

export interface PortableBackupSummary {
  archivePath: string;
  projects: number;
  workers: number;
  workspaceFiles: number;
  excludedPaths: number;
  /** Connections, native sessions and pending execution consent never transfer. */
  reconnectRequired: true;
}

export interface CreatePortableBackupOptions {
  database: DatabaseSync;
  dataDirectory: string;
  userId: string;
  passphrase: string;
  archivePath: string;
  appVersion?: string;
}

export interface RestorePortableBackupOptions {
  archivePath: string;
  destinationDirectory: string;
  migrationsDirectory: string;
  passphrase: string;
  secretStorage?: DesktopSecretStorage;
}

export class PortableBackupError extends Error {}
const fault = (message: string): never => { throw new PortableBackupError(message); };
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const tableExists = (db: DatabaseSync, table: string) => !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);

function passphraseKey(passphrase: string, salt: Uint8Array): Promise<Buffer> {
  if (typeof passphrase !== 'string' || Array.from(passphrase.trim()).length < 12 || Buffer.byteLength(passphrase) > 1_024) fault('Use a backup passphrase with at least 12 characters and at most 1,024 UTF-8 bytes.');
  return new Promise((done, reject) => scrypt(passphrase, salt, 32, { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => error ? reject(new PortableBackupError('The backup encryption key could not be derived.')) : done(key)));
}

/** Reject existing links, including a linked ancestor. No renderer-supplied OS path is used. */
function privateDirectory(path: string) {
  if (!isAbsolute(path)) fault('Choose an absolute directory path.');
  const absolute = resolve(path), parent = dirname(absolute);
  if (parent !== absolute) privateDirectory(parent);
  const stat = lstatSync(absolute);
  if (!stat.isDirectory() || stat.isSymbolicLink()) fault('Backup directories cannot be symbolic links or non-directories.');
  return realpathSync(absolute);
}

function entry(path: string, bytes: Buffer): BackupEntry {
  return { path, bytes: bytes.length, sha256: digest(bytes), content: bytes.toString('base64') };
}

function safePart(value: string) {
  return !!value && value !== '.' && value !== '..' && !/[<>:"|?*\\/]/.test(value) && !Array.from(value).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) && !/[. ]$/.test(value) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value) && value.length <= 240;
}

function excludedPart(value: string) {
  const name = value.toLowerCase();
  return ['.git', '.hg', '.svn', 'node_modules', '.venv', 'venv', '__pycache__', '.ssh', '.aws', '.azure', '.kube', '.codex', '.claude', 'runtime', 'ollama-engine', 'desktop-config.json', 'jobs.json', 'auth.json', '.npmrc', '.pypirc', '.netrc'].includes(name)
    || name === '.env' || name.startsWith('.env.') || /^credentials(?:[._-]|$)/.test(name)
    || /\.(?:pem|p12|pfx|key|gguf|safetensors)$/.test(name);
}

function regularFile(path: string, limit: number): Buffer {
  const initial = lstatSync(path);
  if (!initial.isFile() || initial.isSymbolicLink() || initial.nlink !== 1 || initial.size > limit) fault('A backup file is linked, is not a regular file, or exceeds its size limit.');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.nlink !== 1 || before.dev !== initial.dev || before.ino !== initial.ino || before.size > limit) fault('A backup file changed while it was being opened.');
    const bytes = readFileSync(fd), after = fstatSync(fd);
    if (bytes.length > limit || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) fault('A backup file changed while it was being read. Retry while the workspace is idle.');
    return bytes;
  } finally { closeSync(fd); }
}

function requireIdleOwner(db: DatabaseSync, ownerId: string) {
  if (!uuid.test(ownerId)) fault('The local workspace owner identity is invalid.');
  if (db.prepare('SELECT 1 FROM projects WHERE owner_id<>? LIMIT 1').get(ownerId)
    || db.prepare('SELECT 1 FROM provider_connections WHERE owner_id<>? LIMIT 1').get(ownerId)
    || db.prepare('SELECT 1 FROM external_test_offices WHERE owner_id<>? LIMIT 1').get(ownerId)) fault('This database contains another owner’s records and cannot be exported as this workspace.');
  if (db.prepare("SELECT 1 FROM runs WHERE status IN ('starting','running') LIMIT 1").get()
    || db.prepare("SELECT 1 FROM external_test_runs WHERE status='working' LIMIT 1").get()) fault('Finish or cancel active runs and assisted-test claims before creating a portable backup.');
}

/** Mutates only the disposable snapshot, never the original workspace. */
function sanitizeSnapshot(db: DatabaseSync) {
  db.exec('PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; BEGIN IMMEDIATE');
  try {
    if (tableExists(db, 'desktop_workflows')) {
      const columns = new Set(db.prepare('PRAGMA table_info(desktop_workflows)').all().map(row => row.name));
      if (['project_id', 'task_id', 'owner_id', 'run_id', 'worker_id', 'status', 'created_at'].every(column => columns.has(column))) {
        // Local execution metadata and consent do not transfer. Every restored
        // build therefore needs fresh review, even if its historical Result was
        // accepted. Keeping Done after dropping its definition fence would let a
        // later task edit inherit that acceptance without any current evidence.
        db.exec(`UPDATE tasks AS t SET status='failed' WHERE EXISTS(
          SELECT 1 FROM desktop_workflows f JOIN projects p ON p.id=f.project_id AND p.owner_id=f.owner_id
          WHERE f.project_id=t.project_id AND f.task_id=t.id
        )`);
      }
      db.exec('DROP TABLE desktop_workflows');
    }
    db.exec(`DROP TRIGGER IF EXISTS desktop_task_definition_revision_insert;
      DROP TRIGGER IF EXISTS desktop_task_definition_revision_update;
      DROP TRIGGER IF EXISTS desktop_task_definition_revision_delete;
      DROP TRIGGER IF EXISTS desktop_project_definition_revision_insert;
      DROP TRIGGER IF EXISTS desktop_project_definition_revision_update;
      DROP TRIGGER IF EXISTS desktop_project_definition_revision_delete;
      DROP TABLE IF EXISTS desktop_task_definition_revisions;
      DROP TABLE IF EXISTS desktop_project_definition_revisions;`);
    if (tableExists(db, 'desktop_approval_bindings')) db.exec('DROP TABLE desktop_approval_bindings');
    if (tableExists(db, 'desktop_connections')) db.exec('DROP TABLE desktop_connections');
    // Transport receipts and pending/unconsumed consent cannot authorize another computer.
    db.exec("DELETE FROM task_run_requests; DELETE FROM approvals WHERE consumed_run_id IS NULL AND status<>'rejected' AND NOT EXISTS(SELECT 1 FROM external_test_runs e WHERE e.approval_id=approvals.id);");
    db.exec("UPDATE tasks SET status='queued' WHERE status='needs_approval'; UPDATE tasks SET status='failed' WHERE status='running';");
    db.exec("UPDATE workers SET connection_id=NULL,status=CASE WHEN status IN ('working','waiting_approval') THEN 'idle' ELSE status END,current_task=NULL;");
    db.exec('DELETE FROM provider_connections; UPDATE runs SET provider_session_id=NULL,cursor=NULL;');
    if (db.prepare('PRAGMA foreign_key_check').all().length) fault('The portable snapshot failed its foreign-key check.');
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  // Deleted encrypted credentials must not survive in freelist pages or a WAL.
  db.exec('PRAGMA journal_mode=DELETE; VACUUM;');
}

function collectWorkspaceFiles(dataDirectory: string, db: DatabaseSync) {
  const files: BackupEntry[] = [], names = new Map<string, string>();
  let bytes = 0, excludedPaths = 0;
  const workspace = join(dataDirectory, 'workspaces');
  if (!existsSync(workspace)) return { files, excludedPaths };
  privateDirectory(workspace);
  const scopes = db.prepare('SELECT id,project_id FROM workers ORDER BY project_id,id').all();
  function remember(path: string) {
    const parts = path.split('/');
    for (let index = 1; index <= parts.length; index++) {
      const prefix = parts.slice(0, index).join('/'), folded = prefix.normalize('NFC').toLowerCase();
      const prior = names.get(folded);
      if (prior && prior !== prefix) fault('Workspace paths collide on a case-insensitive filesystem. Rename them before backing up.');
      names.set(folded, prefix);
    }
  }
  function walk(directory: string, prefix: string, depth: number) {
    if (depth > 24) fault('The workspace directory nesting exceeds the portable backup limit.');
    privateDirectory(directory);
    for (const name of readdirSync(directory).sort()) {
      if (excludedPart(name)) { excludedPaths++; continue; }
      if (!safePart(name)) fault('A workspace filename is not portable to Windows, macOS and Linux. Rename it before backing up.');
      const path = join(directory, name), archived = `${prefix}/${name}`, stat = lstatSync(path);
      if (stat.isSymbolicLink()) fault('Workspace symbolic links are not included in portable backups. Remove the link or copy its intended content into a regular file.');
      remember(archived);
      if (stat.isDirectory()) walk(path, archived, depth + 1);
      else {
        if (files.length >= portableBackupLimits.files) fault('The workspace has too many files for a portable backup.');
        const content = regularFile(path, portableBackupLimits.fileBytes);
        bytes += content.length;
        if (bytes > portableBackupLimits.workspaceBytes) fault('The workspace files exceed the portable backup size limit.');
        files.push(entry(archived, content));
      }
    }
  }
  for (const scope of scopes) {
    const project = String(scope.project_id), worker = String(scope.id);
    if (!uuid.test(project) || !uuid.test(worker)) fault('A worker has an invalid portable workspace identity.');
    const directory = join(workspace, project, worker);
    if (existsSync(directory)) walk(directory, `workspaces/${project}/${worker}`, 0);
  }
  return { files, excludedPaths };
}

function summary(db: DatabaseSync, archivePath: string, workspaceFiles: number, excludedPaths: number): PortableBackupSummary {
  return { archivePath, projects: Number(db.prepare('SELECT count(*) AS count FROM projects').get()!.count), workers: Number(db.prepare('SELECT count(*) AS count FROM workers').get()!.count), workspaceFiles, excludedPaths, reconnectRequired: true };
}

/** Data-only, passphrase-encrypted export. Call while native work and maintenance are idle. */
export async function createPortableBackup(options: CreatePortableBackupOptions): Promise<PortableBackupSummary> {
  const salt = randomBytes(saltBytes), key = await passphraseKey(options.passphrase, salt);
  let staging: string | undefined;
  try {
    const dataDirectory = privateDirectory(options.dataDirectory), archivePath = resolve(options.archivePath);
    if (!isAbsolute(options.archivePath)) fault('Choose an absolute backup filename.');
    privateDirectory(dirname(archivePath));
    if (existsSync(archivePath)) fault('This backup filename already exists. Choose a new filename; backups are never overwritten.');
    const sourceFile = options.database.prepare('PRAGMA database_list').all().find(row => row.name === 'main')?.file;
    if (typeof sourceFile !== 'string' || !sourceFile || realpathSync(sourceFile) !== realpathSync(join(dataDirectory, 'office.sqlite'))) fault('The backup database does not belong to this local data directory.');
    requireIdleOwner(options.database, options.userId);
    staging = mkdtempSync(join(dataDirectory, '.portable-backup-'));
    const snapshotPath = join(staging, 'office.sqlite');
    options.database.prepare('VACUUM INTO ?').run(snapshotPath);
    const snapshot = new DatabaseSync(snapshotPath);
    let result: PortableBackupSummary;
    try {
      requireIdleOwner(snapshot, options.userId); sanitizeSnapshot(snapshot);
      const { files, excludedPaths } = collectWorkspaceFiles(dataDirectory, snapshot);
      const payload: BackupPayload = { format: 'agent-office-data-backup', version: 1, createdAt: new Date().toISOString(), appVersion: options.appVersion?.slice(0, 80) ?? 'unknown', ownerId: options.userId, excludedPaths, database: entry('office.sqlite', regularFile(snapshotPath, portableBackupLimits.databaseBytes)), files };
      const plaintext = Buffer.from(JSON.stringify(payload));
      if (plaintext.length > portableBackupLimits.payloadBytes) fault('The portable backup payload exceeds its size limit.');
      const nonce = randomBytes(nonceBytes), cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(magic);
      const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const archive = Buffer.concat([magic, salt, nonce, cipher.getAuthTag(), encrypted]);
      if (archive.length > portableBackupLimits.archiveBytes) fault('The encrypted backup exceeds its size limit.');
      const fd = openSync(archivePath, 'wx', 0o600);
      try { writeFileSync(fd, archive); fsyncSync(fd); }
      catch (error) { rmSync(archivePath, { force: true }); throw error; }
      finally { closeSync(fd); }
      result = summary(snapshot, archivePath, files.length, excludedPaths);
    } finally { snapshot.close(); }
    return result;
  } finally { key.fill(0); if (staging) rmSync(staging, { recursive: true, force: true }); }
}

function decodeEntry(value: unknown, path: string, maximum: number): { entry: BackupEntry; bytes: Buffer } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fault('The backup contains an invalid file entry.');
  const entry = value as Partial<BackupEntry>;
  if (Object.keys(entry).sort().join(',') !== 'bytes,content,path,sha256' || entry.path !== path || typeof entry.bytes !== 'number' || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || entry.bytes > maximum || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256) || typeof entry.content !== 'string' || entry.content.length !== Math.ceil(entry.bytes / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(entry.content)) fault('The backup contains invalid or oversized file metadata.');
  const bytes = Buffer.from(entry.content, 'base64');
  if (bytes.length !== entry.bytes || bytes.toString('base64') !== entry.content || digest(bytes) !== entry.sha256) fault('A backup file failed its content integrity check.');
  return { entry: entry as BackupEntry, bytes };
}

function decodePayload(plaintext: Buffer): { payload: BackupPayload; database: Buffer; files: { entry: BackupEntry; bytes: Buffer }[] } {
  let parsed: unknown;
  try { parsed = JSON.parse(plaintext.toString('utf8')); } catch { fault('The decrypted backup does not contain valid JSON.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fault('The backup manifest is invalid.');
  const data = parsed as Partial<BackupPayload>;
  if (Object.keys(data).sort().join(',') !== 'appVersion,createdAt,database,excludedPaths,files,format,ownerId,version' || data.format !== 'agent-office-data-backup' || data.version !== 1 || typeof data.ownerId !== 'string' || !uuid.test(data.ownerId) || typeof data.appVersion !== 'string' || data.appVersion.length > 80 || typeof data.createdAt !== 'string' || !Number.isFinite(Date.parse(data.createdAt)) || !Number.isSafeInteger(data.excludedPaths) || Number(data.excludedPaths) < 0 || !Array.isArray(data.files) || data.files.length > portableBackupLimits.files) fault('This backup version or manifest is unsupported.');
  const database = decodeEntry(data.database, 'office.sqlite', portableBackupLimits.databaseBytes).bytes;
  const seen = new Map<string, string>(), leaves = new Set<string>();
  let size = 0;
  const files = (data.files as BackupEntry[]).map(value => {
    if (!value || typeof value.path !== 'string' || value.path.length > 3_000) fault('A workspace backup path is invalid.');
    const parts = value.path.split('/');
    if (parts.length < 4 || parts.length > 28 || parts[0] !== 'workspaces' || !uuid.test(parts[1]!) || !uuid.test(parts[2]!) || parts.some(part => !safePart(part)) || parts.slice(3).some(excludedPart)) fault('The backup contains an unsafe or excluded workspace path.');
    for (let index = 1; index <= parts.length; index++) {
      const prefix = parts.slice(0, index).join('/'), folded = prefix.normalize('NFC').toLowerCase(), previous = seen.get(folded);
      if (previous && previous !== prefix || leaves.has(folded) || index === parts.length && previous) fault('The backup contains colliding, duplicate or overlapping workspace paths.');
      seen.set(folded, prefix);
    }
    leaves.add(value.path.normalize('NFC').toLowerCase());
    const decoded = decodeEntry(value, value.path, portableBackupLimits.fileBytes);
    size += decoded.bytes.length;
    if (size > portableBackupLimits.workspaceBytes) fault('The restored workspace files exceed their size limit.');
    return decoded;
  });
  return { payload: data as BackupPayload, database, files };
}

function trustedSchema(db: DatabaseSync) {
  return JSON.stringify(db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all());
}

function validateDatabase(db: DatabaseSync, trusted: DatabaseSync, ownerId: string) {
  if (trustedSchema(db) !== trustedSchema(trusted)) fault('The backup database schema does not match this app. Restore with a compatible application version.');
  const revisions = (value: DatabaseSync) => JSON.stringify(value.prepare('SELECT name,sha256 FROM _desktop_schema_migrations ORDER BY name').all());
  if (revisions(db) !== revisions(trusted)) fault('The backup migration history does not match this application version.');
  const integrity = db.prepare('PRAGMA integrity_check').all();
  if (integrity.length !== 1 || integrity[0]!.integrity_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').all().length) fault('The backup database failed its integrity checks.');
  requireIdleOwner(db, ownerId);
  if (db.prepare('SELECT 1 FROM provider_connections LIMIT 1').get() || db.prepare('SELECT 1 FROM workers WHERE connection_id IS NOT NULL LIMIT 1').get() || db.prepare('SELECT 1 FROM runs WHERE provider_session_id IS NOT NULL OR cursor IS NOT NULL LIMIT 1').get() || db.prepare('SELECT 1 FROM task_run_requests LIMIT 1').get()) fault('This backup still contains connection credentials, execution handles or transport receipts.');
}

/** Restores into a brand-new directory. An existing destination is never modified. */
export async function restorePortableBackup(options: RestorePortableBackupOptions): Promise<PortableBackupSummary> {
  if (!isAbsolute(options.archivePath) || !isAbsolute(options.destinationDirectory)) fault('Choose absolute backup and destination paths.');
  const destination = resolve(options.destinationDirectory), parent = privateDirectory(dirname(destination));
  if (existsSync(destination)) fault('Choose a new, nonexistent destination directory. Existing workspaces are never replaced or merged.');
  const archive = regularFile(options.archivePath, portableBackupLimits.archiveBytes);
  if (archive.length <= headerBytes || !archive.subarray(0, magic.length).equals(magic)) fault('This is not a supported Agent Office encrypted backup.');
  const salt = archive.subarray(magic.length, magic.length + saltBytes), nonce = archive.subarray(magic.length + saltBytes, magic.length + saltBytes + nonceBytes), tag = archive.subarray(headerBytes - tagBytes, headerBytes);
  const key = await passphraseKey(options.passphrase, salt);
  let staging: string | undefined;
  try {
    let plaintext = Buffer.alloc(0);
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, nonce);
      decipher.setAAD(magic); decipher.setAuthTag(tag);
      plaintext = Buffer.concat([decipher.update(archive.subarray(headerBytes)), decipher.final()]);
    } catch { fault('The backup passphrase is incorrect or the encrypted file is damaged. Nothing was restored.'); }
    if (plaintext.length > portableBackupLimits.payloadBytes) fault('The decrypted backup exceeds its payload size limit.');
    const decoded = decodePayload(plaintext);
    staging = mkdtempSync(join(parent, '.agent-office-restore-'));
    loadDesktopConfiguration(staging, options.secretStorage);
    const snapshotPath = join(staging, 'office.sqlite');
    writeFileSync(snapshotPath, decoded.database, { flag: 'wx', mode: 0o600 });
    const snapshot = new DatabaseSync(snapshotPath, { readOnly: true }), trusted = openDesktopDatabase(':memory:', options.migrationsDirectory);
    let result: PortableBackupSummary;
    try {
      validateDatabase(snapshot, trusted.sqlite, decoded.payload.ownerId);
      for (const file of decoded.files) {
        const parts = file.entry.path.split('/');
        if (!snapshot.prepare('SELECT 1 FROM workers w JOIN projects p ON p.id=w.project_id WHERE w.project_id=? AND w.id=? AND p.owner_id=?').get(parts[1]!, parts[2]!, decoded.payload.ownerId)) fault('A backup workspace file belongs to an unknown worker or office.');
        const target = join(staging, ...parts), path = relative(staging, target);
        if (path.startsWith('..' + sep) || path === '..' || isAbsolute(path)) fault('A backup workspace path escapes its destination.');
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        writeFileSync(target, file.bytes, { flag: 'wx', mode: 0o600 });
      }
      result = summary(snapshot, resolve(options.archivePath), decoded.files.length, decoded.payload.excludedPaths);
    } finally { snapshot.close(); trusted.close(); }
    // Bootstrap a new local key using the target computer's own OS secret store.
    // Owner UUID is data identity, not a login credential; retaining it preserves
    // immutable assisted-test-office records and all existing project ownership.
    const filename = join(staging, 'desktop-config.json');
    const config = JSON.parse(readFileSync(filename, 'utf8')) as { userId: string };
    config.userId = decoded.payload.ownerId;
    const fd = openSync(filename, 'w', 0o600);
    try { writeFileSync(fd, JSON.stringify(config, null, 2) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
    if (existsSync(destination)) fault('The restore destination appeared while the backup was being checked. Nothing was replaced.');
    renameSync(staging, destination); staging = undefined;
    return result;
  } finally { key.fill(0); if (staging) rmSync(staging, { recursive: true, force: true }); }
}
