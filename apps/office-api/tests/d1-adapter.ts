import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

interface TestD1Result<T = Record<string, unknown>> {
  success: true;
  results: T[];
  meta: { changes: number; duration: number; last_row_id: number; rows_read: number; rows_written: number; changed_db: boolean; size_after: number; served_by: string; };
}

function binding(value: unknown): SQLInputValue {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return value;
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new TypeError('Test D1 bindings must be null, strings, numbers, or bytes.');
}

class TestStatement {
  constructor(readonly database: DatabaseSync, readonly sql: string, readonly values: SQLInputValue[] = []) {}

  bind(...values: unknown[]) { return new TestStatement(this.database, this.sql, values.map(binding)); }

  execute<T = Record<string, unknown>>(): TestD1Result<T> {
    const before = Number(this.database.prepare('SELECT total_changes() AS count').get()!.count);
    const rows = this.database.prepare(this.sql).all(...this.values).map((row) => ({ ...row })) as T[];
    const after = Number(this.database.prepare('SELECT total_changes() AS count').get()!.count);
    const changes = after - before;
    return {
      success: true,
      results: rows,
      meta: {
        changes,
        duration: 0,
        last_row_id: Number(this.database.prepare('SELECT last_insert_rowid() AS id').get()!.id),
        rows_read: rows.length,
        rows_written: changes,
        changed_db: changes > 0,
        size_after: 0,
        served_by: 'node-sqlite-test',
      },
    };
  }

  async all<T = Record<string, unknown>>() { return this.execute<T>(); }
  async run<T = Record<string, unknown>>() { return this.execute<T>(); }
  async first<T = Record<string, unknown>>(columnName?: string): Promise<T | null> {
    const first = this.execute<Record<string, unknown>>().results[0];
    if (!first) return null;
    return (columnName === undefined ? first : first[columnName]) as T;
  }
  async raw(options?: { columnNames?: boolean }) {
    const statement = this.database.prepare(this.sql);
    const columns = statement.columns().map((column) => column.name);
    const rows = this.execute<Record<string, unknown>>().results.map((row) => columns.map((column) => row[column]));
    return options?.columnNames ? [columns, ...rows] : rows;
  }
}

/** Real SQLite execution with D1's prepared-statement shape and atomic batches. */
export function createTestDatabase(options: { migrate?: boolean } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  if (options.migrate !== false) {
    const directory = fileURLToPath(new URL('../drizzle/', import.meta.url));
    const migrations = readdirSync(directory).filter((name) => name.endsWith('.sql')).sort();
    if (migrations.length === 0) throw new Error('No generated D1 migration files found.');
    for (const filename of migrations) sqlite.exec(readFileSync(join(directory, filename), 'utf8'));
  }
  const d1 = {
    prepare(sql: string) { return new TestStatement(sqlite, sql); },
    async batch<T = Record<string, unknown>>(statements: TestStatement[]) {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map((statement) => statement.execute<T>());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    async exec(sql: string) { sqlite.exec(sql); return { count: 1, duration: 0 }; },
    async dump() { throw new Error('Not supported by the test adapter.'); },
  };
  return { db: d1 as unknown as D1Database, sqlite, close: () => sqlite.close() };
}
