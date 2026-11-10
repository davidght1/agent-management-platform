# Cloud deployment and continuity

The private GitHub repository `davidght1/agent-management-platform`, branch `main`,
is the canonical source. Codex Cloud is a development environment. The private
Sites deployment is the running office application; its D1 database holds live
records independently of any development checkout.

## Open from another computer

1. Sign in to the same Codex/OpenAI and GitHub accounts.
2. Select `davidght1/agent-management-platform` and `main` in Codex Cloud.
3. Create/select an environment if prompted. Use Node.js 24, npm 11 and
   `bash scripts/cloud-setup.sh` as the setup command.
4. Confirm the remote, branch, current commit and clean working tree before editing.
5. Commit and push completed work. Do not rely on uncommitted workspace files.

The project home Page links the current website, this cloud chat, source recovery
copies and the implementation state. A saved reusable Codex environment is an
account-level setting; repository files do not create that setting automatically.

## Private office hosting

`.openai/hosting.json` identifies the existing Site and the `DB` D1 binding.
Preserve its opaque project ID. Hosted sign-in and the owner-private access boundary
are provided by Sites; every office API also authorizes the signed-in owner.

Office records live in D1. Generated SQL, snapshots and the migration journal are
under `apps/office-api/drizzle`. Applied migrations are immutable. Generate a new
migration after a schema change, inspect it and commit it. Avoid seeds/backfills in
schema migrations. Sites applies pending hosted migrations before the Worker upload.
Local Wrangler migrations affect only the local development database.

Production `OFFICE_ENCRYPTION_KEY` is a secret configured in Sites. Keep it stable
across deployments. Provider API keys entered by the owner are encrypted with
AES-GCM and associated owner/connection identity; only safe connection metadata
returns to the browser. Rotation requires an explicit re-encryption migration.
Never put runtime secrets in the hosting manifest, Git, archive or frontend build.

## Build and publish the exact source

1. Run `npm run check`, `npm run build` and `npm run site:build` after implementation.
2. Commit/push canonical source to GitHub and verify its remote SHA.
3. Obtain a short-lived native Sites source credential for the existing project.
4. Launch `node scripts/sync-site-source.mjs` in a retained PTY. Send one JSON object
   through hidden stdin with `credential`, `sourceDir`, `mirrorDir` and `projectId`.
   Keep `mirrorDir` outside canonical source. Never print or persist the credential.
5. Retain the helper's verified mirror `commit_sha`. Its Git tree must match the
   canonical source tree. The managed repository is a deployment mirror.
6. Run `npm run site:package -- /absolute/path/archive.tar.gz` after committing.
   The deployment-only archive contains `.openai/hosting.json`,
   `dist/server/index.js` with embedded web assets and root `drizzle` migrations.
7. Save/deploy that pushed mirror commit and unchanged archive with the native
   owner-private Sites operation. Reuse a returned saved version after an uncertain
   deployment instead of saving it again.
8. Poll only nonterminal deployments. Verify deployment success and inspect the live
   database schema. Preserve the Site audience and record the canonical commit.

The generic Sites filesystem helpers were unavailable in the initial build
environment. This repository therefore contains a direct ESM build and source-tree
verification pipeline for the existing React/Vite monorepo, using the supported
native Sites source/version/deployment tools.

The managed browser-control tool was unavailable during the initial office build.
API, schema, provider mocks, type checks and builds are separate from browser QA;
publication alone does not prove that every visual interaction was exercised.

## Model execution boundaries

The alpha connects user-supplied provider API credentials. Website identity does
not grant model billing access. Managed Codex/Claude sessions execute in provider
sandboxes; networking is disabled and authoring-session GitHub credentials are not
injected. A project's repository URL is a reference, not a private checkout grant.

Managed sessions persist at the provider when a browser closes. The office refreshes
status when opened or polled. It does not yet provide an unattended cross-provider
scheduler or automatic repository pushes. Apply provider account spending limits;
Claude managed runs additionally use a $1.25 per-run budget.

## Original remote-machine domain

The PostgreSQL/Fastify remote-agent foundation remains separate from office data.
It is not deployed as part of the office Worker. A future deployment needs managed
PostgreSQL, private network access, its own enrollment/authorization implementation,
backups and tested restores. `infrastructure/compose.dev.yml` is development-only.
