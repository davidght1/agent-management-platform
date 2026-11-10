# Local development

Use Node.js 24 and npm 11. The current product is the virtual-office application;
the original remote-machine agent domain is retained separately.

## Office application

```sh
npm ci
npm run office:dev-key
npm run office:db:migrate
npm run dev
```

Open `http://127.0.0.1:5173`. Vite proxies `/api` to the loopback Worker on port8787
and supplies a local development identity. Hosted builds exclude this proxy and
require Sites-dispatched identity. The local encryption key in
`apps/office-api/.dev.vars` is ignored by Git and preserved if it already exists.
Do not replace it when existing local provider connections must remain readable.

The local D1-compatible database is persisted by Wrangler under the ignored
`apps/office-api/.wrangler` directory. Applying local migrations does not alter
production. Offices, chats and tasks work without model credentials; inference
requires a connection entered through the app.

```sh
npm run check
npm run build
npm run site:build
```

Office tests execute the real SQL migrations through a SQLite-backed D1 adapter.
Provider HTTP is mocked in tests; no inference credits are spent. Check the private
website separately after publishing. Browser QA may require a working cloud browser
or a developer's own loopback browser.

## Remote-machine foundation

This domain uses PostgreSQL and the original Fastify API. It is not the office API.

```sh
cp .env.example .env
npm run db:up
npm run db:migrate
npm run test:database
npm run dev:remote-agents
```

On PowerShell use `Copy-Item .env.example .env` if needed. Docker with Compose v2 is
required. The API binds to loopback port4000; `/health/live` reports liveness and
`/health/ready` reports database connectivity only. Management routes and executable
Windows/Linux agents remain future work.

`db:down` stops PostgreSQL without deleting its volume. `amp_test` is created on a
new development volume. Set `TEST_DATABASE_URL` to a disposable test database; the
integration suite creates/drops a unique schema and never falls back to DATABASE_URL.
CI configures PostgreSQL explicitly. Without the test URL those legacy tests skip.
