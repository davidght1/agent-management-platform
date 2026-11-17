# Working in Agent Management Platform

## Scope and source of truth

The private GitHub repository is the source of truth. Workspaces are disposable.
Preserve the original requirements in docs/requirements.he.md and the new virtual
office direction in docs/virtual-office-requirements.he.md. The published foundation
is the baseline. Follow docs/adr/0002-virtual-office-control-plane.md for the hosted
office domain and docs/adr/0005-local-desktop-native-runtimes.md for the primary
local desktop delivery. Preserve the existing hosted v6 deployment and its D1 data;
desktop work does not imply a Site deployment. Do not describe planned or unverified
product behavior as implemented or verified.

## Setup and checks

- Use Node.js 24 and npm 11. Install with npm ci; retain package-lock.json.
- Cloud setup: bash scripts/cloud-setup.sh (no secrets or database required).
- Check: npm run check. Build: npm run build.
- Desktop: npm run desktop:build, then npm run desktop:start. Windows users can use
  Launch-Agent-Office.cmd; docs/desktop-install.he.md documents installation/login.
  .github/workflows/desktop.yml produces a private Windows x64 installer artifact
  after successful checks/build; do not claim a binary exists before its run succeeds.
  Never publish it publicly or add databases, model weights or credentials to packages.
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
- The Electron desktop app reuses the office API/UI against local SQLite through a
  D1-compatible adapter and immutable hosted migrations plus a local-only schema
  extension. Keep migration hashes, atomic updates/backups and foreign-key checks.
  Local offices, chats, files and native jobs do not automatically sync to D1, Git,
  other computers or Codex chat history. Preserve existing local configuration/data
  on errors and updates; do not reseed a database whose identity/key is missing.
- Derive identity from trusted Sites authentication, then enforce owner and Project
  membership for every worker, message, run, task, memory, file and approval lookup.
- Desktop identity comes only from its protected loopback process capability and
  stable local owner. Preserve exact Host/Origin checks, HttpOnly session cookie,
  server-derived identity and ownership checks. Renderer Node integration stays off;
  maintain context isolation/sandbox and safe external browser handling. The local
  server is not an authenticated remote service and must not bind a public interface.
- Worker context is isolated. Share project memory and task summaries explicitly;
  Managers summarize their own Project and do not automatically read other offices.
  Manager delivery metadata distinguishes current/changed/unknown/unavailable build
  definitions and latest/prior task workflows. Artifact-lineage acceptance is not
  fulfillment of a revised goal. Preserve exact latest-task attention counts and
  all-history unconfirmed-stop counts when fitting small model contexts.
- Task and shared-memory editors send their loaded `expectedUpdatedAt` version.
  Keep atomic compare-and-swap writes, monotonic timestamps and winning-write-only
  side effects; preserve a stale local draft until an explicit reload. Legacy
  unversioned API writes retain only server-side concurrency protection.
  Task submission retries use the durable scoped `task_run_requests` receipt, not
  whichever pending approval happens to exist. Preserve definition/ABA invalidation,
  exact request/outcome identity, ownership and safe crash recovery. An approval
  replay must never implicitly start a provider run.
- Organization settings use the same loaded-version/atomic-save rule. Agent edits
  send their captured `expectedEditRevision`; keep the additive worker revision
  and winning-write-only approval/receipt side effects. Definition/profile edits
  and crossing the paused boundary advance the revision; ordinary runtime status
  and current-task updates do not. A stale draft remains until explicit reload.
- Before a new Manager briefing, synchronize bounded actual run outcomes and report
  disconnected/unknown native catalogs, failures, cancellations and pending actions.
  Unknown model availability is not evidence that a model is absent. Keep custom
  API model identifiers usable and never include credentials or private chats.
- Chat refreshes must not overwrite a newer send or another conversation. Keep
  request-generation guards and failed-send drafts, including tab changes while a
  send is pending. Visual agent output adoption preserves exact source/run evidence
  and chooses a previewable kind only when the existing HTML/SVG parser verifies it.
- Encrypt provider connection secrets with AES-GCM under OFFICE_ENCRYPTION_KEY.
  Never commit keys or return plaintext credentials, auth headers or raw secret-bearing
  provider errors to the frontend or logs. Never request provider keys in chat.
- Keep chat model calls, HTTP-managed agent sessions, and CLI/SDK runner execution
  distinct. Missing credentials or entitlements must be shown as connection states.
- Desktop Codex subscription execution invokes the unmodified official app-server.
  A closed/erroring native stdin must fail the RPC transport and pending work once,
  retain late pipe-error handling, stop its owned child and ignore frames after
  closure. Notification/reply writes must not create unhandled asynchronous errors.
  Claude subscription login/connection/Agent SDK inference is gated off by default:
  third-party Claude.ai login/subscription use requires prior Anthropic approval,
  which this app does not have. User approval or standalone manual login is not
  provider approval. Keep requiresProviderApproval visible and block those endpoints.
  Opening the official standalone Claude Code CLI is permitted as a separate tool;
  never track its terminal commands as Office runs or claim it unlocks integration.
  Anthropic API remains an explicit separately billed route. See the SDK quickstart,
  overview and legal guidance linked from ADR 0005. Use actual model/status data;
  never collect provider passwords, scrape browser sessions or proxy native tokens
  through the renderer. Retain explicit subscription-vs-API auth checks, account
  binding, inherited API override removal and no automatic paid API fallback.
- Keep model selection in each Agent's existing editor. Native Codex discovery must
  paginate the official model list and preserve provider labels without inventing
  a universal quality ranking. Report checked/stale/incomplete catalog state. Cache
  a last-good list only within its verified native auth session; invalidate it on
  account/auth-session changes. Refreshing our cache does not force the provider's
  own upstream cache or change an Agent's saved model. Local discovery accepts
  compatible installed namespaced tags after local capability/routing checks.
  Bound native inventories to 1,000 IDs and 60 KiB of serialized IDs and explicitly
  report truncation. Never add downloads or switch models as a side effect of refresh.
- Trusted desktop native/subscription and local runs have no application hourly
  usage quota. Keep provider plan limits, operational concurrency/time/context limits
  and the separate provider-API hourly guard; local runs must not consume that guard.
  A client-supplied runtime or flag cannot enable this exemption on the hosted API.
- Local Ollama inference uses the bounded private-loopback HTTP transport, not an
  inherited fetch implementation's five-minute first-byte limit. Preserve explicit
  header/chat idle/overall deadlines, caller abort through buffered response data,
  byte/backpressure semantics and exact owned socket cleanup. Never proxy cookies,
  auth headers, redirects or non-loopback destinations through this transport.
- Local Ollama discovery uses its actual loopback installed-model catalog. The owner
  explicitly authorized v0.5 automatic maintenance of selected installed model tags
  and the app-managed Ollama runtime. Initial managed-engine setup and new model/pack
  downloads still require an explicit action. Default maintenance checks and runtime/
  model updates are enabled, but the tracked-model list starts empty. Track exact
  reviewed catalog tags after an app download or an explicit choice to track an
  installed tag; never automatically add a model family, larger variant or new tag.
  Check at startup and hourly, with failed-check retries backing off from 15 minutes
  to at most six hours; poll for idle application every minute. Apply only while
  idle, with no active native jobs, queued/active downloads or loaded Ollama models.
  Persist runtime-install failure backoff (15 minutes to six hours); cancelling a
  managed update pauses automatic retry for one hour. Never loop large failed
  downloads every idle tick. Model pulls persist bounded failure backoff per exact
  tracked tag; cancelling a tag pauses it for one hour across restart. Explicit
  retries may bypass that timer. Guard Ollama
  inference during maintenance; unrelated provider work must remain available.
  Registry manifest/config hashes, unchanged reviewed licence-layer digests
  and local-weight checks must succeed before automatic model updates. Changed
  licence metadata pauses maintenance for explicit review. Offline/failed checks
  are unknown, not current. Do not promise instant latest state with the app closed.
  Managed Windows Ollama uses official portable archives for x64/arm64, verified
  SHA-256, a private loopback port, an owned child process, disabled cloud routes and
  a separate persistent model directory. Preserve the previous verified runtime on
  a failed versioned update. Never run the global installer, kill processes by name
  or automatically upgrade/stop an external Ollama installation on port 11434.
  Exclude cloud routes and do not promise an installed, free or up-to-date model
  before actual discovery. Do not expose Ollama publicly.
  The bundled catalog in office-contracts is a reviewed metadata snapshot, separate
  from installed state. Keep provenance, exact tag/bytes/license and text-only scope;
  do not imply all catalog models passed inference tests. Starter packs require
  explicit download, bounded sequential queues and cancellation. RAM guidance is
  advisory for one loaded model, not GPU detection or a speed guarantee.
- Runtime/model maintenance is separate from Agent Office application delivery.
  The private GitHub application update channel remains manual source/artifact
  installation; do not claim automatic application updates, a new binary or Windows
  acceptance without recorded evidence. Preserve data and maintenance preferences
  across restarts and cancellation. Historical v0.4 manual-only update evidence does
  not describe the owner-authorized v0.5 maintenance policy.
- Native work directories and prompt/context isolation do not establish OS isolation.
  Native Windows Claude Code has tool permissions, not an OS sandbox; never label it
  sandboxed. Codex uses its real native sandbox/approval configuration. Do not bypass
  either runtime's approvals or silently enable MCP/project/user settings.
- Desktop 0.8 build workflows attach local tools only to the exact server-reserved
  request with actual installed completion/tools capability. Normal Ollama chat
  remains text-only. Preserve one-time scoped permission decisions, full-content
  write review, source-hash CAS, portable path/link exclusions and bounded history,
  tool calls, attempts and elapsed time. No shell or package executor is provided.
- A workflow may repair observed verification failure within its existing budget;
  approval decisions, provider failures, changed definitions and ambiguous restart
  never silently dispatch new work. Cancellation retains operational slots until
  exact owned teardown is confirmed. Stop scheduling and quiesce workflow/runtime
  operations before SQLite shutdown. Never publish a late cancelled/expired check.
- The latest check on the exact index.html source must include actual interaction
  followed by a nonempty behavioral assertion before automatic Results review.
  Keep source/run/task/worker attribution, idempotent recovery and owner-only review.
  Task delivery metadata is separate from response status/version. Failed builds
  stay in Review; only an exact accepted result enters Done. Changed goals or
  assignees cannot inherit an old definition's Accepted label.
  Local task and project-goal revisions advance transactionally on actual
  definition changes, including A→B→A edits. Capture them in workflows and compare
  them at dispatch, atomic Results publication and Taskboard presentation. Legacy
  unknown snapshots need fresh review; runtime-only updates do not advance them.
  Tool-build history may use up to 32,768 tokens/60,000 serialized UTF-8 bytes only
  when actual model metadata reports at least that capacity. Recheck each turn;
  ordinary chat and smaller/unknown models retain their existing bounds. Never
  silently truncate history or equate a catalog label with available context/RAM.
  Model-facing browser tools must explain exact per-action fields and required
  paths; malformed calls remain rejected with safe actionable field errors.
  Static parser failures expose only fixed safe categories and trusted numeric
  inline-script locations. Never copy parser identifiers, literals, source, paths
  or stack text into model-facing diagnostics. Keep compile-only scope explicit.
  Browser check storage is ephemeral; it is not Results persistence evidence.
- Portable backups encrypt bounded data-only snapshots, exclude integration keys,
  native sessions and transferable execution consent, validate trusted schema and
  paths, and restore only into a fresh separate destination. Preserve source data;
  reconnect providers after restore. Strip local revision/workflow metadata only
  in the disposable snapshot and return all restored build tasks to Review,
  including previously accepted tasks; preserve historical Results and feedback.
  This does not implement automatic sync.
- Use actual provider outcomes for worker status and messages; do not simulate
  completed work. Durable autonomous cross-vendor orchestration is a separate feature.
- Foreground ChatGPT-assisted tests follow ADR 0003. Use only newly created,
  immutable test offices and actual replies from the active conversation. Never
  fabricate provider credentials, model IDs, approval decisions or live-test evidence.
- Only the authorized user can decide an Approval for its concrete proposed action.
- Native command/file/tool permissions are separate, scope-bound one-time decisions
  from the user. Show actual job, office/worker, command and paths; never self-approve,
  reuse a decision for another request or treat task approval as a native allow-all.
  Reconnecting a native account invalidates stale execution-context approvals.
- Results may show only their exact linked run/job evidence. A CLI exit code or done
  task does not verify execution of a saved script artifact. Label local working
  directories, process outcomes and unverified script execution separately; never
  manufacture script success, deployment URLs or live provider verification.
- A completed response is not a verified product. Preserve incomplete/size-limited
  output with an explicit warning, never silently adopt it as a ready application.
  Result replacements are explicit scoped links; only accepted descendants make
  prior results historical. Preserve original artifacts and feedback, reject forks,
  cycles and stale historical edits, and count current results in Manager summaries.
- HTML previews keep an opaque sandbox. The authenticated parent owns bounded,
  source-bound preview storage and atomic revision saves; never expose credentials
  to the child or add allow-same-origin. Conflicts/lost acknowledgements retain
  local edits for export and explicit reload. Code toggles, background refresh and
  changed result kinds must not silently discard a live preview/recovery copy.
  Changing code in place starts new source storage; recommend a separate explicitly
  linked result to retain a previous app. Storage acknowledgements are not tests.
- Saved preview frames/descendants cannot open OS links or navigate away. Trusted
  main-document links use the validated external handler; retain parent exports.
  Exit confirmation must be asynchronous so deciding to stay does not stop model
  output, HTTP handling or status updates. Coalesce pending close/quit decisions.
  Keep the backend alive until the actual window closed event. Discard approval
  binds to an exact changing preview snapshot; honor new/unknown unload vetoes.
- Site sign-in does not grant provider plan usage. Hosted plan-sharing OAuth remains
  a separate registered integration. Desktop native subscription sign-in is a
  distinct implemented Codex route; Claude subscription integration remains gated
  on provider approval. Implementation/tests do not prove real user sign-in or a
  successful live task on the target Windows computer.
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
