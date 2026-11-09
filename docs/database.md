# Database foundation

The initial migration targets PostgreSQL 17. It creates the persistent model; it does not implement application authentication, authorization, enrollment, command delivery or retention jobs. No in-memory database substitutes for production persistence.

## Model

| Tables | Purpose |
| --- | --- |
| `users`, `roles`, `user_roles`, `user_sessions` | Future OIDC identities, role assignments and expiring session digests. Initial roles are admin and viewer; no user is seeded. |
| `agent_types`, `agents` | Extensible type manifests and logical agent definitions. No concrete type is hardcoded or enabled by the migration. |
| `machines`, `agent_installations` | Inventory and a separate runtime identity for each agent–machine pair. Platform, descriptive OS, architecture, IP addresses and versions are reported inventory, not identity proofs. |
| `agent_credentials`, `enrollment_tokens` | Expiring/revocable credential digests and one-use enrollment state. Enrollment consumption must be a transaction in the future API. |
| `agent_configurations` | Immutable, numbered snapshots of type version, instructions, configuration, optional schedule and secret-manager references. Composite foreign keys prevent one agent using another agent's configuration. |
| `heartbeats`, `logs` | Server-received telemetry, reported timestamps and bounded sanitized log messages/metadata. Installation-scoped event UUIDs enable ingestion retry deduplication. Logs are filterable by installation and joined agent/machine, severity and time. A full-text index supports message search. |
| `commands`, `command_attempts`, `command_results` | Durable targeted work, distinct delivery attempts with expiring leases, and a single result per attempt bound to its lease identifier. |
| `audit_events` | Attributed human, installation or system changes with server timestamps. |
| `schema_migrations` | Migration names, SHA-256 checksums and apply times. Created by the migration runner. |

Agent enablement and installation enablement are independent of observed health. The API must derive Offline from server receive time and heartbeat timeout; it must not leave an installation Online forever after the last report. Agent-wide and machine-wide status require aggregation of installation state. Machine agent versions belong to installed runtimes rather than a single ambiguous version column on a machine.

Token columns accept 32-byte digests. This length check does not perform hashing: issuance must generate high-entropy random credentials and store only their SHA-256 digest. Human passwords and raw agent/session/enrollment tokens have no storage column. Configuration and log JSON remain subject to application validation and redaction; database types cannot establish that arbitrary content is free of secrets.

The configuration trigger rejects updates so revision history cannot silently change. Create a new numbered revision, then update installation desired-configuration pointers. Disable users rather than deleting identities referenced by immutable configuration history or audit events. SQL does not automatically update `updated_at`; future repository methods must do so in their transactions.

`agents.instructions` represents the editable definition. Publishing a configuration revision must copy the intended instructions into `agent_configurations.instructions` and set `type_version`; the configuration API maps these immutable snapshot fields to wire `instructions` and `typeVersion`. It must never assemble a historical revision from the mutable agent definition. The `unversioned` database default is a foundation placeholder, not permission to publish an unresolved production type version.

## Migrations

From the repository root, after starting the development PostgreSQL instance:

```sh
export DATABASE_URL='postgresql://amp:amp-local-development@localhost:5432/amp'
npm run db:migrate
```

PowerShell:

```powershell
$env:DATABASE_URL = 'postgresql://amp:amp-local-development@localhost:5432/amp'
npm run db:migrate
```

The development credential above is an example for the local container only. Production URLs must come from the deployment secret manager, use TLS with certificate verification, and point at the intended database. The migration command never chooses a database by default. The workspace migration script loads the repository-root `.env` if present; explicitly injected environment values take precedence.

Add forward-only SQL files under `packages/database/migrations` named `NNNN_lowercase_description.sql`. Do not edit applied migrations. The runner resolves migrations relative to the package, acquires a PostgreSQL transaction advisory lock, verifies all recorded checksums and ordering, and applies pending migrations plus their bookkeeping in one transaction. SQL files must not contain their own transaction statements or operations that cannot run in a transaction. Unknown database migrations and changed checksums stop the run. Use a separate migration role with DDL privileges; the eventual runtime API role should have only needed data permissions.

This foundation intentionally provides no automated destructive rollback. Rehearse new migrations on a restored backup and use reviewed corrective migrations for recovery. Never invoke migrations automatically on every API request or from every API replica startup.

## Integration checks

The integration suite uses only `TEST_DATABASE_URL`, never `DATABASE_URL`. It creates a unique schema and removes it afterwards. Supply a disposable PostgreSQL 17 database where the test role may create/drop schemas:

```sh
TEST_DATABASE_URL='postgresql://amp:amp-local-development@localhost:5432/amp_test' npm test -- packages/database/tests/migrations.integration.test.ts
```

The repository also provides `npm run test:database`, which requires `TEST_DATABASE_URL` and runs the database suite after loading the optional root `.env`. Prefer a separate disposable test database, such as the development container's `amp_test` database.

Without `TEST_DATABASE_URL`, these tests are explicitly skipped. They check real migration application, repeatability, checksum drift, configuration/installation scope, digest length constraints, immutable revisions, enrollment scope and command result attempt binding. A CI run claiming database validation must provide the test database.

## Transactional work still required

- Consume enrollment tokens with row locking, checking server expiry, revocation and unused state before issuing an installation credential. Composite foreign keys bind the consumed agent and any pinned machine; they do not replace authenticated enrollment and transactional one-use enforcement.
- Claim commands with `FOR UPDATE SKIP LOCKED`, record the attempt, update command state/counters and lease expiry in one transaction. Keep at most one active attempt; the partial unique index enforces this per command.
- Accept results only from the authenticated installation matching the command and the active, unexpired lease. Preserve stale attempt history while rejecting stale results as authority over a newer attempt. Result foreign keys identify an attempt but do not replace these checks.
- Enforce idempotency in each command handler. Delivery is at least once; a remote side effect and a server transaction cannot provide exactly-once execution. Persist recovery state for restart commands.
- Apply roles/permissions, sanitize ingestion and output, enforce request size limits and rate limits, and avoid unrestricted shell commands.
- Add bounded retention and scheduled cleanup before production. Proposed starting policies are 7 days for raw heartbeats, 30 days for logs and 90 days for audit events, subject to operational and legal needs. Deleting a machine or installation with history needs an explicit reviewed retention/archive flow because telemetry uses restrictive foreign keys.
