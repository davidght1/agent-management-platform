# Desktop 0.8.0 verification

Date: 2026-11-16.

This version implements the explicit local Build & verify workflow, approved
workspace tools, source-bound HTML check evidence, bounded repair and cancellation,
and encrypted portable backups. See [ADR 0006](adr/0006-local-build-workflows.md)
and the [Hebrew usage guide](local-build-workflows.he.md).

## Current verified checkpoint

- `npm run check`: lint and all workspace typechecks passed; **999 tests passed**.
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

## Genuine local inference: one functional counter, with failures retained

An isolated official Ollama 0.40.16 CPU engine and qwen3:0.6b/qwen3:1.7b were
verified against official archive and actual registry layer hashes. No global
engine, paid API, provider account or real owner office was used.

The first full 600M test stalled under an artificial QA CPU-affinity mismatch:
Ollama selected five threads while the test engine was pinned to four logical
CPUs. Identical controlled requests succeeded after restoring all five permitted
logical CPUs; the environment's four-core effective quota remained unchanged.
The local forwarding route's first 500/timeout is preserved as setup/transport
failure, not a completed product or a general model-quality verdict.

With the setup corrected, the 600M model wrote a counter but twice claimed checks
without invoking `check_html`. The workflow exhausted its attempt budget, retained
failed evidence and published no review result. A first 1.7B run repeatedly invented
an optional cryptographic precondition and was stopped diagnostically. This exposed
an unnecessary model-facing field: `write_file` now requests only path/content;
the server still captures the old digest, shows exact content and enforces its
unchanged stale-write guard after owner permission.

The next genuine **qwen3:1.7b** run built a 357-byte incomplete first draft, failed
an actual static check, and repaired it on attempt two. Its 530-byte complete
counter passed **eight actual static/browser checks**. Independent trusted pointer
checks in Results verified the initial **0**, first click **1**, and second click
**2**. The run recorded **nine assertions, seven synthetic-owner UI decisions,
two screenshots and zero frontend errors**. Result status stayed `ready_for_review`;
this was not acceptance on behalf of the real owner. The source SHA-256 is
`4d8e8e2d781450e50345d0f59fbfdf0934001da43c39d3431480518ea9b8be63`.

This verifies one minimal counter with this actual model and tool interface, not
all models, complex sites or universal output quality. Negative attempts remain
part of the evidence. Four exact owned engine processes were subsequently stopped;
none remained active and its loopback listener closed. No model weights, native
keys, profiles or raw engine logs are included in Git or QA uploads.

## Regression coverage and limits

Tests cover portable-path/link boundaries, complete-content permission review,
stale-write protection, full tool history and model context limits, unsupported
models, malformed/remote/truncated tool calls, late cancellation, confirmed child
teardown, occupied slots, bounded repair, changed definitions, restart ambiguity,
idempotent result publication, empty-description tasks and preserved owner acceptance/feedback. Task cards use the separate build state: failed builds stay in Review; only the exact accepted result enters Done. Editing the goal or assignee marks the old build as changed without rewriting its accepted history. Backup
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
