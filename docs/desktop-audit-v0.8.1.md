# Desktop 0.8.1 audit

Date: 2026-11-17. This is an evidence record for a supervised desktop alpha,
not a guarantee of defect-free software or equal quality across models.
The existing hosted v6 application and its data are outside this change.

Current acceptance status: source checks and final installed Windows tests passed;
curated Windows receipts and installer bytes are verified. The genuine Taskboard,
Stock and CSV products failed independent review after their recorded bounded
attempts. Passing source tests does not close these product gates. The separately
versioned [0.8.2 diagnostic follow-up](desktop-audit-v0.8.2.md) addresses the
new platform diagnostic issue and records later validation independently.

The [private supervised alpha v0.8.1](https://github.com/davidght1/agent-management-platform/releases/tag/v0.8.1)
preserves release ID `448595637` and every accepted asset ID/hash from its QA
draft. Annotated tag `v0.8.1` resolves to installer source `03f8c2c`. The exact
368,414,325-byte installer SHA-256 is
`f372c636872fa2d23610baf1ff40c84b7e80e58be48a7d729d6d47ca2816f482`.
The sidecar and local export were byte-verified; there was no rebuild/reupload.
Earlier releases are unchanged. This alpha publication does not accept the failed
model-built product or close unverified account/network/quality areas.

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
  HTTP/runtime/account/catalog/workspace tests passed together (**121/121**) at
  the transport checkpoint; the final integrated suite includes their regressions.
- Historical actual Electron GUI checkpoint without inference: UI **76**, knowledge **18**,
  editing **12**, office workflow **18**, preview reliability **31** assertions.
  Browser checker **22** and authored build workflow **26** are separate scopes:
  **203** assertions total, recorded before final persistence hardening. This is
  not a final-source GUI acceptance count. The authored workflow uses synthetic provider replies
  and six synthetic-owner decisions, not a real model or owner acceptance.
- The optional actual-chat model lane was skipped in that GUI invocation. Genuine
  local-model products are tracked separately; no skipped lane is counted as pass.
- The private evidence-storage helper passed **16/16** tests.
- Final Linux directory-package inspection matched all **162 bundled sources**
  with local inputs and all **45 tracked bundled source blobs** with `ad22dae`.
  Web assets, migrations and icons matched the built copies. Its 173 ordinary
  files total 1,425,791,278 logical bytes; the main bundle SHA-256 is
  `fffb1f0179540db542798f0aee3b2bdc09d21296b25934bdb74d00d640e08752`.
  No symlinks, credential/database/model-weight filename matches, or known
  development/advisory package paths were found. This inventory is not exhaustive
  binary dependency or secret detection. A separate binding check confirms the
  subsequent three QA-only changes did not alter bundled production inputs.

The initial [Foundation CI run](https://github.com/davidght1/agent-management-platform/actions/runs/44062523538) passed 1,053 tests on source `f95b814`. Its paired Windows run
`44062523523` was deliberately cancelled after the genuine model test exposed
the transport timeout; it did not deliver an accepted installer. Final transport
source and Windows acceptance are recorded separately.

[Foundation `44078941357`](https://github.com/davidght1/agent-management-platform/actions/runs/44078941357)
passed on `ad22dae`: 1,127/1,127 tests in 88 files, no skips, including the seven
PostgreSQL cases; separate evidence-helper 16/16, lint, eleven workspace typechecks,
build and the high/critical advisory gate passed. The complete audit still reports
ten moderate development/build nodes. This CI used Node 24.22.2 / npm 11.19.1;
local and packaged runtime versions are recorded separately.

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
they do not substitute for the actual installed Windows outage evidence below.

Final [Windows run `44081073752`](https://github.com/davidght1/agent-management-platform/actions/runs/44081073752)
passed on `03f8c2c`: **266 installed-app assertions** (235 local-model/UI + 31
preview), with separate wrapper 10, managed-engine 18, checker 22 and authored
workflow 26 assertions. The workflow's `skipped` list is empty. Its real owned
Ollama outage used a matching coordination nonce, an unchanged executable hash
and model store, and a different restarted PID. The app rejected offline work
without hidden/paid fallback inference. After explicit reconnect and Run actions,
new run `abd83318-e3d5-4b1f-b816-af48a2752eed` completed with `READY.`. Recovery
does not mean automatic continuation of the interrupted task. The owned service
was stopped at the end; an existing service was never adopted.

Windows source-unit checks passed 1,118 tests with nine declared skips: seven
PostgreSQL cases without a database URL, one POSIX terminal/quoting case and one
symlink backup case. Foundation's separate Linux run passed all 1,127 with no
skips, including those cases. Cold model download and cancel/resume were tested.
The live suite exposes no per-job Cancel control and records
`explicitPerJobCancellationTested=false`; internal cancellation tests and app
interruption are separate evidence. Ollama's native Authenticode verification
passed; this does not sign the Agent Office installer, which remains unsigned.

Windows runs `44074451724` and `44078941352` failed before installation because
one new QA assertion compared a canonical directory with a raw Windows path
prefix. The test now compares its parent with `realpath(output)`; production
path validation was unchanged. All 28 coordinator tests passed locally after
the correction. Source `03f8c2c` adds only this test correction and the two preview
storage-oracle corrections described below; bundled production inputs remain
identical to `ad22dae`. Its Foundation/Windows reruns are `44081073751` /
`44081073752` respectively. Failed runs are retained rather than counted as passes.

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
owner replay and a final explicitly approved repair remain separate evidence.
The first replay also exposed a QA error: preview storage is keyed by the trusted
kind/content/revision identity, not by the raw HTML hash. The corrected oracle
records both identities separately. Replaying the exact unchanged 9,280-byte
artifact with no inference passed fourteen behavioral assertions, including
persisted completion and filtered completion, then failed filtered deletion:
the selected delete action had no effect. The later literal-input assertion was
not reached and is not counted as passed. The actual accessibility tree confirmed
the checkbox had a usable associated name; the filter still lacked a name.
A separate
owner-feedback repair handoff now uses the exact archived source, fresh task/tool
approvals and the explicitly selected coding-category qwen3.5:4b model. The owner
test also corrected its insertion-order assumption; original receipts remain. Driver evidence now binds all source/migrations/web assets, actual
esbuild inputs, compiled bundle, driver and focus helper; a final verdict requires
independent acceptance, unchanged inputs, no renderer errors and clean owned
shutdown. Selected accessibility checks are not a complete WCAG audit.

The second coding-model repair used the supported 32,768-token context and
retained its complete 27,695-byte history. After one rejected field mismatch it
submitted a valid browser call: eleven static/browser checks ran, with the final
delete/count assertion failing on the exact old source. The model then attempted
another generation, but reached the native twenty-minute limit without a new
completed write. The 9,280-byte source remained unchanged; no Ready or accepted
Result was produced. The outer QA controller also disconnected during this case,
so its original E2E run is explicitly infrastructure-interrupted. A separate
terminal receipt preserves actual tool/run evidence and exact owned-process
cleanup. No changed approval delay from that interruption was proved, and a stale
manual UI click is not counted as a grant. This is a bounded failure, not a quality
pass or evidence that free models generally cannot build software.

The later QA-only contract commit `e2aada7` strengthens nonempty-title trimming,
a second named filtered-deletion case, visible fresh validation errors, decimal
prefix rejection and exact rendered row counts. Error text is retained for human
row/reason attribution review; numeric tokens alone do not prove semantic accuracy.
These requirements/assertions do not supply implementation code to the model and
do not alter bundled production inputs or retroactively upgrade older verdicts.

The initial genuine Stock run saved 9,071 bytes, SHA-256
`7da186ccfdd2d56a45a9d6f071ab183d496da313f003f7fea9a5d9b77d1adc99`.
Its eight passing `check_html` calls contained action dispatch, rendering or
visibility checks, with **no nonempty behavioral assertion**. The native run
reached twenty minutes; no completed/accepted product was claimed. Source and
compiled inputs remained unchanged and cleanup completed. A separate exact-artifact
replay made no inference and failed its first independent requirement: whitespace
name rejection left the required visible error area empty. Later assertions were
not credited. Source inspection also found incorrect valid-save validation,
fractional-number parsing and row-action selectors. Its feedback repair saved
8,281 bytes, SHA-256
`fbe3822dfe42761158654c9074c29d9c6fdd5aed07c121515a3eb9a9f7a7d056`,
but an actual syntax check rejected the script and skipped browser execution.
The twenty-minute run ended cancelled/blocked, with stable inputs and clean
shutdown. An exact-artifact independent replay also failed, recording the browser
error `Identifier 'nameErr' has already been declared` and the first required
validation failure. Static inspection found the valid-save defect still present.
No accepted Stock product was claimed. Its generic model-facing syntax-failure
message is a separate platform diagnostic issue under correction; it does not
erase the genuine model or product failures.

The genuine CSV case explicitly used `qwen3:4b-instruct-2507-q4_K_M` and saved
8,210 bytes, SHA-256
`4e39b309072f51c321988135015b0a4be360e6b014c48150428f19802c8a53ec`.
Its first real browser check failed an amount assertion. A second bounded attempt
claimed repair/success without any tool calls, changed source or new check; the
workflow did not accept that narrative. The third attempt did not finish before
the original thirty-minute/three-attempt budget. Inputs stayed unchanged and
cleanup completed. The exact-source no-inference replay failed its first count
assertion. Human inspection of the executed first dataset also confirmed rejection
of the valid quoted-comma name, `Rows: 2 / Total: $9.50` instead of `3 / 22.00`,
and incorrect original error-line numbers. Later parser/Unicode/number assertions
were not reached. A blocked `img-src` warning is not proof of payload execution.
[Actual screenshot](qa/desktop-v0.8.1-csv-failure-2026-11-17.png),
[human review](qa/desktop-v0.8.1-csv-human-review-2026-11-17.json) and
[exact failed-source archive](qa/desktop-v0.8.1-failed-product-source-index-2026-11-17.json)
are retained; no successful product was claimed.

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
