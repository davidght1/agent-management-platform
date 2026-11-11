import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

interface LocalD1Result<T = Record<string, unknown>> {
  success: true;
  results: T[];
  meta: { changes: number; duration: number; last_row_id: number; rows_read: number; rows_written: number; changed_db: boolean; size_after: number; served_by: string; };
}

function binding(value: unknown): SQLInputValue {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return value;
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new TypeError('SQLite bindings must be null, strings, numbers or bytes.');
}

class LocalStatement {
  constructor(readonly database: DatabaseSync, readonly sql: string, readonly values: SQLInputValue[] = []) {}
  bind(...values: unknown[]) { return new LocalStatement(this.database, this.sql, values.map(binding)); }
  execute<T = Record<string, unknown>>(): LocalD1Result<T> {
    const before = Number(this.database.prepare('SELECT total_changes() AS count').get()!.count);
    const rows = this.database.prepare(this.sql).all(...this.values).map(row => ({ ...row })) as T[];
    const changes = Number(this.database.prepare('SELECT total_changes() AS count').get()!.count) - before;
    return { success: true, results: rows, meta: { changes, duration: 0, last_row_id: Number(this.database.prepare('SELECT last_insert_rowid() AS id').get()!.id), rows_read: rows.length, rows_written: changes, changed_db: changes > 0, size_after: 0, served_by: 'desktop-sqlite' } };
  }
  async all<T = Record<string, unknown>>() { return this.execute<T>(); }
  async run<T = Record<string, unknown>>() { return this.execute<T>(); }
  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    const row = this.execute<Record<string, unknown>>().results[0];
    return row ? (column === undefined ? row : row[column]) as T : null;
  }
  async raw(options?: { columnNames?: boolean }) {
    const columns = this.database.prepare(this.sql).columns().map(column => column.name);
    const rows = this.execute<Record<string, unknown>>().results.map(row => columns.map(column => row[column]));
    return options?.columnNames ? [columns, ...rows] : rows;
  }
}

const journal = '_desktop_schema_migrations';
const desktopMigration = 'desktop_native_runtimes_v1';
const providerValues = ['openai', 'anthropic', 'gemini', 'ollama'];
const runtimeValues = ['chat', 'codex', 'claude-managed', 'desktop-codex', 'desktop-claude', 'ollama'];
const extensionHash = createHash('sha256').update(JSON.stringify({ revision: desktopMigration, providerValues, runtimeValues })).digest('hex');
const quote = (identifier: string) => `"${identifier.replaceAll('"', '""')}"`;
interface SchemaObject { type: string; name: string; tbl_name: string; sql: string; }

function extendCheck(sql: string, name: string, original: string[], extended: string[]) {
  const expression = new RegExp(`(CONSTRAINT\\s+["\x60]${name}["\x60]\\s+CHECK\\([^)]*\\bIN\\s*\\()([^)]*)(\\)\\))`, 'i');
  const found = expression.exec(sql);
  if (!found) throw new Error(`Desktop migration cannot find the expected ${name} constraint.`);
  const values = [...found[2]!.matchAll(/'([^']+)'/g)].map(match => match[1]);
  if (JSON.stringify(values) !== JSON.stringify(original)) throw new Error(`Desktop migration found an unsupported ${name} definition.`);
  return sql.replace(expression, (_match, prefix: string, _values: string, suffix: string) => prefix + extended.map(value => `'${value}'`).join(', ') + suffix);
}

/** Rebuilds only the local SQLite copies. Immutable hosted D1 SQL stays unchanged. */
function extendDesktopEnums(sqlite: DatabaseSync) {
  const tables = ['provider_connections', 'workers', 'runs'];
  const objects = sqlite.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND type IN ('index','trigger','view') ORDER BY type,name").all() as unknown as SchemaObject[];
  // Triggers on other tables also refer to workers/runs. Recreate them only after
  // all final names exist so ALTER TABLE never validates a partially rebuilt schema.
  for (const item of objects.filter(item => item.type === 'trigger' || item.type === 'view')) sqlite.exec(`DROP ${item.type.toUpperCase()} ${quote(item.name)}`);
  for (const table of tables) {
    const row = sqlite.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?").get(table);
    if (typeof row?.sql !== 'string') throw new Error(`Desktop migration is missing ${table}.`);
    let sql = row.sql;
    if (table === 'provider_connections' || table === 'runs') sql = extendCheck(sql, `${table}_provider_valid`, providerValues.slice(0, 3), providerValues);
    if (table === 'workers' || table === 'runs') sql = extendCheck(sql, `${table}_runtime_valid`, runtimeValues.slice(0, 3), runtimeValues);
    const temporary = `__desktop_new_${table}`;
    sql = sql.replace(/^CREATE TABLE\s+(?:"[^"]+"|`[^`]+`|\w+)/i, `CREATE TABLE ${quote(temporary)}`);
    sql = sql.replaceAll(`"${table}".`, `${quote(temporary)}.`).replaceAll(`\`${table}\`.`, `${quote(temporary)}.`);
    sqlite.exec(sql);
    const columns = sqlite.prepare(`PRAGMA table_info(${quote(table)})`).all().map(column => quote(String(column.name))).join(',');
    sqlite.exec(`INSERT INTO ${quote(temporary)} (${columns}) SELECT ${columns} FROM ${quote(table)}`);
  }
  for (const table of [...tables].reverse()) sqlite.exec(`DROP TABLE ${quote(table)}`);
  for (const table of tables) sqlite.exec(`ALTER TABLE ${quote(`__desktop_new_${table}`)} RENAME TO ${quote(table)}`);
  for (const item of objects.filter(item => item.type === 'index' && tables.includes(item.tbl_name))) sqlite.exec(item.sql);
  for (const item of objects.filter(item => item.type === 'view' || item.type === 'trigger')) sqlite.exec(item.sql);
}

function migrate(sqlite: DatabaseSync, filePath: string, migrationsDirectory: string): string | undefined {
  const sources = readdirSync(migrationsDirectory).filter(name => /^\d{4}_.+\.sql$/.test(name)).sort().map(name => {
    const sql = readFileSync(join(migrationsDirectory, name), 'utf8');
    return { name, sql, hash: createHash('sha256').update(sql).digest('hex') };
  });
  if (!sources.length) throw new Error('The desktop package is missing its office database migrations.');
  const recorded = sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name=?").get(journal);
  if (!recorded && sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' LIMIT 1").get()) {
    throw new Error('This database has no desktop migration record. Import it explicitly; it will not be reseeded or overwritten.');
  }
  sqlite.exec(`CREATE TABLE IF NOT EXISTS ${quote(journal)} (name TEXT PRIMARY KEY NOT NULL, sha256 TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);
  const applied = new Map(sqlite.prepare(`SELECT name,sha256 FROM ${quote(journal)}`).all().map(row => [String(row.name), String(row.sha256)]));
  for (const source of sources) if (applied.has(source.name) && applied.get(source.name) !== source.hash) throw new Error(`Previously applied migration ${source.name} changed. Restore the original migration file.`);
  if (applied.has(desktopMigration) && applied.get(desktopMigration) !== extensionHash) throw new Error('The applied desktop schema revision does not match this app.');
  const pending = sources.filter(source => !applied.has(source.name));
  if (!pending.length && applied.has(desktopMigration)) return;
  let backupPath: string | undefined;
  if (filePath !== ':memory:' && statSync(filePath).size > 0 && sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='projects'").get()) {
    backupPath = `${filePath}.backup-${Date.now()}-${randomUUID()}.sqlite`;
    sqlite.prepare('VACUUM INTO ?').run(backupPath);
    chmodSync(backupPath, 0o600);
  }
  // foreign_keys cannot be toggled inside a transaction. Disable only for this
  // local, atomic schema rebuild; explicitly validate and restore before return.
  sqlite.exec('PRAGMA foreign_keys=OFF');
  sqlite.exec('BEGIN IMMEDIATE');
  try {
    const mark = sqlite.prepare(`INSERT INTO ${quote(journal)} (name,sha256) VALUES (?,?)`);
    for (const source of pending) { sqlite.exec(source.sql); mark.run(source.name, source.hash); }
    if (!applied.has(desktopMigration)) { extendDesktopEnums(sqlite); mark.run(desktopMigration, extensionHash); }
    const invalid = sqlite.prepare('PRAGMA foreign_key_check').all();
    if (invalid.length) throw new Error('Desktop database migration failed its foreign key check. The original database was preserved.');
    sqlite.exec('COMMIT');
  } catch (error) {
    sqlite.exec('ROLLBACK');
    throw error;
  } finally { sqlite.exec('PRAGMA foreign_keys=ON'); }
  return backupPath;
}

/** Persistent local office database with the same D1 request shape as the Site. */
export function openDesktopDatabase(filePath: string, migrationsDirectory: string) {
  const path = filePath === ':memory:' ? filePath : resolve(filePath);
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const existed = path !== ':memory:' && existsSync(path);
  const sqlite = new DatabaseSync(path);
  try {
    if (path !== ':memory:') chmodSync(path, 0o600);
    sqlite.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON');
    const backupPath = migrate(sqlite, path, migrationsDirectory);
    if (path !== ':memory:') sqlite.exec('PRAGMA journal_mode=WAL');
    let closed = false;
    const d1 = {
      prepare(sql: string) { return new LocalStatement(sqlite, sql); },
      async batch<T = Record<string, unknown>>(statements: LocalStatement[]) {
        sqlite.exec('BEGIN IMMEDIATE');
        try { const results = statements.map(statement => statement.execute<T>()); sqlite.exec('COMMIT'); return results; }
        catch (error) { sqlite.exec('ROLLBACK'); throw error; }
      },
      async exec(sql: string) { sqlite.exec(sql); return { count: 1, duration: 0 }; },
      async dump() { throw new Error('Use the desktop database backup/export command.'); },
    };
    return { db: d1 as unknown as D1Database, sqlite, backupPath, existed, close() { if (closed) return; closed = true; if (path !== ':memory:') sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE)'); sqlite.close(); } };
  } catch (error) { sqlite.close(); throw error; }
}
