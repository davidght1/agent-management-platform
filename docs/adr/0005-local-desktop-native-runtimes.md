# ADR 0005: local desktop offices and official native runtimes

Date: 2026-11-11

Status: Accepted and implemented as a desktop alpha. Codex account sign-in and live
subscription inference on the user's Windows computer remain separate verification
steps. Claude subscription integration is blocked pending prior Anthropic approval;
source tests, packaging and user consent do not establish that provider approval.

## Decision and scope

The owner clarified the delivery target: download the private Git repository or
an installer, launch Agent Office with a desktop icon, and use the existing virtual
office interface on that physical computer. A hosted server is not required for
this version. Existing ChatGPT/Codex subscriptions and local Ollama models are
supported routes, with explicitly optional paid provider APIs. The requested Claude
subscription route requires prior Anthropic approval, which this product does not
have. Its official CLI can be opened as a separate standalone tool.

The existing hosted v6 office and its owner-private Cloudflare D1 records remain
separate and preserved. This decision implements the local route anticipated by
[ADR 0004](0004-subscription-first-connections.md); it does not grant a hosted app
plan-sharing client registration or authorize a hosted OAuth shortcut. The hosted
office continues to follow [ADR 0002](0002-virtual-office-control-plane.md), and its
foreground ChatGPT-assisted tests remain governed by [ADR 0003](0003-chatgpt-assisted-test-offices.md).

## Architecture

`apps/desktop` is an Electron application that serves the existing web build and
office API from a process-owned loopback HTTP listener. The renderer has no Node
integration; context isolation, the Electron renderer sandbox and web security
remain enabled. A fresh HttpOnly process capability and exact Host/Origin checks
protect the listener. Browser-supplied identity headers are removed; the trusted
desktop process supplies the stable local owner. Existing API owner/project checks
still apply. This is a single local workspace, not a remote multi-user server.

The shared office domain uses local `node:sqlite` through a D1-compatible adapter.
Existing immutable office migrations are applied with recorded hashes; desktop
runtime/provider enum extensions and native metadata remain local. Updates back
up existing databases before schema changes, apply changes atomically, and verify
foreign keys. Unknown or inconsistent existing databases fail rather than being
reseeded. Hosted migrations and the deployed D1 schema are not rewritten for local
runtime support.

The application data directory stores `office.sqlite`, its stable local owner/key
configuration, and scoped runtime workspaces. Optional API secrets use the existing
AES-GCM connection storage with a local key protected by OS secret storage where
available; the owner-file fallback remains private local configuration. Official
provider tools retain their own sign-in state. Do not commit, package or publish
these files or copy native credentials into browser storage.

Every Project remains a separate large office with its own Manager. Workers retain
their own conversation/context, tasks, permissions and scoped working directory.
Provider-native session identifiers and actual job observations are associated with
the run. This logical separation must not be represented as OS process isolation:
native Windows Claude Code, used standalone or in a future approved integration,
uses tool permissions and working-directory/context scoping, not an OS sandbox.
Codex uses its real native sandbox and approval policy.

## Connections and actual execution

| Route | Desktop implementation | Authorization and catalog |
| --- | --- | --- |
| Codex / ChatGPT | Official local Codex app-server | Native browser sign-in; subscription auth/account check and runtime-reported models |
| Claude Code subscription in Office | Disabled pending prior Anthropic approval | No Office SDK sign-in, connection or inference; user approval cannot enable it |
| Standalone Claude Code | Open unmodified official CLI in its own terminal | Its own native sign-in and conversations; no Office worker runs |
| Ollama | Local loopback Ollama chat | Installed-model discovery from the actual local catalog; explicit model pull/update |
| Provider API | Existing API chat/managed coding adapters | Explicit API key and separate provider billing |

The Office never collects a ChatGPT/Claude password, clones a provider login form,
scrapes browser sessions or treats Site/GitHub sign-in as model authorization.
Codex sign-in URLs open in the system browser. Standalone Claude Code opens a
visible terminal and manages its own sign-in outside the Office. Native tools and their actual installation/auth
states determine availability. A missing tool, rejected sign-in, missing entitlement
or unavailable model is shown as a real blocker.

The enabled Codex subscription adapter rejects an API-key-authenticated account and removes
inherited provider API overrides from their execution environments. Native account
identity is bound to its connection; sign-out, account changes and reconnects
invalidate affected execution-context approvals. There is no automatic paid API
fallback. Existing plan quotas apply to the Manager and every worker; multiple
workers can consume those quotas faster. The UI distinguishes local native coding,
Ollama chat and paid provider API/hosted managed coding runtimes.

Anthropic's [Agent SDK quickstart](https://platform.claude.com/docs/en/agent-sdk/quickstart),
[SDK overview](https://platform.claude.com/docs/en/agent-sdk/overview) and
[Claude Code legal guidance](https://code.claude.com/docs/en/legal-and-compliance)
require prior approval before third-party products offer Claude.ai login or route
subscription usage through the SDK. This app has no such approval. Production
Claude subscription SDK login, connection and inference paths therefore remain
gated, with an explicit `requiresProviderApproval` status. Protocol implementations
may be exercised by controlled test fixtures; that is not a production authorization
switch or evidence of Anthropic approval. Manual login in the standalone CLI and
owner permission do not unlock the gate. Optional Anthropic API credentials remain
available with separate API billing. Standalone terminal commands and conversations
must not be imported or represented as Office runs automatically.

Desktop v0.4 bundles an offline metadata catalog of 30 reviewed local model tags
and three starting packs. The catalog can be browsed without a running Ollama
service; it does not establish installation or model quality. Ollama itself and
model weights are separate installations. A download or update requires an
explicit pull request, with at most eight queued/active models and a single
sequential download lane. Cancellation preserves installed weights and resumable
partial blobs. There is no unattended model updater.

Worker model selection comes from actual local discovery with text-generation
capability and remote-model checks. Local-only routes exclude Ollama cloud models.
The adapter accepts text and does not execute native tools. RAM guidance assumes
one loaded model; observed free disk refers only to the app-data volume, which
can differ from Ollama storage. GPU capacity is not detected. Metadata, licences,
recorded minimum Ollama versions and verification limits are documented in the
[local model guide](../local-models.md). Reviewed registry metadata is not evidence
that every catalog model was downloaded, benchmarked or run successfully.

## Human permissions and usable results

Office task approvals authorize only their concrete recorded proposals. Native
command, file and tool requests are held for a separate owner decision, with the
actual job, project, worker, command and paths visible. Allow once or Deny resolves
only that request. The model cannot approve itself, and an office approval is not
an allow-all for native tools. The gated Claude SDK implementation uses project/user
settings excluded and an empty strict MCP configuration in controlled tests; no
production Claude subscription run is enabled. Codex retains its official native configuration
loading, including user/project settings; this is not full configuration isolation.
Process-local feature overrides disable apps, plugins, lifecycle hooks, shared MCP
connections and automatic skill MCP installation. Before every Codex start/resume,
the native config API supplies the scoped MCP integration names, which are disabled
for that thread. A configuration policy that cannot be verified blocks the task
before a prompt is sent. The Office does not edit global native configuration or
read native authentication files.

Results retain interactive isolated HTML previews, website links, formatted reports,
static SVG and source views. A website URL is not a deployment record. A script's
card may show the exact linked local runtime, work directory, actual CLI process
exit and recorded observations, but **script execution remains unverified** without
evidence bound to that saved script artifact. A done task, generated code, model
response or CLI exit code zero cannot establish that the script ran successfully.
Errors and denied permissions remain visible, and repair/retest instructions cannot
bypass missing credentials, tool availability or required owner decisions.

## Packaging, persistence and continuation

[The Hebrew Windows installation guide](../desktop-install.he.md) is the user-facing
entry point. `Launch-Agent-Office.cmd` prepares the supported Node.js/npm toolchain,
installs locked dependencies, builds, starts the application and attempts to create
a desktop shortcut. The launcher verifies a portable Node download against the
official checksum file and does not require a permanent PATH change or admin install.

The private `Windows desktop installer` GitHub Actions workflow runs checks, builds
and packages a Windows x64 NSIS installer. Its `Agent-Office-Windows-x64` artifact
contains the installer and SHA-256 checksum; it does not publish a public release.
The current workflow does not configure code signing. Only a successful workflow
with an actual artifact establishes installer availability.

Desktop offices, chats, memory, files and job history stay on their original
computer. Git synchronizes committed application source, not SQLite records or
this Codex conversation. Signing into the same model account on a second computer
does not synchronize these local records with the hosted Site or another desktop.
Closing the application or turning off the computer stops local work; interrupted
jobs are reconciled on reopening. Remote access, cloud synchronization, durable
unattended runners and multi-user collaboration require separate future work.

## Verification boundary

Automated checks cover database ownership/migrations, loopback security, native
protocol handling with controlled test transports, connection/runtime separation,
permission presentation and result attribution. They do not authenticate as the
owner or prove live provider entitlements, model output, Windows tool availability
or a successful installer workflow. Verify those outcomes on the actual target
machine and record the evidence separately. Never turn missing live verification
into a fabricated connected account, model list, script result or download link.
Claude's provider-approval gate remains in force independently of a successful
standalone CLI installation/login or these checks.
