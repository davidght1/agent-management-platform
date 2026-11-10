# Working in Agent Management Platform

## Scope and source of truth

The private GitHub repository is the source of truth. Workspaces are disposable.
Preserve the original requirements in docs/requirements.he.md and the new virtual
office direction in docs/virtual-office-requirements.he.md. The published foundation
is the baseline. Follow docs/adr/0002-virtual-office-control-plane.md for the hosted
office domain; do not describe planned product behavior as implemented.

## Setup and checks

- Use Node.js 24 and npm 11. Install with npm ci; retain package-lock.json.
- Cloud setup: bash scripts/cloud-setup.sh (no secrets or database required).
- Check: npm run check. Build: npm run build.
- Remote-machine PostgreSQL foundation: copy .env.example to .env, npm run db:up,
  npm run db:migrate. These commands do not migrate the hosted office D1 database.
- PostgreSQL verification: npm run test:database with explicit TEST_DATABASE_URL.
  Use a disposable database; integration tests create and drop an isolated schema.
- Keep office D1 migrations versioned and test them separately from PostgreSQL.
- Document meaningful behavior changes and run relevant checks before committing.

## Virtual office architecture and security boundaries

- Each Project is a large, separate virtual Office. A Worker is its own Chat,
  role, model and context within one Project; it is not a machine installation.
- The hosted office control plane uses Hono/Cloudflare Worker and D1. The existing
  PostgreSQL/Fastify remote-machine domain remains separate; never split the same
  office records across both databases.
- Derive identity from trusted Sites authentication, then enforce owner and Project
  membership for every worker, message, run, task, memory, file and approval lookup.
- Worker context is isolated. Share project memory and task summaries explicitly;
  Managers summarize their own Project and do not automatically read other offices.
- Encrypt provider connection secrets with AES-GCM under OFFICE_ENCRYPTION_KEY.
  Never commit keys or return plaintext credentials, auth headers or raw secret-bearing
  provider errors to the frontend or logs. Never request provider keys in chat.
- Keep chat model calls, HTTP-managed agent sessions, and CLI/SDK runner execution
  distinct. Missing credentials or entitlements must be shown as connection states.
- Use actual provider outcomes for worker status and messages; do not simulate
  completed work. Durable autonomous cross-vendor orchestration is a separate feature.
- Foreground ChatGPT-assisted tests follow ADR 0003. Use only newly created,
  immutable test offices and actual replies from the active conversation. Never
  fabricate provider credentials, model IDs, approval decisions or live-test evidence.
- Only the authorized user can decide an Approval for its concrete proposed action.
- Site sign-in does not grant provider plan usage. Subscription OAuth is a separate
  integration with its own registration and consent; do not claim it exists by default.
- GitHub is canonical. The Sites managed source repository is only a deployment
  mirror; commit and push every important source/configuration change to GitHub.

## Original remote-machine foundation boundaries

- Agents are logical definitions; installations own per-machine credentials and state.
- This separate domain uses PostgreSQL, immutable migrations, UUID keys and server
  received time. Do not use installation credentials as office Worker identities.
- Register agent types and validate configurations/commands through versioned schemas.
- Dashboard management must authenticate users and authorize every action server-side.
- Agent identity comes from installation-scoped credentials, never request body IDs.
- Store credential digests and secret references; never commit tokens, .env or secret values.
- Do not log auth headers, credentials, configuration bodies or arbitrary command output.
- Allowlisted commands only. Polling uses leases and idempotency, not exactly-once claims.
- Keep enable/disable distinct from connection health; retain the management channel.
- Do not expose the development scaffold publicly as a secured management service.

## Git and cloud workflow

Read git status before editing. Use focused commits. Do not rewrite others' work or
force-push. Commit source, docs, migrations, setup and lockfile; exclude generated
outputs and credentials. Push completed work to the intended branch, then verify the
remote commit. GitHub permission and Codex account-level repository access are
separate requirements; never claim either has been configured without evidence.
