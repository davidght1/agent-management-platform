# ADR 0006: bounded local build workflows and portable workspace backups

Date: 2026-11-16

Status: Implemented in desktop 0.8.0 source. Installer and live-model acceptance
are recorded separately in the version's verification report.

## Build workflow

Tasks now provide an explicit **Build & verify** action for an assigned local
Ollama worker. This is a bounded, single-worker build/check/repair workflow, not
cross-provider delegation. Normal conversations keep their text-only adapter.
The trusted desktop host enables tools only for the exact reserved workflow
request and authoritative office/worker/task scope. Actual local model metadata
must advertise completion and tools; an unsupported model stops with an error.

The adapter exposes only `list_files`, `read_file`, `write_file` and `check_html`.
Every operation retains a separate, concrete one-time owner permission. Writes
display the complete proposed content and old/new hashes, recheck the file after
permission and use a private atomic replacement. There is no shell, package
installation, arbitrary script runner, repository credential or external-machine
executor. Portable path checks reject hidden/credential paths, traversal, Windows
devices, symlinks, junctions and multiply-linked files. These are constrained file
capabilities, not isolation against a malicious process running as the OS user.

Tool inference retains complete assistant/tool history within its context budget,
with at most twelve model turns and forty operations per attempt. A workflow has
one to five attempts and one to thirty elapsed minutes. Four active local slots
and one active run per worker include work still stopping. Cancellation waits for
stream/tool/owned-process teardown; unconfirmed stops remain operationally busy.

SQLite records the attempt before dispatch, the exact request/run/approval and
definition hash. Verification failures can start a bounded repair with the actual
failure supplied. Provider failures, denied tools, changed definitions, missing
capabilities and interrupted submissions require attention. Task approvals never
start inference themselves; the owner explicitly continues after the decision.
Every repair retains its own concrete approval and file/tool requests.

Restart records interruption, preserves the exact old run and never silently
restarts an ambiguous submission. Closing the app stops scheduling, interrupts
owned runtimes and waits for pending workflow operations before closing SQLite.
An abrupt OS/process failure cannot establish that every external process stopped;
saved unknown outcomes require review.

## Verification and results

Static checks inspect a complete standalone HTML document and compile classic
inline JavaScript without running it. The real browser checker uses a fresh
Electron renderer with sandbox/context isolation, no Node or Office session,
bounded check-only memory storage, declarative DOM operations and a native time
limit. Verification evidence identifies exactly which checks actually ran.

The current automatic delivery format is `index.html`, at most 80,000 UTF-8 bytes.
Its latest check must be a passed browser check with an interaction followed by a
behavioral assertion. The artifact bytes, SHA-256, office, worker, task and exact
run must agree. Changed, stale, static-only or incomplete evidence cannot publish
an automatically prepared review result. Cancellation/deadline guards apply to
result insertion as well as workflow state.

Passed checks produce **ready for review**, never owner acceptance. The model
chooses its declared checks, so they are not an independent proof of every user
requirement. Results retains a usable preview, feedback and source-bound check
details. Scripts and full backend/multi-file applications do not acquire a new
executor through this feature. Existing Codex execution remains separate.

Manager briefings receive bounded workflow status and pending permission metadata
from the same office, fitted with existing snapshot excerpts before local context
limits. They do not receive other workers' private conversations or file contents.

## Moving data

AI Integration provides encrypted backup and restore through native file dialogs.
AES-256-GCM with scrypt encrypts a bounded, consistent data-only SQLite snapshot
and regular worker files. Restore requires a compatible app schema and a fresh
destination, retains original data and opens a separate workspace with a new local
encryption key. Connections, provider credentials, native sessions, pending consent,
transient workflows, model weights and dependency caches do not transfer.
Reconnect providers on the destination. User-authored chats/source may themselves
contain sensitive data and remain protected by the backup passphrase.

Backups wait for workflows, active runs, downloads and unconfirmed stops to finish.
Mutations are blocked while a native transfer dialog is active. This is explicit
export/restore, not automatic cloud synchronization or Codex chat-history sync.

Task response status/version remains unchanged. Desktop task reads add a separately
scoped build state and exact result review. Failed or unreviewed builds stay in
Review; only the exact accepted result enters Done. Changed task goals/assignees
cannot inherit the previous definition's Accepted label.

The hosted v6 deployment and immutable D1 migrations remain unchanged.
