# Desktop 0.8.1 audit

Date: 2026-11-17. This is an evidence record for a supervised desktop alpha,
not a guarantee of defect-free software or equal quality across models.
The existing hosted v6 application and its data are outside this change.

## Problems reproduced and fixed

1. **Repeated large model updates.** Failed/cancelled automatic pulls could be
   queued again at the next idle poll. Retry state is now persisted per exact
   reviewed tag: failures back off from 15 minutes to six hours; cancellation
   pauses automatic retry for one hour. Explicit retry still verifies idle state,
   local routing, model/config checksums and the reviewed licence.
2. **Workflow starvation.** Twenty older approvals with future deadlines could
   occupy the scheduler's bounded batch indefinitely. Pending owner decisions
   are now scanned only when their deadlines require processing. An approval
   decision still never implicitly dispatches a new attempt.
3. **Stale execution and acceptance.** Editing a task A → B → A, or changing title
   and description across their concatenation boundary, could revive an older
   workflow/Accepted label. Local SQLite task and project-goal revisions are now
   monotonic, transactional and owner scoped. Workflow dispatch, final Results
   publication and Taskboard presentation compare the captured revisions.
   Legacy workflows without snapshots conservatively need fresh review.
4. **Restore reporting false completion.** A completed response could retain Done
   after backup removed failed or unaccepted build metadata. Restored build tasks
   now enter Review/Needs attention, including historically accepted builds,
   because their local execution/definition metadata does not transfer. Historical
   Results, acceptance and feedback remain intact; the original workspace is
   unchanged. A fresh build establishes current evidence after reconnecting.
5. **Large-office query amplification.** The latest-worker diagnostic set was
   unnecessarily correlated to every historical run. Binding its already fixed
   project/owner parameters retains isolation and diagnostics while letting
   SQLite compute the set once. Tests verify scope, equal-time ordering, bounded
   history and failures outside the normal history window.
6. **Streaming writes blocking the application.** Each text delta rewrote the
   entire native-job ledger. Text checkpoints are now scheduled after 250 ms;
   reservation, session, permission, terminal, cancellation and shutdown writes
   remain immediate. A crash can lose recent unflushed text, and event-loop/I/O
   delay or write failure can extend the interval. No receipts/history are pruned.
7. **Disk errors preventing stop.** A failed state write could prevent cancellation
   or shutdown, leave an unstarted phantom job, or reject an unobserved background
   error write. Failed reservations now start no executor, cancellation/shutdown
   still stop owned work, and undurable tool decisions resolve as denial. Slots
   remain occupied until actual teardown. A safe error explicitly reports that
   recent state durability is not confirmed; physical disk failure is not hidden.

8. **Slow local tool calls cut off after five minutes.** A real 4B CPU taskboard
   run stopped while still generating a tool call, before producing a file. Node
   24.22.1/Undici 7.30.1 and the actual Electron Node 24.22.3/Undici 7.30.2 both
   default to 300-second header/body timeouts. Both the app and QA forwarder used
   that transport, so the observed race cannot identify which timed out first.
   A dedicated `node:http` transport now owns each numeric-loopback connection,
   preserves bytes/backpressure, rejects auth/redirects and honors cancellation.
   Chat has explicit 20-minute header/idle/overall bounds; ordinary response idle
   remains five minutes and caller metadata/run deadlines still apply. Fourteen
   real HTTP tests cover slow headers/body, absolute deadlines, abort, buffer/end,
   body cancellation/errors, redirects, request bounds and owned socket cleanup.

9. **Manager calling an obsolete definition current.** Task presentation correctly
   noticed changed task/project revisions, but prepared Manager context still
   described old accepted artifacts as current deliverables. A separate local
   `buildDefinitionScope` and latest/prior workflow scope now distinguish current,
   changed, unknown and unavailable definitions. Exact latest-task counts and
   all-history unconfirmed-stop counts survive compact context fitting. Accepted
   Result/feedback history and replacement-lineage semantics remain unchanged.
   Counts of current artifact lineage no longer imply fulfillment of revised goals.
   The history query reads narrow metadata; at most twelve selected check records
   are loaded. Four helper cases and three actual prepared-prompt regressions
   cover ABA edits, unchanged acceptance, prior workflows, isolation and fitting.

10. **Repair history stopped a valid next correction.** The first genuine 9,280-byte
    repair retained all source/tool history, but its next 30,648-byte context was
    blocked by the 30,000-byte cap. The actual previous prompt was 7,702 tokens,
    and the installed model reported a 262,144-token window. Explicit tool builds
    now allow up to **32,768 requested tokens / 60,000 serialized history bytes**
    only when actual conservative model metadata supports at least 32,768 tokens.
    Ordinary chat and unknown/smaller models keep their existing bounds. Every
    later turn rechecks metadata; complete tools/history remain intact. Seventeen
    new cases cover limits, invalid-call repair, permissions, UTF-8/escaping and
    capacity changes. More context can need additional RAM; guidance is visible.
11. **Ambiguous declared browser fields.** `check_html` exposed optional `text` and
    `value` without saying which action required each. Tool descriptions now give
    exact action/field requirements and a complete valid relative-path example.
    Missing fields produce safe indexed errors. Strict validation is preserved:
    no implicit path, aliases, silently corrected calls or unrequested execution.

## Security and dependency checks

- Electron was patched from 45.3.0 to **45.3.3**. The actual executable reports
  Chromium **156.0.8078.100**, Node **24.22.3** and V8 **15.6.75.57-electron.0**.
- Vitest **4.1.12** removes the old tinypool critical advisories
  GHSA-5gmw-xhrv-c9v3 and GHSA-85c8-ppgw-ccpr. TypeScript-ESLint resolves to
  **8.73.0**. The lockfile is retained; there was no forced bulk dependency update.
- `npm audit --audit-level=high` passes. The complete graph moved from 19 affected
  nodes (two critical, 17 moderate) to **ten moderate development/build nodes**.
  `--omit=dev` reports no known advisories. This distinction does not by itself
  certify the Electron runtime, which is deliberately a development dependency.
- The remaining two advisory families concern build-time minimatch glob
  amplification and a nested Drizzle/esbuild development server. Reviewed build
  calls do not enable the triggering minimatch optimization or start that server.
  They remain documented rather than hidden through incompatible downgrades.
- Both CI workflows reject high/critical advisory findings. GitHub Actions are
  pinned to the exact commits returned by their official v4 references on this
  date, including historical private publication workflows.
- The main Electron contents now use `disable_non_proxied_udp` for WebRTC address
  privacy. Existing loopback authentication, Host/Origin checks, owner/office
  isolation, one-time permissions, context isolation, sandboxing, navigation,
  source-bound previews, encrypted backup and stale-write tests remain required.

An additional dynamic saved-Results WebRTC check was **not completed**: the
workspace's automatic security review rejected the specialist action as possible
cybersecurity risk. It is not recorded as passed. Existing protected-checker
network tests use a separate session and do not prove complete saved-preview
network isolation. The new UDP policy is not a complete network sandbox; TCP
relay behavior in saved Results remains unverified. No account tokens, provider
credentials or real owner approvals were used to bypass this limitation.

Codex remains pinned to **0.167.1** and Claude Agent SDK to **0.3.322**. Public
Codex 0.169.0 protocol comparison found additive changes in used request/event
schemas, but a package upgrade and positive owner-account run were not part of
this accepted graph. Model catalog refresh is separate from CLI/app delivery.

## Recorded verification

- Final integrated `npm run check`: lint, all workspace TypeScript checks and
  **1,127/1,127 tests in 88 files**, with no skips. Seven tests used a new
  disposable PostgreSQL 17 database. Vitest completed in 23.41 seconds.
- Final `npm run build`, `npm run desktop:build`, and the 16 evidence-helper
  tests passed.
- Focused fault tests verify initial-reservation rollback, cancellation while
  teardown remains pending, observed terminal-write failure, shutdown, undurable
  permission denial and removal of misleading allow observations. Existing
  HTTP/runtime/account/catalog/workspace tests passed together (**121/121**).
- Actual Electron GUI suites without inference: UI **76**, knowledge **18**,
  editing **12**, office workflow **18**, preview reliability **31** assertions.
  Browser checker **22** and authored build workflow **26** are separate scopes:
  **203** assertions total. The authored workflow uses synthetic provider replies
  and six synthetic-owner decisions, not a real model or owner acceptance.
- The optional actual-chat model lane was skipped in that GUI invocation. Genuine
  local-model products are tracked separately; no skipped lane is counted as pass.
- The private evidence-storage helper passed **16/16** tests.

The initial [Foundation CI run](https://github.com/davidght1/agent-management-platform/actions/runs/44062523538) passed 1,053 tests on source `f95b814`. Its paired Windows run
`44062523523` was deliberately cancelled after the genuine model test exposed
the transport timeout; it did not deliver an accepted installer. Final transport
source and Windows acceptance are recorded separately.

## Performance evidence

The protected HTTP/SQLite benchmark used eight fresh offices, 30 workers and 80
unresolved tasks per office, up to **24,000** synthetic historical runs/tasks.
At 3,000 histories per office, detail latency moved from **6,254 ms median /
7,597 ms p95** to **26.85 ms median / 46.55 ms p95** in the clean follow-up.
Both records retain actual source hashes and sample counts.

A 200-request polling sample after the fix took 6.14 seconds, median 26.98 ms /
p95 45.07 ms. After explicit GC, Node heap was approximately 47.30 MB before and
47.31 MB after. This is a bounded retention sample, not a proof of no memory leaks.
The 122.8 MB database reopened in 4.85 ms and preserved unresolved queues. A legal
200-result payload near the per-artifact limit measured 16.1 MB, median 226 ms /
p95 364 ms; this remains a substantial payload rather than an unlimited scale claim.

The matched quiet native-ledger comparison retained 1,000 historical jobs with
8,000-byte outputs and delivered a 64-chunk response burst. Application overhead
fell from **1,696 ms to 133 ms**, process CPU from **1,675 ms to 138 ms**; kernel
reported block outputs fell from 1,136,128 to 66,816. Both protocol-fixture runs
verified intact output, history, concurrency rejection, cancellation and context
limits. These measure app overhead rather than real model generation speed.

[Windows checkpoint 44066193801](https://github.com/davidght1/agent-management-platform/actions/runs/44066193801)
passed on source `9b40329`: 256 installed-app assertions (225 local-model/UI
plus 31 preview), separate 22 checker + 26 authored-workflow assertions, managed
engine 18 and owned-service helper 10. One optional real-service outage/recovery
lane remained skipped at that checkpoint. Its private QA draft and exact installer
are preserved; the Manager correction requires a new final installer acceptance.

The final Windows QA wrapper now enables the previously optional real outage lane
using a fresh wrapper-owned directory and nonce. It verifies the exact owned
engine PID/start/executable/hash and exclusive listener, stops only that service,
checks offline blocking without hidden runs, then restarts the same verified
binary/model store and requires a genuine resumed response. Its **28 controlled
phase/receipt tests** passed, including nonce/order/path/link and timeout cases.
Startup observer controls use a separate fresh directory, verified by a real-file
wiring regression; phase validation remains strict. These are coordinator tests;
actual Windows outage acceptance is recorded only
once the new installer run completes.

## Genuine model checkpoints

The first qwen3.5:4b attempt was operator-cancelled to release the dependency
installation gate; it is not a model-quality failure. On an intermediate immutable
bundle, qwen3:4b-instruct-2507-q4_K_M built a counter in one attempt: eight actual
checks and twelve independent/UI assertions passed, including trusted 0→1→2
clicks. It took 402 seconds. Its driver correctly rejected final-candidate status
because runtime source changed during the run. The model narrative also confused
its syntax-only caveat with separate browser observations; that caveat was clarified,
and model self-report remains separate from observed evidence.

The first final-source taskboard attempt was transport-blocked before any file or
check was produced. The subsequent run used the shared bounded HTTP transport in
both hops and produced 7,287 bytes of genuine HTML after a 724.861-second request.
The source had real literal-input, filtered-item identity and checkbox naming
defects; its own empty-list visibility check failed, and a long final discussion
hit the 20-minute run cap. No Ready/Accepted product was claimed. The first coding-model repair wrote a
9,280-byte artifact but supplied an invalid browser call and then reached the
complete-history cap; no browser check or success was claimed. Archived-artifact
owner replay and a final explicitly approved repair remain separate evidence. A separate
owner-feedback repair handoff now uses the exact archived source, fresh task/tool
approvals and the explicitly selected coding-category qwen3.5:4b model. The owner
test also corrected its insertion-order assumption; original receipts remain. Driver evidence now binds all source/migrations/web assets, actual
esbuild inputs, compiled bundle, driver and focus helper; a final verdict requires
independent acceptance, unchanged inputs, no renderer errors and clean owned
shutdown. Selected accessibility checks are not a complete WCAG audit.

## Models, cost and current product limits

See [the model-maintenance audit](model-maintenance-audit-2026-11-17.md) for all
30 registry checks and the correctly blocked upstream config-length inconsistency.
The current official stable Ollama observed here is **0.40.16**. A reviewed model
snapshot, an installed model, successful metadata refresh and successful inference
are distinct facts; none alone establishes universal quality.

Local Ollama has no application hourly or per-token charge and no automatic paid
fallback. It still consumes the computer's RAM/CPU/GPU, storage, electricity and
download bandwidth. Context, concurrency, tool, elapsed-time and repair budgets
protect reliability. A small CPU model is not guaranteed to match a commercial
frontier model, and more simultaneous models can reduce useful throughput.

The automatic build lane supports one assigned local worker and a standalone
`index.html` up to 80,000 UTF-8 bytes, with bounded approved file/browser tools.
It does not provide arbitrary shell/npm execution, generic backend deployment,
unattended cross-provider orchestration or automatic cloud synchronization.
Independent behavioral acceptance and owner review remain necessary. Native
Codex positive owner sign-in/inference is unverified in this environment; Claude
subscription integration still requires provider approval. Existing separately
billed API connections retain their explicit cost distinction.

Remaining verification includes real target-machine account/plan behavior,
hardware-specific model quality/performance, physical disk/power loss, full native
backup-dialog automation and future dependency/provider/model changes. The report
does not state that there can never be anything left to test.
