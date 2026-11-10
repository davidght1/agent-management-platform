# Architecture

> Scope: this document describes the original remote-machine Agent and Installation foundation. The primary virtual-office control plane is described in [ADR 0002](adr/0002-virtual-office-control-plane.md) and the [office requirements](virtual-office-requirements.he.md). Office Workers are independent AI conversations, separate from machine installations.

## Foundation status

This repository is the phase 1 foundation for Agent Management Platform. It establishes a portable monorepo, protocol contracts, PostgreSQL schema, development tooling and implementation plan. The dashboard, authentication, management API and executable agent services are not complete. Do not deploy the scaffold as a production management system.

GitHub is the canonical source for committed code, schema and documentation. Runtime configuration, secrets and production data belong in separately managed services; a Git repository is not a database backup or secret store.

## Stack and repository boundaries

| Location | Responsibility |
| --- | --- |
| `apps/web` | React/Vite dashboard; workspace `@amp/web` |
| `apps/api` | Fastify central API; workspace `@amp/api` |
| `agents/shared` | Platform-neutral runtime interfaces; workspace `@amp/agent-runtime` |
| `agents/linux-agent` | Future Linux entry point and service integration |
| `agents/windows-agent` | Future Windows entry point and service integration |
| `packages/types` | Versioned wire contracts and shared type definitions |
| `packages/shared` | Shared validation and utility code |
| `packages/database` | PostgreSQL 17 schema and raw SQL migration runner using `pg` |
| `infrastructure` | Reproducible development and deployment infrastructure |
| `docs` | Architecture, operational guidance and implementation sequence |

Node.js 24 and npm workspaces provide one dependency lockfile and consistent scripts. PostgreSQL is the durable application database. Production infrastructure should provide HTTPS, a managed PostgreSQL service, a secret manager and centralized application monitoring.

## Domain model

An **Agent** is a logical definition: name, description, type, instructions, enabled state and configuration. A **Machine** is an inventory record. An **Agent Installation** binds an Agent to a Machine and owns its credential, runtime version, heartbeat and observed status. One definition can therefore run on several machines without those installations overwriting each other's health.

Configuration revisions are immutable and validated against the registered type's configuration schema. Nonsecret settings can be stored in PostgreSQL; secret values are represented by scoped references. Instructions are application data, not authorization to run arbitrary commands.

The initial database migration is the authoritative record of implemented table names and constraints; see [database.md](database.md). The intended domain covers users, agents, machines, installations, configuration revisions, heartbeats, logs, commands, results, credentials and audit history. Additional operational indexes, retention jobs and access policy are implementation work.

## Agent type framework

Each type should declare a stable key, type version, supported platforms, configuration schema, supported command schemas and handlers. Registration must reject duplicate keys and invalid schemas. Runtime dispatch uses this registry rather than hardcoded branches for deployment, sound, inventory or monitoring agents.

The listed example types are planned plugins. A custom type does not automatically receive unrestricted shell or filesystem access. Its capabilities must be explicit and reviewed, with version compatibility checked before assigning it to an installation.

## Runtime communication

Remote agents initiate outbound HTTPS connections. No inbound connection to the managed machine is required for the first protocol. After one-time enrollment, installation-scoped credentials authorize heartbeat, log ingestion, configuration retrieval, command claims and result reporting. See [api-overview.md](api-overview.md).

Polling is the initial transport. Transport interfaces must keep domain operations separate from HTTP so that a future WebSocket connection can carry the same versioned messages without replacing the command lifecycle or identity rules.

The server records receive time in UTC. An installation's Online/Offline status is derived from its last accepted heartbeat and a configured timeout. Error is observed health; Disabled is an administrative control. Keep observed health and administrative state separate. Agent and machine summaries aggregate installation health and must not conceal partially failing installations.

## Commands and failure recovery

Commands target one installation. They record creation, start and finish times, type, validated payload, status and the actor that requested them. A transactional claim gives an installation a bounded lease and attempt identifier. State transitions and result submissions must verify installation ownership and the active attempt.

Network delivery is **at least once**. A machine can execute a command and disconnect before reporting success. Handlers need stable idempotency identifiers and durable deduplication for commands with side effects. Lease expiry, retry limits, cancellation, command deadlines and stale results require explicit behavior; a database status alone does not make remote execution exactly once.

Restart is a typed management command. The runtime must persist acknowledgement before exiting and report the recovered result after startup. Disabled work must stop while the management channel remains available for heartbeat and re-enablement.

## Authentication and authorization

Dashboard users and remote installations are separate security principals. The planned dashboard uses OIDC and server-managed sessions; every management route enforces roles/permissions. Agents use revocable installation-scoped credentials and cannot access dashboard administration. See [security.md](security.md).

## Operational boundaries

- Health checks must distinguish process liveness from database readiness.
- Logs and heartbeat histories need retention policies, payload limits and indexed queries before production use.
- Secrets must be sanitized before storage and display, including command results and errors.
- Database backups, point-in-time recovery, restore exercises and migration procedures are deployment responsibilities.
- API instances should remain stateless apart from PostgreSQL so horizontal scaling can preserve command consistency.

See [implementation-plan.md](implementation-plan.md) for the boundary between this foundation and the first usable release.
