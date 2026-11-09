import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool, type PoolClient } from "pg";

const defaultMigrationDirectory = fileURLToPath(new URL("../migrations/", import.meta.url));
const migrationNamePattern = /^\d{4}_[a-z0-9_]+\.sql$/;
const migrationLock = 1875280601;

export interface MigrationSummary {
  applied: string[];
  skipped: string[];
}

export class MigrationIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MigrationIntegrityError";
  }
}

/** The caller owns the connection and must not have an open transaction. */
export async function applyMigrations(
  client: PoolClient,
  migrationDirectory = defaultMigrationDirectory,
): Promise<MigrationSummary> {
  const names = (await readdir(migrationDirectory)).filter((name) => name.endsWith(".sql")).sort();
  if (names.some((name) => !migrationNamePattern.test(name))) {
    throw new MigrationIntegrityError("Migration filenames must use NNNN_lowercase_name.sql.");
  }
  if (new Set(names.map((name) => name.slice(0, 4))).size !== names.length) {
    throw new MigrationIntegrityError("Migration numbers must be unique.");
  }
  const migrations = await Promise.all(names.map(async (name) => {
    const sql = await readFile(join(migrationDirectory, name), "utf8");
    return { name, sql, checksum: createHash("sha256").update(sql).digest("hex") };
  }));
  const summary: MigrationSummary = { applied: [], skipped: [] };
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock($1)", [migrationLock]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name text PRIMARY KEY,
        sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const previous = await client.query<{ name: string; sha256: string }>(
      "SELECT name, sha256 FROM schema_migrations ORDER BY name",
    );
    const stored = new Map(previous.rows.map((row) => [row.name, row.sha256]));
    if (previous.rows.some((row) => !names.includes(row.name))) {
      throw new MigrationIntegrityError("The database contains migrations missing from this checkout.");
    }
    for (const migration of migrations) {
      const existing = stored.get(migration.name);
      if (existing !== undefined) {
        if (existing !== migration.checksum) {
          throw new MigrationIntegrityError(`Applied migration changed: ${migration.name}. Add a new migration instead.`);
        }
        summary.skipped.push(migration.name);
        continue;
      }
      if (previous.rows.some((row) => row.name > migration.name)) {
        throw new MigrationIntegrityError(`Migration is out of order: ${migration.name}.`);
      }
      await client.query(migration.sql);
      await client.query("INSERT INTO schema_migrations (name, sha256) VALUES ($1, $2)", [
        migration.name, migration.checksum,
      ]);
      summary.applied.push(migration.name);
    }
    await client.query("COMMIT");
    return summary;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

export async function runMigrations(connectionString: string): Promise<MigrationSummary> {
  if (connectionString.trim() === "") throw new Error("DATABASE_URL is required.");
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 10_000 });
  try {
    const client = await pool.connect();
    try {
      return await applyMigrations(client);
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}
