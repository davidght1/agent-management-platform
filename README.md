# Agent Management Platform

A private virtual workspace for AI teams. **Each Project is its own independent
3D office.** Workers are individual conversations with their own role, instructions,
model and run history. A Manager belongs to that office and reviews its progress.

The [private GitHub repository](https://github.com/davidght1/agent-management-platform)
is the source of truth. The cloud website and disposable development checkouts are
built from committed source; the Sites Git repository is a deployment mirror.

Hosted office: [Agent Office](https://agent-offices-davidght1.davidght1.chatgpt.site).
Access requires signing in with the owner's ChatGPT account.

## Office alpha

- Create separate offices, with blank, Log Monitor, Deployment and Inventory teams.
- Explore an original interactive Three.js office with glass-partitioned rooms,
  organized workstations and a lounge; select workers and open their chats.
- Configure each worker's role, model and runtime. Different providers can share an office.
- Use the reference-style Office, Agents, Tasks, Activity, Meetings, Reports and Results
  navigation, with a white/slate interface and violet controls.
- Edit agents in a full profile dialog: 258 original role presets, custom roles,
  instructions, avatars, job title, department, reporting manager and assigned desk.
- Group organizations by saved categories; view real department and employee counts.
- Save conversations, tasks, approvals, shared project memory, text files and activity.
- Every new office includes its own Manager, including the blank template.
- Review automatic in-app system notices for approvals and worker problems, or ask
  the Manager for a paid AI briefing based on that project's own progress.
- Ordinary Manager chat also receives a fresh, project-scoped operational snapshot.
- Review deliverables in Results: website links, isolated single-file HTML previews,
  code, documents and reports, with saved feedback and explicit review status.
- Open visual deliverables first, switch to source when needed, and read formatted
  reports and static SVG diagrams. Script cards show approval/task/response state
  separately from actual machine execution evidence.
- Connect OpenAI, Anthropic or Gemini with your own API credentials. Credentials are
  encrypted on the server and never returned to the browser after saving.
- Use regular model chat or supported Codex/Claude managed coding sessions. Actual
  availability depends on your provider account, model and API permissions.

New offices and workers start idle. The interface does not manufacture activity or
pretend that a provider is connected. Add a connection and select a model before
running work. Templates create real editable records; they do not start paid runs.
Idle and paused workers appear away from their desks; working workers sit at their
own workstations. These positions visualize stored status, not simulated work.
While the website is open, office lists and the selected office refresh status.
System notices do not call a model. AI briefings require an explicit request and a
configured Manager connection. Email, push and closed-site notifications are not
implemented.

Meetings stores explicit agendas as approval-required Manager tasks and can request
a written preparation brief. Participants are agenda metadata; this does not start
a live meeting or grant access to their private conversations. Reports summarize
the current roster and the returned recent task/run history, not all-time totals.
Settings contains organization details, provider connections and shared knowledge.

Results are explicitly saved from completed agent outputs, project files or owner
input. A finished task is not automatically a published or accepted deliverable.
Website results require a real external HTTPS URL; saving a URL does not deploy or
verify that website. Some websites block embedding, so Open full website remains
available. Single-file HTML opens as an interactive isolated preview, with a separate
Code view. Entering Results prefers the newest website or runnable HTML deliverable;
an explicitly selected report remains selected during refreshes.
Feedback is stored with the result and shared with this office's Manager. It does
not start work automatically. Material changes to an accepted result require review
again. Conflicting edits or feedback are rejected rather than overwriting a newer view.

Workers share a delivery policy: build, check, inspect failures, repair and retest
within their connected tools, permissions and budget. Missing approvals, credentials
or runtimes are concrete blockers. Scripts require an actual executor, target and
execution outcome before success can be claimed. This policy guides model work;
it does not add a background scheduler or a machine runner. Script cards therefore
show execution as unverified when no machine execution record exists, even when a
worker finished generating its response.

Approvals identify the task, assigned agent and recorded model/runtime. Local owner
decisions and provider-native actions are separate. The global bell opens all offices
needing review; each office links to its own proposals. Stale proposals can be updated
without starting a model. All actionable tasks, pending approvals and active runs stay
in the working queue alongside bounded recent history.

## Identity, data and model access

The requested product direction is **subscription-first**: use the owner's eligible
ChatGPT/Codex and Claude Code subscriptions, and support free local models, with API
billing as an explicit optional route. These new adapters are not connected yet.
Hosted OpenAI plan sharing needs an eligible registered client; Claude Code and
local models need a durable private runner. See [ADR 0004](docs/adr/0004-subscription-first-connections.md)
for supported routes and external prerequisites. The API implementation described
below is the current alpha, not a requirement that every future connection use a key.

For owner-requested testing with the current ChatGPT conversation, the Site also
provides a private MCP connection. Its tools create a separate **test office**,
read a worker's isolated context and save actual replies generated in the active
conversation. It cannot operate on ordinary offices or approve work for the owner.
The website labels this source **ChatGPT (assisted test)**; the exact model ID is
unverified. Replies and adopted Results are saved in D1, separately from provider
runs. This works while the conversation is active and does not supply an unattended
model service. Native plugin installation/connection may be required after
publication. See [ADR 0003](docs/adr/0003-chatgpt-assisted-test-offices.md).

The hosted Site requires ChatGPT sign-in and is owner-private by default. Every
application API operation also checks identity and project ownership. Office data
uses a durable Cloudflare D1 database; it is not stored in browser localStorage.
Worker prompts use their own conversation and explicitly shared project context.
Other offices' files, memory and conversations are excluded.
Activity feeds, public worker labels and Manager snapshots contain task/status
summaries, not private worker prompts or responses. Share context through project
memory or files when another worker should use it.

Website sign-in and model usage authorization are separate. This alpha uses explicit
provider API keys entered in the website's **Model connections** form. It does not
silently reuse the author's GitHub connection, ChatGPT identity token, or subscription.
Provider charges apply to runs. Claude managed runs currently have a $1.25 provider
budget; OpenAI managed runs rely on your provider account's spending controls.

`OFFICE_ENCRYPTION_KEY` is a 32-byte base64 server secret configured through Sites.
Keep its value stable across deployments. Rotation requires re-encrypting existing
connections; replacing it without migration makes saved credentials unreadable.
Never commit it, provider keys, `.env` or `.dev.vars` files.

## Current boundaries

- Managed coding runtimes run in separate provider-hosted sandboxes with networking
  disabled. Their work can continue independently of an open browser; the office
  refreshes persisted status when reopened. Chat-only calls are request-based.
- Approving a task authorizes its recorded proposal; press Run afterwards. Changes
  to its execution context require a new approval. Provider-native approvals are
  never bypassed by the office's task approvals.
- Reporting lines must stay within one office and cannot form cycles. Named desks
  are unique within an office; an occupied desk must be freed before reassignment.
  Profile and avatar changes preserve approvals when execution settings stay equal.
- A repository URL is a project reference. This alpha does not inject GitHub
  credentials into provider sandboxes, check out private repositories or push code
  on their behalf. Private repository access needs its own explicit integration.
- Files are UTF-8 text/code uploads up to 256 KiB. Binary attachments, unattended
  cross-provider task scheduling, subscription OAuth and collaborative user roles
  are later capabilities, not simulated features.
- The original PostgreSQL remote-machine Agent/Installation foundation remains a
  separate future integration. AI Workers are not remote machine installations.

## Local development

Use Node.js 24 and npm 11. Docker is needed only for the legacy PostgreSQL domain.

```sh
npm ci
npm run office:dev-key
npm run office:db:migrate
npm run dev
```

Open `http://127.0.0.1:5173`. The local Vite proxy supplies a development identity to
the loopback Worker on port 8787. This proxy configuration is excluded from the
production Worker. `office:dev-key` creates an ignored local encryption key once
and preserves it on subsequent runs. No model provider key is required to create
and manage offices; real inference requires your own connection.

```sh
npm run check
npm run build
npm run site:build
```

`check` runs lint, all workspace type checks and tests. Office tests use real SQLite
SQL through a D1-compatible test adapter and mocked provider HTTP; they do not spend
provider credits. The legacy PostgreSQL integration suite uses explicit
`TEST_DATABASE_URL`; it is skipped when absent and configured in CI.

For the original remote-machine API/database scaffold, use `npm run db:up`,
`npm run db:migrate` and `npm run dev:remote-agents`, following its guide.

## Hosting and source provenance

The tracked `.openai/hosting.json` identifies the private Site and database binding.
`site:build` bundles the API Worker, embeds the exact Vite assets and copies immutable
schema migrations into `dist/`. Production identity comes from Sites dispatch.

The source mirror is prepared by `scripts/sync-site-source.mjs`, using short-lived
native Sites credentials supplied through hidden stdin. It verifies that the mirror
Git tree is identical to the canonical GitHub commit and confirms its remote push.
Use `npm run site:package -- /absolute/path/archive.tar.gz` after committing source.
The package preserves `.openai/hosting.json`, `dist/server/index.js` and the root
Drizzle migration journal, without including the source tree or credentials. Do not copy source credentials into
files, shell arguments, hosting manifests or build output. Preserve the Site ID and
audience on later deployments; create no replacement Site for an update.

## Continue from another computer or chat

Sign in to the same GitHub and Codex/OpenAI accounts, select
`davidght1/agent-management-platform` and `main` in Codex Cloud, and create/select a
cloud environment if prompted. Use Node.js 24 and `bash scripts/cloud-setup.sh` for
locked installation and validation. Commit and push completed work before ending a
task. Keep production runtime settings in the hosting platform, not Git.

The private project home Page also records the website, current source and next
work: [Agent Management Platform](https://chatgpt.com/space/page_d2579a00e9ec8191a20c0f4bb83aa867).
A new chat should read this README, `AGENTS.md` and the current requirements before
editing. Git preserves committed source; production database records remain in D1.

## Guides and reference

- [Virtual office requirements](docs/virtual-office-requirements.he.md)
- [Office workflow QA and verification limits](docs/qa-office-workflow.he.md)
- [Office architecture decision](docs/adr/0002-virtual-office-control-plane.md)
- [Foreground ChatGPT-assisted tests](docs/adr/0003-chatgpt-assisted-test-offices.md)
- [Subscription-first connections](docs/adr/0004-subscription-first-connections.md)
- [Original remote-agent requirements](docs/requirements.he.md)
- [Architecture](docs/architecture.md) · [Remote-agent database](docs/database.md)
- [Cloud development and deployment](docs/cloud-deployment.md)
- [Security notes](docs/security.md) · [Original implementation plan](docs/implementation-plan.md)

The references informed the visual direction; no third-party office code or assets
were copied. The office geometry and application are original. The original YouTube
streams were inaccessible in the build environment; the first creator's transcript,
the second project's runnable public demo, and the user's screenshots of the third
reference were inspected instead. The third video's description identifies its
walkthrough as a simulation; room visuals do not imply implemented autonomous
meetings, departments or delegation in this alpha.
