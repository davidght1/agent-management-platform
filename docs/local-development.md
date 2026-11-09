# Local development

## Prerequisites

- Node.js 24 (`.nvmrc`) and npm 11.
- Git and access to the private GitHub repository.
- Docker with Docker Compose for the optional local PostgreSQL 17 service, or access to a separate development PostgreSQL database.

The source is portable across cloud Linux workspaces and developer machines. Docker is needed only for the supplied database workflow. Remote Windows/Linux agent services do not exist yet; see [agent-installation.md](agent-installation.md).

## First checkout

After the repository has been created and the foundation pushed:

```sh
git clone https://github.com/davidght1/agent-management-platform.git
cd agent-management-platform
npm ci
```

Use the committed lockfile. Copy `.env.example` to an ignored `.env` and set development values as described in that file. Do not commit your copy. Use a different database name/URL for integration tests so tests cannot modify development or production records.

## Database

The supplied development Compose file is `infrastructure/compose.dev.yml`. Its PostgreSQL port binds to loopback. Start it, apply migrations and stop it using root scripts:

```sh
npm run db:up
npm run db:migrate
npm run db:down
```

The migration workspace script loads the repository-root `.env` if present; explicitly injected environment values take precedence. The migration workspace is `@amp/database`; SQL migrations live in `packages/database`. See [database.md](database.md) for the exact migration and validation behavior.

Stopping the database should preserve its development volume. Deleting a volume destroys its data; do so only when intentionally resetting a disposable development database.

## Build and checks

```sh
npm run check
npm run build
npm run dev
```

`check` is the foundation's validation entry point. `build` compiles the workspaces. `dev` starts the available development scaffolds; it does not turn the placeholder dashboard or runtime packages into a finished product.

Database integration checks require a disposable PostgreSQL service and `TEST_DATABASE_URL`. The development container initializes a separate `amp_test` database on first startup. Run the dedicated check after database setup:

```sh
npm run test:database
```

Without a test database URL, the ordinary test run explicitly skips the database integration suite. A passing unit-test run alone does not verify migrations against PostgreSQL.

The workspace names are `@amp/web`, `@amp/api`, `@amp/database`, `@amp/shared`, `@amp/types`, `@amp/agent-runtime`, `@amp/linux-agent` and `@amp/windows-agent`. For a package-specific script, use npm's workspace option, for example:

```sh
npm run build --workspace @amp/api
```

## Cloud workspace setup

`scripts/cloud-setup.sh` performs a deterministic dependency install, checks and build. It does not start PostgreSQL or deploy services. In a new Codex Cloud checkout, run:

```sh
bash scripts/cloud-setup.sh
```

For database work, additionally provide a disposable PostgreSQL service and its `DATABASE_URL`, then apply migrations. The environment must allow the package registry and any required container registry; do not work around access controls by embedding credentials in files.

## Development rules

Keep protocol changes versioned and validated, place database changes in new migrations, and test permissions and command retry behavior as those features are implemented. Do not edit applied migrations to change a deployed database. Commit code, migrations, lockfile updates and relevant documentation together, then push to GitHub so another cloud checkout can reproduce the work.
