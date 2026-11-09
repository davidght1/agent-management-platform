# Agent Management Platform

A cloud-first, modular control plane for agents installed on remote Windows and
Linux machines. The private GitHub repository is the intended source of truth;
cloud workspaces are disposable checkouts, never the sole copy of important work.

**Current milestone: Phase 1 — architecture and buildable foundation.** This is
not an operational agent management system yet. No fleet data, login flow, enrollment,
agent services, management CRUD, or remote command execution is implemented.
The web app is an explicitly labeled foundation preview. The API exposes only
liveness and database-connectivity readiness probes. Management routes are absent
until authentication and authorization are implemented.

## Foundation included

- Node.js 24 / TypeScript npm workspaces and a committed dependency lockfile.
- React/Vite preview and Fastify health-check scaffold.
- PostgreSQL schema, transactional/checksummed migrations and integration tests.
- Versioned protocol schemas, modular type registry and agent transport interfaces.
- Windows/Linux wrapper placeholders; neither installs a service or runs commands.
- Development PostgreSQL Compose configuration, CI, lint, type checks and tests.
- Architecture, security, API, installation, deployment and implementation guides.

## Repository layout

```text
apps/web                 React foundation preview
apps/api                 Fastify API scaffold
agents/shared            Runtime/transport interfaces
agents/windows-agent     Future Windows service wrapper
agents/linux-agent       Future Linux service wrapper
packages/types           Validated versioned protocol contracts
packages/shared          Type registry and shared utilities
packages/database        PostgreSQL migrations and migration runner
docs                     Requirements, decisions and development guides
infrastructure           Development PostgreSQL configuration
scripts                  Portable development/cloud setup checks
.github/workflows        CI checks against a real PostgreSQL database
```

## Quick start

Install Node.js 24, npm 11 and Docker with Compose v2. From the repository root:

```sh
npm ci
cp .env.example .env
npm run db:up
npm run db:migrate
npm run check
npm run test:database
npm run build
npm run dev
```

On Windows PowerShell, replace `cp` with `Copy-Item` if needed. The preview is at
`http://localhost:5173`; API health is at `http://localhost:4000/health/live`.
`/health/ready` reports **database connectivity only**, not production readiness or
migration currency. The API binds to loopback by default. `npm run db:down` stops
the database without deleting its persisted volume. Never use example development
credentials in a deployed environment.

`npm run check` runs unit/contract tests and skips PostgreSQL integration tests if
`TEST_DATABASE_URL` is absent. `npm run test:database` requires a disposable database
and fails if it is not configured; CI always configures it.

## Continue from another computer with Codex Cloud

The intended remote is `https://github.com/davidght1/agent-management-platform`,
with foundation work on `main`. Repository creation, successful push and cloud
account access must be verified separately; this README alone does not establish
their completion.

1. Sign in to the same GitHub and Codex/OpenAI accounts from the other computer.
2. Grant the Codex GitHub connection access to this **private** repository. A
   connection limited to selected repositories must include the new repository.
3. In Codex Cloud, select this repository and `main`, or create/select a cloud
   environment that checks it out. If the desktop shows only **This computer**,
   open the Codex web cloud experience and check the GitHub connection there.
4. Configure Node.js 24 and use `bash scripts/cloud-setup.sh` as the setup command.
   That script installs locked dependencies and runs checks/build; it does not
   provision a database or require production secrets.
5. Start a cloud task on the repository. Confirm `git remote -v`, `git branch
   --show-current` and `git log -1` match the work you expect. For database work,
   attach a development PostgreSQL instance and supply environment variables in
   secure cloud settings. Commit and push changes before ending a task.

Production secrets and `.env` files do not travel in Git. Set them through secure
cloud configuration on each environment. Git preserves committed source and docs;
it does not preserve uncommitted files, database data, running processes, or sessions.

## Guides

- [Original requirements (Hebrew)](docs/requirements.he.md)
- [Architecture](docs/architecture.md) · [Database](docs/database.md)
- [Local development](docs/local-development.md)
- [Codex Cloud and deployment](docs/cloud-deployment.md)
- [Agent installation plan](docs/agent-installation.md)
- [Security](docs/security.md) · [Planned API](docs/api-overview.md)
- [Implementation milestones](docs/implementation-plan.md)
- [Architecture decision](docs/adr/0001-foundation.md)

Publish and verify this foundation in the private repository before implementing
the first operational version. The next milestone is authenticated administration,
then agent enrollment/heartbeat and a constrained, audited command lifecycle.
