import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations, MigrationIntegrityError } from "../src/index.js";

const connectionString = process.env.TEST_DATABASE_URL;
const describeDatabase = connectionString ? describe : describe.skip;

describeDatabase("PostgreSQL foundation (requires TEST_DATABASE_URL)", () => {
  const schema = `amp_test_${randomUUID().replaceAll("-", "")}`;
  let pool: Pool;
  let client: PoolClient;
  let schemaCreated = false;

  beforeAll(async () => {
    pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 10_000 });
    client = await pool.connect();
    await client.query(`CREATE SCHEMA "${schema}"`);
    schemaCreated = true;
    await client.query(`SET search_path TO "${schema}"`);
    await applyMigrations(client);
  }, 30_000);

  afterAll(async () => {
    if (client) {
      try {
        if (schemaCreated) await client.query(`DROP SCHEMA "${schema}" CASCADE`);
      } finally {
        client.release();
      }
    }
    if (pool) await pool.end();
  });

  async function installation() {
    const typeKey = `test.${randomUUID()}`;
    await client.query("INSERT INTO agent_types (key, display_name, supported_platforms) VALUES ($1, 'Test', ARRAY['linux'])", [typeKey]);
    const agent = await client.query<{ id: string }>("INSERT INTO agents (name, type_key) VALUES ('Test agent', $1) RETURNING id", [typeKey]);
    const machine = await client.query<{ id: string }>("INSERT INTO machines (computer_name, platform, operating_system) VALUES ('test-host', 'linux', 'Linux test') RETURNING id");
    const agentId = agent.rows[0]!.id;
    const machineId = machine.rows[0]!.id;
    const installed = await client.query<{ id: string }>("INSERT INTO agent_installations (agent_id, machine_id) VALUES ($1, $2) RETURNING id", [agentId, machineId]);
    return { agentId, machineId, installationId: installed.rows[0]!.id };
  }

  it("applies all tables and records migrations idempotently", async () => {
    const result = await applyMigrations(client);
    expect(result.applied).toEqual([]);
    expect(result.skipped).toEqual(["0001_foundation.sql"]);
    const tables = await client.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = $1",
      [schema],
    );
    expect(tables.rows.map((row) => row.table_name)).toEqual(expect.arrayContaining([
      "users", "agents", "machines", "agent_installations", "agent_configurations",
      "heartbeats", "logs", "commands", "command_results", "command_attempts",
    ]));
  });

  it("prevents duplicate installations and references to another agent's configuration", async () => {
    const first = await installation();
    const second = await installation();
    await expect(client.query("INSERT INTO agent_installations (agent_id, machine_id) VALUES ($1, $2)", [first.agentId, first.machineId]))
      .rejects.toMatchObject({ code: "23505" });
    const config = await client.query<{ id: string }>("INSERT INTO agent_configurations (agent_id, revision) VALUES ($1, 1) RETURNING id", [second.agentId]);
    await expect(client.query("UPDATE agent_installations SET desired_configuration_id = $1 WHERE id = $2", [config.rows[0]!.id, first.installationId]))
      .rejects.toMatchObject({ code: "23503" });
  });

  it("stores credential digests and makes configuration revisions immutable", async () => {
    const fixture = await installation();
    await expect(client.query("INSERT INTO agent_credentials (installation_id, token_digest, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [fixture.installationId, Buffer.from("short-plaintext")]))
      .rejects.toMatchObject({ code: "23514" });
    await client.query("INSERT INTO agent_credentials (installation_id, token_digest, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [fixture.installationId, randomBytes(32)]);
    const config = await client.query<{ id: string; type_version: string; instructions: string }>(
      "INSERT INTO agent_configurations (agent_id, revision, type_version, instructions) VALUES ($1, 1, '1.2.3', 'Inspect inventory only') RETURNING id, type_version, instructions",
      [fixture.agentId],
    );
    expect(config.rows[0]).toMatchObject({ type_version: "1.2.3", instructions: "Inspect inventory only" });
    await expect(client.query("UPDATE agent_configurations SET configuration = '{\"changed\":true}' WHERE id = $1", [config.rows[0]!.id]))
      .rejects.toMatchObject({ code: "P0001" });
    await expect(client.query("UPDATE agent_configurations SET instructions = 'Run arbitrary work' WHERE id = $1", [config.rows[0]!.id]))
      .rejects.toMatchObject({ code: "P0001" });
    await expect(client.query("UPDATE agent_configurations SET type_version = '2.0.0' WHERE id = $1", [config.rows[0]!.id]))
      .rejects.toMatchObject({ code: "P0001" });
  });

  it("binds results to a command attempt and rejects terminal commands without a finish time", async () => {
    const fixture = await installation();
    const command = await client.query<{ id: string }>(
      "INSERT INTO commands (installation_id, command_type, idempotency_key, expires_at) VALUES ($1, 'test.inspect', $2, now() + interval '1 hour') RETURNING id",
      [fixture.installationId, randomUUID()],
    );
    const commandId = command.rows[0]!.id;
    await expect(client.query("UPDATE commands SET status = 'succeeded' WHERE id = $1", [commandId]))
      .rejects.toMatchObject({ code: "23514" });
    const attempt = await client.query<{ lease_id: string }>(
      "INSERT INTO command_attempts (command_id, attempt_number, lease_expires_at) VALUES ($1, 1, now() + interval '1 minute') RETURNING lease_id",
      [commandId],
    );
    await expect(client.query("INSERT INTO command_results (command_id, attempt_number, lease_id, status) VALUES ($1, 1, $2, 'succeeded')", [commandId, randomUUID()]))
      .rejects.toMatchObject({ code: "23503" });
    const lease = attempt.rows[0]!.lease_id;
    await client.query("INSERT INTO command_results (command_id, attempt_number, lease_id, status) VALUES ($1, 1, $2, 'succeeded')", [commandId, lease]);
    await expect(client.query("INSERT INTO command_results (command_id, attempt_number, lease_id, status) VALUES ($1, 1, $2, 'succeeded')", [commandId, lease]))
      .rejects.toMatchObject({ code: "23505" });
  });

  it("does not allow enrollment completion for a different agent", async () => {
    const first = await installation();
    const second = await installation();
    await expect(client.query(
      "INSERT INTO enrollment_tokens (agent_id, token_digest, expires_at, used_at, consumed_installation_id) VALUES ($1, $2, now() + interval '1 hour', now(), $3)",
      [first.agentId, randomBytes(32), second.installationId],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("enforces the pinned enrollment machine and known applied configuration revisions", async () => {
    const fixture = await installation();
    const machine = await client.query<{ id: string }>("INSERT INTO machines (computer_name, platform, operating_system) VALUES ('another-host', 'linux', 'Linux test') RETURNING id");
    const otherInstallation = await client.query<{ id: string }>("INSERT INTO agent_installations (agent_id, machine_id) VALUES ($1, $2) RETURNING id", [fixture.agentId, machine.rows[0]!.id]);
    await expect(client.query(
      "INSERT INTO enrollment_tokens (agent_id, machine_id, token_digest, expires_at, used_at, consumed_installation_id) VALUES ($1, $2, $3, now() + interval '1 hour', now(), $4)",
      [fixture.agentId, fixture.machineId, randomBytes(32), otherInstallation.rows[0]!.id],
    )).rejects.toMatchObject({ code: "23503" });
    await expect(client.query("UPDATE agent_installations SET applied_configuration_revision = 999 WHERE id = $1", [fixture.installationId]))
      .rejects.toMatchObject({ code: "23503" });
  });

  it("fails safely when an applied migration has changed", async () => {
    const directory = await mkdtemp(join(tmpdir(), "amp-migration-"));
    try {
      const filename = "0001_foundation.sql";
      const original = await readFile(fileURLToPath(new URL(`../migrations/${filename}`, import.meta.url)), "utf8");
      await writeFile(join(directory, filename), `${original}\n-- changed after apply\n`);
      await expect(applyMigrations(client, directory)).rejects.toBeInstanceOf(MigrationIntegrityError);
      expect((await client.query("SELECT count(*)::int AS count FROM schema_migrations")).rows[0].count).toBe(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
