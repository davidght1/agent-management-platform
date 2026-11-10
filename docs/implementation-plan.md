# Implementation plan

> Scope: the milestones below describe the original remote-machine management track. The current product direction is independent AI project offices; use the [office requirements](virtual-office-requirements.he.md) and [ADR 0002](adr/0002-virtual-office-control-plane.md) for its scope and acceptance criteria.

## Milestone 0: portable foundation

The foundation is published in the private GitHub repository `davidght1/agent-management-platform` on `main`: architecture, monorepo, environment examples, initial PostgreSQL migration, validation/build scripts, CI and cloud setup instructions. The authorized GitHub connection has access. Select this repository in Codex Cloud and create/configure an environment as needed before a new cloud task.

The current phase is this foundation. A compiled scaffold is not a completed dashboard, authentication system, API or executable agent. A reusable Codex Cloud environment and production hosting are not configured by the repository files.

## Milestone 1: authenticated management core

Implement OIDC/session authentication, initial administrator provisioning, server-side authorization and audit events. Add database-backed Agent Type, Agent, Machine and Installation management with validated configuration revisions. Build the dashboard navigation: Dashboard, Agents, Machines, Logs, Tasks/Commands and Settings.

Acceptance: unauthenticated access is denied; permission checks protect every API route; definitions survive API restarts; list/detail views show real database records; secret references remain masked. No real secret can enter a frontend bundle or routine response.

## Milestone 2: enrollment and runtime protocol

Implement one-time scoped enrollment, installation credential hashing/revocation, heartbeat, version/machine reporting and configuration retrieval. Build the shared runtime with polling/backoff and protected local state, then implement platform entry points.

Acceptance: replayed enrollment is rejected; installations cannot access one another's data; revocation takes effect; health changes to Offline based on server receive time; configuration revisions are validated and tracked. Test reconnects and clock skew against PostgreSQL.

## Milestone 3: typed commands

Implement command schemas, permission checks, transactional lease claims, attempt identities, result reporting, deadlines and audit history. Begin with a harmless diagnostic command. Add enable/disable/restart only with documented management-channel and restart-recovery behavior.

Acceptance: concurrent claims preserve lease ownership, duplicate delivery does not repeat protected side effects, stale results cannot overwrite current state, and expired commands cannot execute after reconnect. Never introduce an unrestricted shell as a shortcut.

## Milestone 4: centralized observability

Implement bounded structured log ingestion, sanitization, retention and searchable dashboard queries by Agent, Machine, severity, date and term. Add heartbeat/activity summaries, installation versions and command result/error views.

Acceptance: filters use indexed/paginated queries, untrusted messages render safely as text, ingestion cannot grow without limits, and credentials/resolved secrets do not appear in logs, results or errors.

## Milestone 5: distribution and production readiness

Produce trusted Linux and Windows packages, tested service integration, protected credential storage, updates and uninstall flows. Select hosting and secret-manager integrations. Add production HTTPS, private database connectivity, backup/restore exercises, monitoring and release automation.

Acceptance: end-to-end lifecycle tests run on Windows and Linux; deployments are reproducible from a pushed Git commit; authentication and enrollment pass external-path smoke tests; a documented restore procedure works.

## Later extensions

Add new agent types through the registry, additional roles/permissions, scheduling and a WebSocket transport using the existing versioned domain protocol. Add scheduling only with explicit timezone, missed-run and overlap rules. Each new privileged capability needs an authorization model, safe execution behavior and platform-specific tests.

Keep status evidence-based: an interface or migration is a foundation artifact; a feature is complete only when its behavior and acceptance checks are implemented and verified.
