# Cloud deployment and Codex continuity

## Two separate concerns

Codex Cloud provides a development environment for working on a GitHub checkout. Application hosting provides the running API, dashboard, database and secret manager. Selecting a repository in Codex Cloud does not deploy the application or back up its runtime data.

The canonical source is the [private repository `davidght1/agent-management-platform`](https://github.com/davidght1/agent-management-platform). The phase 1 foundation is committed and pushed to `main`, and the authorized GitHub connection has access. A reusable Codex Cloud environment has not yet been configured.

## Continue from another computer

1. Sign in to the same Codex/OpenAI account and the GitHub account that can access the private repository.
2. In Codex Cloud, select `davidght1/agent-management-platform` and `main`. The authorized GitHub connection already has access to the private repository.
3. Create or select a cloud environment if the interface asks for one, configured to check out this repository. If the desktop shows only **This computer**, open the Codex web cloud experience.
4. Configure Node.js 24 and npm 11. Use `bash scripts/cloud-setup.sh` as the repository setup command, or run the equivalent `npm ci`, `npm run check` and `npm run build` commands.
5. Open a cloud task against that repository/environment. Confirm the Git remote, branch and latest commit before editing.
6. For database-dependent work, provide a disposable PostgreSQL 17 service, supply its `DATABASE_URL` through environment settings, and run `npm run db:migrate`.

The setup script installs and validates the foundation; it does not start Docker, create a database, populate production secrets or save account-level environment settings. Select the repository and complete environment setup in Codex Cloud before starting subsequent cloud tasks.

Useful checkout verification:

```sh
git remote -v
git branch --show-current
git log -1 --oneline
git status --short
```

Push each completed branch to GitHub. Files and commits left only in a temporary cloud workspace are not available from another machine. Cloud chat history is not a replacement for committed implementation notes and documentation.

## Application hosting plan

Phase 1 does not contain a production release. Authentication, authorization, management routes, agent runtime services and deployment hardening must be implemented and verified before exposure. The target topology is:

- A static React web build served behind HTTPS.
- A stateless Fastify API with restricted ingress and a documented trusted-proxy configuration.
- A managed PostgreSQL 17 database on a private network, with backups and tested restore procedures.
- A secret manager for database credentials, identity-provider settings and installation configuration secrets.
- Monitoring and retention policies for application logs, ingestion queues and command/heartbeat history.

The development file `infrastructure/compose.dev.yml` is for local database use only. Its sample credentials, loopback port binding and single-container topology are not production deployment instructions.

## Release procedure to implement

1. Build and check the exact Git commit in CI using Node.js 24 and `npm ci`.
2. Produce immutable versioned API and web artifacts; keep frontend build variables free of secrets.
3. Back up and review database changes, then apply new migrations once using a privileged migration job. Do not run migrations concurrently in every API replica.
4. Supply runtime configuration from the hosting platform and verify identity-provider redirects, session security, TLS and private database connectivity.
5. Deploy, check liveness/readiness and run authorization/enrollment/command lifecycle smoke tests before enrolling real machines.
6. Record the deployed commit and artifact versions. Roll back application artifacts when compatible; database rollback requires a separately reviewed recovery plan.

No hosting provider account, live endpoint or production credential is created by this foundation. Keep infrastructure-specific instructions here as those choices are made, and commit them to GitHub.
