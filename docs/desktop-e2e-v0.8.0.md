# Desktop 0.8.0 verification

Date: 2026-11-16.

This version implements the explicit local Build & verify workflow, approved
workspace tools, source-bound HTML check evidence, bounded repair and cancellation,
and encrypted portable backups. See [ADR 0006](adr/0006-local-build-workflows.md)
and the [Hebrew usage guide](local-build-workflows.he.md).

## Current verified checkpoint

- `npm run check`: lint and all workspace typechecks passed; **961 tests passed**.
  Seven separate PostgreSQL integration tests were skipped locally because this
  check did not set `TEST_DATABASE_URL`; Foundation CI runs them against PostgreSQL.
- `npm run build` and `npm run desktop:build`: passed.
- Controlled private evidence-storage helper: **16 tests passed**.
- Real isolated Electron HTML checker: **22 assertions across nine actual renderer
  cases**. These cover interactive controls, false assertions, real script errors,
  check-only storage separation, cancellation and a hard infinite-loop deadline.
  A direct positive-control WebRTC source reached task-owned STUN/TURN listeners;
  the protected checker's proxy/UDP policy produced zero UDP packets/TCP connections.
- Full Office UI/API/SQLite workflow: **24 assertions**, six explicit synthetic
  owner decisions and five screenshots. Authored provider protocol responses built
  a deliberately broken task board, failed an actual browser check, then repaired
  it in a second bounded attempt. Results preserved the exact source/run/hash,
  interactive task creation/completion, reload persistence and owner feedback.
  Manager scoping, cross-office rejection and cancellation without an unapproved
  file write were checked. This is actual app/browser execution with controlled
  provider responses, not live AI inference or a real owner's approval.

The Windows workflow now includes the two new source-level Electron suites before
packaging, and saves only curated JSON/PNG evidence. Windows installer acceptance
for 0.8.0 is pending at this checkpoint. The published 0.7.1 installer is historical
and does not contain these features. No hosted v6 deployment or D1 data was changed.

## Genuine local inference: preserved unsuccessful product attempt

An isolated official Ollama 0.40.16 CPU engine and qwen3:0.6b were downloaded to
task-only scratch storage. The official archive checksum and all five local
model/config layer hashes were verified. Cloud routes were disabled and CPU
affinity bounded to four cores. No global engine, paid API or provider login was
used. A real smoke inference completed in 4.832 seconds and proposed a valid
`list_files` call; proposing the call did not execute a tool.

The genuine full counter-build attempt subsequently received a real service 500
after approximately five minutes in its first generation. It performed no tool
operation, changed no file and ran no browser check. The workflow stopped blocked
and did not invent a result or silently retry a provider failure. The engine-side
cause is being investigated; this attempt is **not an accepted local AI product**
and does not demonstrate that the smallest model can perform complete builds.

## Regression coverage and limits

Tests cover portable-path/link boundaries, complete-content permission review,
stale-write protection, full tool history and model context limits, unsupported
models, malformed/remote/truncated tool calls, late cancellation, confirmed child
teardown, occupied slots, bounded repair, changed definitions, restart ambiguity,
idempotent result publication and preserved owner acceptance/feedback. Backup
tests use real disposable files/SQLite and cover encrypted round trips, tampering,
wrong passphrases, credential/session exclusion, trusted schema, new destination
only, owner scope, links and file limits. Route tests cover transfer locks and
secret-safe errors.

The automatic build lane currently targets one assigned Ollama worker and a
standalone `index.html` of at most 80,000 UTF-8 bytes. It has no shell, package
installer, generic script executor or automatic cross-provider delegation. The
model proposes its own named checks; their success is limited evidence, not a
complete independent acceptance test. Results always requires owner review.

The protected browser-check session has its own network policy; its actual tests
do not establish a new policy for the existing saved Results preview session.
Filesystem capabilities do not provide OS isolation against a malicious process
running as the same local user. Check storage is ephemeral and is separate from
the Results persistence bridge. Abrupt OS/process termination can leave unknown
external-process outcomes; normal cancellation waits for owned teardown.

Portable restore requires a compatible app schema and reconnecting providers.
It moves supported workspace data, not model weights, provider/native credentials,
pending execution consent or this Codex conversation. It is not automatic cloud
synchronization. Real Codex owner sign-in remains unverified, and the Claude
subscription integration retains its provider-approval gate.
