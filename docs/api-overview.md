# API overview

> Scope: this is the original remote-machine API plan. The implemented office API is under `apps/office-api/src/app.ts`; its domain and ownership boundaries are described in [ADR 0002](adr/0002-virtual-office-control-plane.md). These planned remote-agent routes are not exposed by the office website.

## Status and conventions

The routes below define the **planned** version 1 contract. They are not a claim that product endpoints, authentication or command execution exist in the foundation scaffold. The implementation must add validated request/response schemas, authorization, rate limits, bounded payload sizes and integration tests before exposing these routes.

Use HTTPS in hosted environments, JSON bodies, opaque identifiers, UTC RFC 3339 timestamps and cursor pagination. Never return credential digests or secret values in ordinary responses. Errors should use a stable code, safe message and request identifier without stack traces or environment dumps.

## Dashboard management API

Management routes require an authenticated human session and a permission check for every resource and operation. Cookie sessions require CSRF protection for state changes. A UI route guard is not API authorization.

| Route family | Planned behavior |
| --- | --- |
| `/api/v1/agents` | List, create and edit logical Agent definitions; enable/disable work |
| `/api/v1/agents/:id/configurations` | Read sanitized configuration and publish validated revisions |
| `/api/v1/agent-types` | List available registered types and their safe schemas/capabilities |
| `/api/v1/machines` | Inventory, tags/groups, notes and installed-agent summaries |
| `/api/v1/installations` | Installation health, versions, credential revocation and enrollment scope |
| `/api/v1/logs` | Filter by agent, machine, severity, date range and search term |
| `/api/v1/commands` | Create supported typed commands and view lifecycle/results |
| `/api/v1/settings` | Authorized settings; secret references must remain masked |

Agent list responses should include description, observed status, enabled state, last activity/heartbeat, versions and machine assignments. Machine responses should include computer name, OS, reported IP, runtime version, freshness, installed agents, tags/groups and notes. Pagination and filter authorization apply to logs and command history as well as primary records.

## Remote installation API

Use a separate authentication policy from dashboard sessions. Except for enrollment, runtime routes require an installation-scoped bearer credential. Scope comes from the credential lookup, not from a client-supplied installation identifier.

| Method and planned path | Purpose |
| --- | --- |
| `POST /api/v1/runtime/enroll` | Atomically consume an expiring one-use enrollment token, report machine metadata and issue an installation credential once |
| `POST /api/v1/runtime/heartbeat` | Report observed health, runtime/type version and machine information |
| `POST /api/v1/runtime/logs` | Submit a bounded batch of sanitized structured log events |
| `GET /api/v1/runtime/configuration` | Retrieve this installation's authorized configuration revision; support conditional retrieval |
| `POST /api/v1/runtime/commands/claim` | Transactionally claim eligible commands with a lease and attempt identity |
| `POST /api/v1/runtime/commands/:id/start` | Acknowledge starting the currently leased attempt |
| `POST /api/v1/runtime/commands/:id/results` | Submit an idempotent success/failure result for the authorized attempt |

Heartbeat and log messages should include a protocol version, event identifier and reported timestamp. The server records its own receive timestamp and applies deduplication where retries could create duplicate records. Machine addresses and names are inventory claims, not identity proofs.

Configuration retrieval must not expose another installation's credentials or unrestricted environment. Secret resolution needs a dedicated adapter and narrowly scoped delivery policy; do not put secret values in configuration history or audit events.

## Command contract

A server-side command record binds an installation target. The delivery envelope carries `commandId`, `attemptNumber`, `leaseId`, `idempotencyKey`, `type`, validated `payload`, `createdAt`, `expiresAt` and `leaseExpiresAt`. Results echo `commandId`, `attemptNumber` and `leaseId`, with `status`, `finishedAt` and sanitized `result` or `error`. A separate start acknowledgement records the start time; the server also records receive times.

The service must reject unknown command types, expired or revoked credentials, another installation's command ID, invalid state transitions and stale attempt results. Result retries for the same `commandId`, `attemptNumber` and `leaseId` must be safe; the database permits one result per command attempt. A restart command requires local persistence so its status can recover after process termination.

Polling intervals should include jitter and exponential backoff. Respect server throttling and cap retry queues on the machine. An offline machine must not cause commands to remain executable indefinitely after their deadline.

## Required verification before release

- An unauthenticated request cannot read or mutate management resources.
- An installation cannot read another installation's configuration, commands or logs.
- Enrollment tokens cannot be replayed and credential revocation takes effect.
- Concurrent polling cannot give the same active lease to two claimers.
- Duplicate/stale results do not corrupt command status.
- Logging and error handling do not expose credentials or secret values.

Exact implemented schemas and route documentation should be generated from the API's validation definitions as the implementation proceeds.
