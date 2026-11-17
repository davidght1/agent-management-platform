# Agent Management Platform

A private virtual workspace for AI teams. **Each Project is its own independent
3D office.** Workers are individual conversations with their own role, instructions,
model and run history. A Manager belongs to that office and reviews its progress.

The [private GitHub repository](https://github.com/davidght1/agent-management-platform)
is the source of truth. The desktop app, cloud website and disposable development
checkouts are built from committed source; the Sites Git repository is a deployment mirror.

The primary current delivery is a **local desktop app**: download it from this
private repository, open Agent Office, and connect official Codex/ChatGPT with native
sign-in or install a local Ollama model. A cloud server and a paid provider API key
are not required for those routes. Claude subscription integration inside Office
workers requires prior Anthropic approval, which this app does not have; the app
can open the standalone official Claude Code terminal instead. Claude in Office
workers remains available through an optional separately billed Anthropic API key. See the
[Windows installation guide in Hebrew](docs/desktop-install.he.md).

Desktop **0.8.2** makes failed JavaScript compilation actionable without copying
private parser content into model-facing diagnostics. The
[private Windows alpha](https://github.com/davidght1/agent-management-platform/releases/tag/v0.8.2)
passed **266 installed-app assertions**; Foundation passed **1,135 tests with no
skips**, including seven PostgreSQL cases. The [0.8.2 follow-up](docs/desktop-audit-v0.8.2.md)
records successful counter replay alongside failed automatic verification, complex
product tests and Manager factual accuracy. Use with independent owner review;
this does not establish reliable autonomous coding. Installation remains manual.

Earlier Desktop **0.8.1** hardens update retries, workflow scheduling and task/project
revision fences, Manager definition scopes, restore review status, large-office queries and streaming/disk-failure
handling. Electron and test dependencies are patched; CI rejects high/critical
advisories and pins its Actions. See the [0.8.1 audit](docs/desktop-audit-v0.8.1.md)
for observed results and explicit unverified areas. The
[private Windows 0.8.1 alpha](https://github.com/davidght1/agent-management-platform/releases/tag/v0.8.1)
passed **266 installed-app assertions**, including real owned-model outage and
explicit recovery. Foundation passed **1,127 source tests with no skips**.
Genuine free-model Taskboard generation still failed deletion after bounded repairs;
generated products need independent acceptance and owner review. Installation is manual.

Earlier Desktop **0.8.0** introduced explicit local **Build & verify** workflows: approved
workspace tools for tools-capable Ollama models, bounded browser-check/repair
attempts, exact-source Results evidence, confirmed local cancellation and encrypted
portable backups. The initial automatic delivery format is standalone HTML, not a
shell or a general backend runner. See the [Hebrew workflow guide](docs/local-build-workflows.he.md)
and [architecture decision](docs/adr/0006-local-build-workflows.md).
The [0.8.0 verification report](docs/desktop-e2e-v0.8.0.md) distinguishes actual
browser execution, controlled provider protocols and genuine local inference.
The [private Windows 0.8.0 installer](https://github.com/davidght1/agent-management-platform/releases/tag/v0.8.0)
passed **256 installed-app assertions** plus the new source-level browser/workflow checks.
Foundation CI passed **1,006 source tests**. A genuine local 1.7B model repaired and checked
a minimal counter. Application installation remains manual; older installers do not
acquire these features automatically.

Desktop 0.7.1 keeps incomplete responses visible, preserves current diagnostics beyond
recent history and aligns worker/Manager run ordering. Its private Windows installer
passed **256 installed-app assertions**; Foundation CI passed **751 source tests**
and **16 controlled evidence-storage checks**. See the [0.7.1 verification report](docs/desktop-e2e-v0.7.1.md)
and [private QA prerelease](https://github.com/davidght1/agent-management-platform/releases/tag/v0.7.1).

The earlier 0.7.0 campaign accepted three genuine foreground assisted reference
products through Office UI/data/restoration review. Its separate 22-run local-model
campaign accepted no product. These results do not certify arbitrary autonomous
coding or universal model quality; [the original evidence](docs/desktop-e2e-v0.7.0.md)
remains unchanged.

The earlier Desktop 0.6.1 hardens concurrent office/Agent/task/memory edits, task retries,
chat refresh, Manager readiness, task navigation and native transport shutdown.
The [end-to-end verification report](docs/desktop-e2e-v0.6.1.md) includes actual
local-model products, preview/feedback, approval reporting, restart/upgrade
evidence and the remaining limits.

Existing hosted office (v6): [Agent Office](https://agent-offices-davidght1.davidght1.chatgpt.site).
Access requires signing in with the owner's ChatGPT account. The hosted app and its
D1 data remain separate from the desktop app; this desktop delivery does not replace
the hosted deployment or migrate its records.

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
  the Manager for an AI briefing using its configured connection and that project's
  own progress.
- Ordinary Manager chat also receives a fresh, project-scoped operational snapshot.
- Review deliverables in Results: website links, isolated single-file HTML previews,
  code, documents and reports, with saved feedback and explicit review status.
- Open visual deliverables first, switch to source when needed, and read formatted
  reports and static SVG diagrams. Script cards show approval/task/response state
  separately from actual machine execution evidence.
- On desktop, connect native Codex/ChatGPT or discover and download local Ollama
  models. Desktop v0.5 maintenance keeps selected installed tags and the
  app-managed Ollama runtime updated while idle. Open official Claude Code as a
  separate standalone tool; its subscription integration into Office workers is
  gated on prior Anthropic approval.
- Optional OpenAI, Anthropic or Gemini API connections remain available separately.
  Credentials are encrypted and never returned to the browser after saving.
- Distinguish native local coding, local model chat, provider API chat and hosted
  managed coding sessions. Availability depends on actual authentication, models,
  entitlements and installed tools; a login alone is not evidence of a working task.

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
it does not add autonomous cross-provider scheduling. Desktop coding runtimes can
use their actual local tools after applicable permissions. Script cards still show
execution as unverified without evidence bound to the script artifact: a completed
worker response or CLI process exit code does not prove that script ran successfully.

Approvals identify the task, assigned agent and recorded model/runtime. Local owner
decisions and provider-native actions are separate. The global bell opens all offices
needing review; each office links to its own proposals. Stale proposals can be updated
without starting a model. All actionable tasks, pending approvals and active runs stay
in the working queue alongside bounded recent history.

## Identity, data and model access

The desktop app implements the **subscription-first** direction with official local
Codex tooling and local models. Codex sign-in opens its official flow in the system
browser; the Office does not collect ChatGPT/Claude passwords or copy
browser sessions. Existing plan quotas and provider eligibility still apply. Several
workers share those limits and may consume them faster. No automatic paid API
fallback is enabled. Optional API connections have their own credentials and billing.

Anthropic requires prior approval for third-party products to offer Claude.ai login
or route Claude subscription usage through the Agent SDK. This app has no such
approval. Its Claude subscription SDK login, connection and Office inference paths
are disabled by default; owner consent does not substitute for provider approval.
**Open official Claude Code** launches the unmodified CLI in its own terminal, where
its own sign-in and conversations remain outside Office runs. Manual CLI login does
not unlock Office integration. An optional Anthropic API connection remains available
with separate billing. See Anthropic's [SDK quickstart](https://platform.claude.com/docs/en/agent-sdk/quickstart),
[SDK overview](https://platform.claude.com/docs/en/agent-sdk/overview) and
[Claude Code legal guidance](https://code.claude.com/docs/en/legal-and-compliance).

The desktop model list comes from the actual runtime; Ollama lists installed local
models. Discovery must succeed before a local model is shown as available; a local
installation alone does not establish that its weights match the latest remote tag.

In desktop v0.6, each Agent's existing editor groups subscription, free installed
local and optional API connections and lets you search their actual model lists.
Codex discovery follows pagination and labels the provider's default; compatible
installed Ollama namespaced models are included independently of the bundled download
catalog. Refresh reports checked/stale/incomplete state and preserves the saved
selection. Lists are bounded to 1,000 IDs/60 KiB, with partial inventories identified.
Native Codex uses the signed-in account's plan. Local models need no paid account;
the app imposes no hourly-run or generation-token quota on trusted desktop native/local
routes. Provider plan limits, hardware/context/concurrency limits and the separate
API-route hourly guard remain. Different Agents can select different models in one
Office. See [desktop instructions](docs/desktop-install.he.md#בחירת-מודל-לכל-עובד-בגרסה-06).

The desktop includes a searchable, bundled catalog of 30 local weight downloads,
reviewed on 2026-11-11, plus Small, Balanced and Powerful starter packs. It shows
verified registry sizes, licenses, required Ollama versions and advisory RAM guidance.
Hardware information comes from this computer; GPU capacity is not detected.
Catalog browsing works without Ollama or internet. Initial model/pack downloads
require an explicit action. A cancellable queue downloads at most eight selected models,
one at a time. Installed models are discovered separately and must advertise text
completion before they can be assigned to workers. No paid account or API key is
required for these local weights. See the [local model guide](docs/local-models.md)
for memory, license and verification limits.

Desktop v0.5 includes managed Ollama setup and maintenance; verified Windows delivery
evidence is recorded in [desktop verification](docs/desktop-validation.md). On
Windows x64/arm64, an explicit setup button downloads the official portable Ollama
runtime separately from the application installer (about 1.6 GB, depending on the
release). The managed service uses its own loopback port, child process and persistent
model directory, with Ollama cloud access disabled. An existing external installation
on port 11434 is also supported; Agent Office does not automatically upgrade it or
stop unrelated Ollama processes.

Maintenance checks run at startup and hourly while the app is open, with failed
checks backing off from 15 minutes up to six hours. Automatic runtime/model updates
are enabled by default, with an initially empty model tracking list. Downloading a
reviewed library tag in the app, or explicitly tracking an
already installed tag, selects that exact tag for maintenance. Updates wait for idle
time and verify upstream metadata; they do not add new families or larger variants.
You can disable checks or either update policy in Settings. Offline or failed checks
remain unknown. Application updates still use the private GitHub source/installer
channel manually; neither a closed app nor an offline computer can stay instantly current.

Desktop projects, messages, memory, files, results and history persist in local SQLite
under the application data directory shown in AI Integration. Native coding runs use
scoped office/worker work directories and retain reported session IDs. Native tools manage provider
sign-in credentials. Git carries application source, not these local records or this
Codex conversation. Signing in on a second computer does not synchronize desktop
data. Work stops when the app exits or this computer is off.

The connection states and saved run evidence are implemented; this repository does
not claim that a real user subscription sign-in or live native model task was verified
in the build environment. Complete official sign-in and a real task on the target
machine to verify its runtime. See [ADR 0005](docs/adr/0005-local-desktop-native-runtimes.md).
[ADR 0004](docs/adr/0004-subscription-first-connections.md) retains the hosted-client
eligibility requirements; local native execution does not authorize a hosted plan-sharing client.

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

Website sign-in and model usage authorization are separate. The hosted alpha uses
explicit provider API keys entered in its **Model connections** form. It does not
silently reuse the author's GitHub connection, ChatGPT identity token, or subscription.
Provider charges apply to runs. Claude managed runs currently have a $1.25 provider
budget; OpenAI managed runs rely on your provider account's spending controls.

`OFFICE_ENCRYPTION_KEY` is a 32-byte base64 server secret configured through Sites.
Keep its value stable across deployments. Rotation requires re-encrypting existing
connections; replacing it without migration makes saved credentials unreadable.
Never commit it, provider keys, `.env` or `.dev.vars` files.

## Current boundaries

- Hosted managed coding runtimes run in separate provider-hosted sandboxes with
  networking disabled. Their work can continue independently of an open browser; the office
  refreshes persisted status when reopened. Chat-only calls are request-based.
- Desktop Codex runs on the current computer. Claude Code can be opened separately;
  its Agent SDK subscription integration is unavailable without Anthropic approval.
  Enabled native tool requests
  appear with their actual job, office, worker, command and paths for Allow once or
  Deny. Task approval and native tool permission are separate. Claude Code on native
  Windows, when used as a standalone tool or in a future approved integration, uses
  tool permissions and scoped working directories, not an OS sandbox;
  prompt/context isolation is not a filesystem security boundary.
- Approving a task authorizes its recorded proposal; press Run afterwards. Changes
  to its execution context require a new approval. Provider-native approvals are
  never bypassed by the office's task approvals.
- Reporting lines must stay within one office and cannot form cycles. Named desks
  are unique within an office; an occupied desk must be freed before reassignment.
  Profile and avatar changes preserve approvals when execution settings stay equal.
- A repository URL is a project reference. The hosted alpha does not inject GitHub
  credentials into provider sandboxes, check out private repositories or push code
  on their behalf. Desktop tools may use separately configured local Git access
  within their actual permissions; the Office does not add GitHub credentials.
  Hosted private repository access needs its own explicit integration.
- Files are UTF-8 text/code uploads up to 256 KiB. Binary attachments, unattended
  cross-provider task scheduling, hosted plan-sharing OAuth and collaborative user
  roles are later capabilities, not simulated features.
- The original PostgreSQL remote-machine Agent/Installation foundation remains a
  separate future integration. AI Workers are not remote machine installations.

## Desktop installation and development

Windows users can download the private **Windows desktop installer** workflow's
`Agent-Office-Windows-x64` artifact after a successful run, or extract the repository
and double-click `Launch-Agent-Office.cmd`. The launcher prepares Node.js 24/npm 11,
installs locked dependencies, builds and starts the app, and attempts to create an
Agent Office desktop shortcut. Ollama and model weights are separate downloads;
the v0.5 managed-engine setup is initiated inside the app.
The workflow builds an x64 NSIS installer without publishing a public release. An
installer checksum is supplied; code signing is not configured. Availability of a
ready installer depends on the actual Actions run, not this documentation.

Follow the [Hebrew Windows guide](docs/desktop-install.he.md) for exact steps,
account connections, prerequisites, local data and troubleshooting. Developers use:

```sh
npm ci
npm run check
npm run desktop:build
npm run desktop:start
```

See [desktop verification](docs/desktop-validation.md) for real GUI/local-model evidence,
reproduction commands, and native account/Windows verification limits.

Package on Windows with `npm run desktop:package -- --win nsis --x64 --publish never`
after building. Keep the local application data folder when updating. The SQLite
migrator checks migration hashes, backs up existing data before schema changes and
fails rather than reseeding an unknown database. Credentials and databases do not
belong in Git or build artifacts.

## Hosted local development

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
editing. Git preserves committed source; hosted production records remain in D1.
Desktop records remain on their original computer until an explicit backup/import
workflow is implemented. Codex desktop chat-history synchronization is a separate
product capability; this repository cannot make this conversation appear on another device.

## Guides and reference

- [Virtual office requirements](docs/virtual-office-requirements.he.md)
- [Office workflow QA and verification limits](docs/qa-office-workflow.he.md)
- [Office architecture decision](docs/adr/0002-virtual-office-control-plane.md)
- [Foreground ChatGPT-assisted tests](docs/adr/0003-chatgpt-assisted-test-offices.md)
- [Subscription-first connections](docs/adr/0004-subscription-first-connections.md)
- [Local desktop and native runtime decision](docs/adr/0005-local-desktop-native-runtimes.md)
- [Windows desktop installation (Hebrew)](docs/desktop-install.he.md)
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
