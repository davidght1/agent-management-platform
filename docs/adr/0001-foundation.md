# ADR 0001: cloud-portable management foundation

Status: Accepted for the initial scaffold

## Context

Agent Management Platform must manage logical Agents installed on remote Windows and Linux machines. Its source must remain accessible from another computer through a central private GitHub repository and reproducible Codex Cloud checkouts. The owner requires publication of the architecture and foundation before full application implementation.

## Decision

Use a Node.js 24 / TypeScript npm-workspace monorepo with a React/Vite dashboard, Fastify API, shared protocol/runtime packages and separate platform entry points. Use PostgreSQL 17 for durable data and raw SQL migrations executed through `pg`.

Separate logical Agent definitions from per-machine installations. Keep agent types modular through schema-validated registration. Start remote communication with outbound HTTPS polling and installation-scoped credentials; isolate the transport from domain operations so WebSocket support can follow.

Use GitHub as the canonical source for code, migrations, lockfile and documentation. Keep credentials and runtime data outside Git. Provide deterministic setup/check/build commands and cloud onboarding instructions rather than relying on any particular Windows computer or temporary workspace.

## Consequences

The web/API/protocol can share TypeScript contracts, while PostgreSQL supplies durable state and transactional command leases. Raw SQL keeps database constraints explicit but requires migration discipline and database-backed tests. Platform service installation and secure local credential storage remain separate implementation work.

Polling tolerates machines without inbound connectivity, but introduces latency and requires backoff, leases, idempotency and offline behavior. It does not guarantee exactly-once execution. Adding a real-time transport later must preserve authentication and command ownership semantics.

The first commit is intentionally a foundation. OIDC, authorization, product routes, installable agents and production deployment are subsequent milestones, and must not be represented as complete because scaffolding builds successfully.
