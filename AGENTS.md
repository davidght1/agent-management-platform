# Working in Agent Management Platform

## Scope and source of truth

The private GitHub repository is the source of truth. Workspaces are disposable.
Preserve the original requirements in docs/requirements.he.md. Phase 1 establishes
architecture, schema and tooling; do not describe planned product behavior as
implemented. Publish/verify the foundation before expanding into the application.

## Setup and checks

- Use Node.js 24 and npm 11. Install with npm ci; retain package-lock.json.
- Cloud setup: bash scripts/cloud-setup.sh (no secrets or database required).
- Check: npm run check. Build: npm run build.
- Database: copy .env.example to .env, npm run db:up, npm run db:migrate.
- Database verification: npm run test:database with explicit TEST_DATABASE_URL.
  Use a disposable database; integration tests create and drop an isolated schema.
- Document meaningful behavior changes and run relevant checks before committing.

## Architecture and security boundaries

- Agents are logical definitions; installations own per-machine credentials and state.
- Use PostgreSQL, checked-in immutable migrations, UUID keys and server received time.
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
