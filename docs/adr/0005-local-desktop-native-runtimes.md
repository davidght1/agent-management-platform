# ADR 0005: local desktop offices and official native runtimes

Date: 2026-11-11

Status: Accepted and implemented as a desktop alpha. Native account sign-in and
live subscription inference on the user's Windows computer remain separate
verification steps; source tests and packaging do not establish that verification.

## Decision and scope

The owner clarified the delivery target: download the private Git repository or
an installer, launch Agent Office with a desktop icon, and use the existing virtual
office interface on that physical computer. A hosted server is not required for
this version. Existing ChatGPT/Codex and Claude Code subscriptions are the primary
native routes, with local Ollama models and explicitly optional paid provider APIs.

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
native Windows Claude Code uses tool permissions and working-directory/context
scoping, not an OS sandbox. Codex uses its real native sandbox and approval policy.

## Connections and actual execution

| Route | Desktop implementation | Authorization and catalog |
| --- | --- | --- |
| Codex / ChatGPT | Official local Codex app-server | Native browser sign-in; subscription auth/account check and runtime-reported models |
| Claude Code | Official Claude Code through the Agent SDK | Native official sign-in, including visible terminal when needed; subscription auth/account check and runtime-reported models |
| Ollama | Local loopback Ollama chat | Installed-model discovery from the actual local catalog; explicit model pull/update |
| Provider API | Existing API chat/managed coding adapters | Explicit API key and separate provider billing |

The Office never collects a ChatGPT/Claude password, clones a provider login form,
scrapes browser sessions or treats Site/GitHub sign-in as model authorization.
Native sign-in URLs open in the system browser; the official Claude flow may also
open a visible terminal. Bundled native tools and their actual installation/auth
states determine availability. A missing tool, rejected sign-in, missing entitlement
or unavailable model is shown as a real blocker.

Native subscription adapters reject an API-key-authenticated account and remove
inherited provider API overrides from their execution environments. Native account
identity is bound to its connection; sign-out, account changes and reconnects
invalidate affected execution-context approvals. There is no automatic paid API
fallback. Existing plan quotas apply to the Manager and every worker; multiple
workers can consume those quotas faster. The UI distinguishes local native coding,
Ollama chat and paid provider API/hosted managed coding runtimes.

Ollama itself and model weights are separate installations. No model is promised
to be permanently free, installed or current. The UI lists actual installed models
and download progress. Refresh reads the installed catalog; a download or update
requires an explicit pull request. Local-only routes exclude Ollama cloud models.
Hardware, storage and model licences remain properties of the selected model and
computer; there is no unattended model updater.

## Human permissions and usable results

Office task approvals authorize only their concrete recorded proposals. Native
command, file and tool requests are held for a separate owner decision, with the
actual job, project, worker, command and paths visible. Allow once or Deny resolves
only that request. The model cannot approve itself, and an office approval is not
an allow-all for native tools. Claude runs with project/user settings excluded and
an empty strict MCP configuration. Codex retains its official native configuration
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
