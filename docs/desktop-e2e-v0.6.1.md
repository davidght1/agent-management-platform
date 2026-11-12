# Desktop 0.6.1 end-to-end verification

Tested on 2026-11-12. Final application source is
`ebd093e17727506e73502edfd562dab42c4c9026`; the UI/settings campaign used
`b169e5ec5e1b6cab3b4dddc612e272ae1c3e8d81`, and the first campaign used
`50e7372f1fb6b70c558a221e0546369bd8d910b1`. This is the local desktop
application; the hosted Site v6 and its database were not deployed or modified.
All live scenarios used disposable QA offices and local Ollama models. No owner
credentials, subscription sign-in or paid-provider inference were used.

Final `npm run check` passed lint, all workspace type checks and **594 tests**
locally; seven PostgreSQL cases were skipped locally. The
[final Foundation CI run](https://github.com/davidght1/agent-management-platform/actions/runs/43194420216)
then passed **601/601 tests**, including all seven actual disposable PostgreSQL
integration cases, and the complete build. Local desktop and workspace builds
passed. Vite retains its existing large-chunk advisory.

## Verified Windows delivery

The [final Windows acceptance run](https://github.com/davidght1/agent-management-platform/actions/runs/43201573950)
completed successfully. Its [private 0.6.1 installer](https://github.com/davidght1/agent-management-platform/actions/runs/43201573950/artifacts/13936410628)
contains `Agent-Office-Setup-0.6.1.exe`, **368,055,628 bytes**, SHA-256
`e06816645f0f7649df34996b3a172589bf314222ea5944c6ea300fb80388646b`.
An independent source-artifact download matches both the adjacent checksum and
the actual installed-app receipt. See the
[comparison record](qa/desktop-v0.6.1-installer-verification-2026-11-12.json).

Binary source is `ebd093e17727506e73502edfd562dab42c4c9026`; validation source is
`407aa44bb76f9f2f8ed0d83499b5725d2f7abdd7`. Build/packaging were intentionally
skipped in this exact-byte reuse run. The original packaging succeeded in run
`43194420289`; only QA scripts/workflow changed afterward, with no application,
package, asset or launcher source changes. The final run downloaded, verified,
installed and re-uploaded those same installer bytes. NSIS installation, shortcut
and bundled Codex **0.167.1** / Claude Code **2.1.322** version commands passed.
Version commands do not prove subscription sign-in or inference.

| Actual installed Windows suite | Passed assertions |
| --- | ---: |
| Explicit local model download | 7 |
| Full UI baseline, including actual Qwen task and interactive HTML fixture | 114 |
| Knowledge/files/shared-memory conflict | 18 |
| Organization/Agent editor conflicts | 12 |
| Real chat and controlled ordering/failure cases | 14 |
| Office/task/approval/pause/interruption/recovery workflow | 52 |
| **Suite total** | **217** |

The helper's ten ownership/runtime checks and 18 actual managed Ollama checks are
separate. Ollama **0.40.16**, official archive SHA-256, actual Valid/Ollama Inc.
Authenticode, independent executable hash and isolated local service passed.
The fresh Windows model store downloaded `qwen3:0.6b` (522,653,767 reported weight
bytes) with cancellation/restart. No native account sign-in or paid inference ran.
Windows source checks passed **593 tests with eight intentional skips**: seven
PostgreSQL tests run in Linux CI, and one POSIX-only terminal-shell test.
The [validation Foundation run](https://github.com/davidght1/agent-management-platform/actions/runs/43201572951)
passed 601/601, including the seven actual PostgreSQL cases.

The interruption receipt observed an actual `starting` run and working worker.
Only the trusted main process tree was stopped: five observed descendants exited,
zero remained, and the exact launcher exited. The partial numeric model output
survived as an explained failed run; a fresh approval and separate Run then
returned actual `RECOVERED.`. Earlier completed output remained unchanged. There
were no uncaught renderer errors, and the owned QA model service stopped afterward.
The optional service-outage gate was skipped on Windows and tested separately on
Linux; no per-run Cancel control is claimed.

Selected records: [installation](qa/desktop-v0.6.1-windows-installation-2026-11-12.json),
[all local suites](qa/desktop-v0.6.1-windows-local-2026-11-12.json),
[workflow recovery](qa/desktop-v0.6.1-windows-workflows-2026-11-12.json),
[managed runtime](qa/desktop-v0.6.1-windows-managed-2026-11-12.json) and
[delivery summary](qa/desktop-v0.6.1-windows-summary-2026-11-12.json).
Artifacts have 30-day retention; Git source and the repository launcher remain
the permanent installation route. Runtime binaries, weights, profiles, databases,
configuration and authentication files are excluded from committed QA evidence.

## Findings fixed

| Finding | Resulting behavior | Verification |
| --- | --- | --- |
| An older task editor could overwrite newer task instructions. | A stale save returns 409, keeps the draft and requires an explicit load of the current task before saving or running. Only the winning write updates activity and retires approvals. | Actual SQLite concurrency tests, TaskBoard regressions and 16 browser assertions with controlled concurrent responses. |
| Retrying a task after losing its response could create another approval/run. | Durable request receipts preserve the original scoped proposal or run. Edits invalidate reuse; an uncertain unfinished submission returns an actionable conflict instead of starting duplicate work. | Eleven task-request integration regressions, migration checks and the real desktop upgrade. |
| Shared memory could silently lose another writer's update. | Versioned atomic saves preserve both the unsaved draft and current server memory after a conflict. Loading the current version is explicit. | Six memory concurrency regressions and the actual 18-assertion knowledge scenario. |
| An older chat poll could hide the prompt and real model reply. | Responses are checked against their conversation and mutation generation; current messages survive an older GET. | Actual local-model chat scenario with deliberately delayed real GET delivery. |
| Switching tabs during a failed chat send could leave a permanent loading view. | Returning to Chat exits loading and retains the draft and retry identity. | Controlled failed-send UI regression, with no fabricated model reply. |
| The Manager could miss a disconnected worker or use outdated run state. | Briefings synchronize run state first and include scoped connection/model readiness. Unknown inventories remain unknown; failed and cancelled outcomes stay distinct. | Ten Manager recovery regressions, including native inventory fixtures. |
| Generated HTML could be adopted as a text document. | Recognized complete/fenced HTML and static SVG default to Code with a preview. Original output and run/task/worker provenance are preserved; review remains Draft. | ResultsPage regressions and actual generated HTML previews. |
| A successful model download could retain a partial final byte counter. | Known byte totals reach completion only after actual pull success and local-model verification. Failures, cancellations and unknown totals retain their actual state. | Four protocol regressions plus the real cached-pull check. |
| A stale organization editor could revert a newer goal or repository setting. | Atomic versioned saves preserve the dirty draft on 409 and offer an explicit current-settings reload. Archive/restore retains the same protection. | Actual SQLite concurrency and dialog regressions, plus the desktop editor-conflict scenario. |
| A stale Agent profile could revert newer instructions/model settings and invalidate unrelated approvals. | A durable edit revision scopes saves to the loaded definition; only a winning write changes approvals/task receipts. Runtime working/idle transitions do not invalidate an editor. | Worker concurrency, additive migration, editor and actual desktop regressions. |
| Search Enter ignored task/page-only matches; task links could open a generic board. | Keyboard/click search and meeting links open the exact task; page Enter opens its matching page. | Focused dispatch regressions and actual desktop navigation. |
| The Agent editor offered desk numbers with no exact 3D position; palette menus disagreed. | Offered numbered desks match the 48 rendered slots. Existing other labels remain visible as approximate. Shared palette choices retain old/custom values. | Workspace/palette regressions; existing scene geometry retained. |
| A native Codex pipe failure during permission/shutdown could raise an unhandled process error. | Guarded writes and a retained stdin error listener terminate the transport once, fail pending work safely and ignore late frames. Notification/reply methods remain non-throwing; normal backpressure remains valid. | Eight transport regressions and an actual controlled-protocol child integration; no paid subscription run. |

## Actual desktop scenarios

Selected JSON evidence is stored under `docs/qa/desktop-v0.6.1-*`. Assertions are
scenario checks, not claims that every possible input or model was tested.

The final Linux records include the [full desktop UI](qa/desktop-v0.6.1-linux-final-2026-11-12.json),
[task lifecycle](qa/desktop-v0.6.1-workflows-final-linux-2026-11-12.json),
[old-profile upgrade](qa/desktop-v0.6.1-upgrade-final-linux-2026-11-12.json) and
[editor conflicts](qa/desktop-v0.6.1-edit-conflicts-linux-2026-11-12.json).

| Scenario | Passed assertions | What was exercised |
| --- | ---: | --- |
| Full desktop baseline | 115 | Native session/loopback protection, automatic Manager, existing Agent model picker and scroll geometry, actual local task, interactive HTML fixture/feedback, 3D office and restart persistence. The final run includes six meeting/search checks and one extra installed-model inventory check over v0.6. |
| Office/task lifecycle | 59 initial; 52 final repeat | Two separate offices and automatic Managers, worker assignment, rejection/re-request, edits invalidating old approvals, pause guards, actual local completion, record-based reports, forced interruption, restart and a newly approved successful retry. The final repeat omits the separately tested service-outage coordination. |
| Files and shared memory | 18 | UTF-8 upload/preview, escaped source, cross-office rejection, explicit deletion, stale-save conflict/draft recovery and persistence after restart. |
| Retained files across restart | 27 | On the final compiled source, two distinct retained UTF-8 files keep their IDs, MIME, names, timestamps, byte counts and content hashes across normal restart; both previews work and cross-office access returns 404. No inference. |
| Upgrade from the earlier 0.6 workspace | 17 | Actual application through migrations 0009 and 0010 with valid foreign keys; counts/hashes of every original field in the ten listed tables unchanged, plus verified initial worker revisions. The files table was empty; credentials/native configuration were excluded. |
| Real chat with reordered responses | 11 | Actual `qwen3:0.6b` response, old GET rejection, office isolation and identical failed-send retry identity. |
| Chat tab/failure regression | 5 | Controlled HTTP failure, restored loading state/draft, no inference or invented response. |
| Organization and Agent editor conflicts | 12 | Real concurrent API writes with an intentionally delayed old GET view, stale 409s, preserved drafts/current records and explicit reload/merge. No inference or approval is created. |
| Task editor conflict | 16 | Production component in Chromium with controlled transport, explicit current-version reload and deliberate merge. This scenario uses fixtures rather than a provider. |
| Agent editor conflict component | 27 | Production component in Chromium with transport fixtures: stale definition/pause, same-revision runtime updates, stale-parent reload, missing legacy revision and cross-office reload rejection. |
| Generated product review | 19 | Continuation of two actual generated HTML artifacts: exact source/provenance, trusted native interactions, isolation, owner acceptance and actual Manager delivery briefing. |
| Manager pending-approval report | 10 | Actual local-model briefing names the exact waiting task, assigned worker and owner decision. The proposal remains pending, with no Builder inference. |

The lifecycle test stopped only its own QA Ollama service. The app reported it
unavailable, rejected work with 409 and started no fallback/paid run. After the
service returned, the explicit **Use in my offices** action reconnected the same
local provider/model. A separately forced stop of the harness-owned Electron
process preserved the earlier completed output, diagnosed the interrupted run,
cleared busy state and required a new approval for the successful retry.

The 115-assertion baseline, 52-assertion lifecycle repeat, 17-assertion upgrade and
12-assertion editor conflicts used `b169e5e`. The earlier service-outage, knowledge,
chat and generated-product records used `50e7372`. Component/transport fixtures
remain labelled separately. Most Linux JSON receipts do not embed a source commit; these mappings describe
the QA campaign and its local build, rather than independent binary attestation.
The final `ebd093e` change adds RPC hardening and leaves those local Ollama/UI paths unchanged.
The separate [retained-file smoke](qa/desktop-v0.6.1-file-retention-linux-2026-11-12.json)
used the final `ebd093e` compiled app and records its main-process SHA-256;
[its screenshot](qa/desktop-v0.6.1-file-retention-2026-11-12.png) shows the two
retained files after restart. It tests ordinary persistence, not a populated-file
schema upgrade.
Only harness-owned local processes were stopped at
the end; QA weights were retained.

The actual UI also installed `qwen3.5:4b-q4_K_M` for the first time in a QA store
that already held `qwen3:0.6b`, cancelled and restarted its selected download,
and verified the local model. The cancel occurred before a positive byte counter;
this proves cancellation/restart, not partial-byte resumption or an empty blob cache. The
catalog entry reports 3,324,173,934 weight bytes and uses Apache-2.0 and manifest
`sha256:d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04`.
That six-assertion run exposed the final-counter issue above. After the fix, a
second six-assertion real UI pull reused the existing verified weights, preserved
both installed QA models and confirmed equal completed/total bytes. It is a
cached protocol verification, not another first installation or cancellation test.

### A product built by the actual Agent

The initial tiny `qwen3:0.6b` model generated an incorrect HTML counter. That
failure was preserved; a completed inference was not treated as a working product.
An explicitly selected local `qwen3.5:4b-q4_K_M` then generated the tested HTML:

1. The Builder produced a counter whose native **Add 1** click changed 0 to 1.
2. Owner feedback requested **Add 2** and **Reset**. A separate approved follow-up
   task produced the revised HTML; its native clicks changed 0 to 2 and back to 0.
3. Both results retained the exact model response hashes and original run, task
   and worker IDs. The preview could not access its Office parent or Node.
4. **Request changes** on v1 and **Accept** with feedback on v2 persisted. An actual
   local-model Manager briefing identified the accepted v2.

Screenshots: [generated working preview](qa/desktop-v0.6.1-product-preview-2026-11-12.png),
[pending owner decision](qa/desktop-v0.6.1-pending-approval-2026-11-12.png) and
[actual Manager report](qa/desktop-v0.6.1-manager-report-2026-11-12.png).
The [original v1 response](qa/desktop-v0.6.1-generated-counter-v1-2026-11-12.txt)
and [original v2 response](qa/desktop-v0.6.1-generated-counter-v2-2026-11-12.txt)
are retained as inert text, matching the saved SHA-256 evidence. The
[tiny-model failure](qa/desktop-v0.6.1-model-quality-failure-2026-11-12.json)
and its [original response](qa/desktop-v0.6.1-model-quality-failure-2026-11-12.txt)
are retained separately.

The headless Linux X server has no window manager. An initial input attempt
failed because its Electron window lacked native X11 input focus. Its failed
evidence was retained. A test-only focus helper focused only the owned window;
the continuation checked the unchanged original output hashes, then used one
trusted native click per action. It did not patch the generated HTML or substitute
DOM clicks. The combined generation/continuation is recorded explicitly rather
than presenting the original failed harness run as a clean pass.

The earlier `changes_requested` v1 remains a separate result. The Manager's real
reply mentioned it as requiring review despite feedback saying v2 replaces it.
There is no formal result-supersession relation, and a model's narrative can
misinterpret that history. The accepted v2 and all feedback remain accurate in
the actual result records. A corrective task is currently owner-initiated; feedback
does not start an autonomous correction loop.

## Windows failures retained during verification

The [first Windows attempt](https://github.com/davidght1/agent-management-platform/actions/runs/43188914200)
installed source `50e7372`, passed 18 managed-runtime checks, seven actual cold
download checks and 108 installed-app UI checks with a real local Qwen response.
Its interruption test passed 41 checks before a single relaunch failed to attach.
Playwright returns a `cmd.exe` launcher PID on Windows; the early harness had
terminated that wrapper while Agent Office remained alive. A subsequent strict
identity guard correctly rejected that wrapper as an Electron main process. The
harness now obtains the actual main PID/executable through the trusted Electron
main context, proves its ancestry to the exact launcher, validates both creation
times and stops only the owned application tree before awaiting launcher exit.
It does not retry away a failed launch,
kill by process name or delete a profile. Original failure receipts are retained
under `docs/qa/desktop-v0.6.1-windows-*-first-attempt-*`.

The `ebd093e` packaging run passed 18 managed-runtime, seven real model-download
and 114 installed-app UI checks before the old identity guard rejected the
wrapper; its workflow scenario had zero assertions. Only QA scripts/workflow
changed afterward (`b40c634`); a repository diff confirms application, package,
asset and launcher source is identical. The final validation reuses the original
installer bytes and reruns managed-runtime and full local-model acceptance,
recording application source separately from the QA validation commit.

The first reused-binary run at `b40c634` passed the 114 baseline UI checks and
40 workflow checks, then the interruption trigger failed: the small real model
had already completed its task while the harness waited for the task dialog to
close. No crash recovery was claimed. Its
[failed workflow receipt](qa/desktop-v0.6.1-windows-workflow-fast-completion-2026-11-12.json)
is retained. The revised QA-only watcher at `0ffb8ac` starts reading actual scoped
run/worker state before the UI Run action and stops the verified app immediately
after observing active work. It records the actual active or terminal outcome;
there is no model-response mock or inference retry. Independent data/chat suites
run before the mandatory interruption case, so a trigger problem cannot prevent
their evidence from being collected.

At `0ffb8ac`, the reused binary passed the baseline and 18 Windows knowledge
checks; the new edit-conflict harness stalled before its first assertion while
opening Settings from the software-rendered 3D office. Unlike the other harnesses,
it had not requested reduced motion. QA commit `407aa44` adds that same preference
and the established 1280×760 test window. This is a harness-only change, with its
original [zero-assertion failure retained](qa/desktop-v0.6.1-windows-edit-render-failure-2026-11-12.json).
It does not establish graphics performance on the owner's physical computer.

A [separate earlier Windows attempt](https://github.com/davidght1/agent-management-platform/actions/runs/43192792469)
at `b169e5e` stopped during source checks, before packaging: a native protocol test
reported an unhandled stdin `EPIPE` while a permission reply raced shutdown. The
production transport had no stdin error handler. This was treated as a product
fault rather than merely removing the flaky test. Linux CI at the same commit
passed 592/592 cases; its success did not override the Windows failure.
The retained [source-check failure receipt](qa/desktop-v0.6.1-windows-pipe-failure-2026-11-12.json)
identifies that run and error. The new integration regression injects an EPIPE
event on a real controlled-protocol child's stdin while a permission is pending:
the job fails, its pending permission is removed, and late approval/completion frames cannot
recreate a request or turn that failure into success. Nine regression cases were
added; the original catalog test was retained.

## Scope and remaining limits

- Ollama tests generated text/HTML and exercised the saved preview. They did not
  verify script execution on external machines, repository-tool execution or
  deployment to a live website.
- Real inference covers the two named local Qwen tags, not every model in the
  download catalog. Model output quality requires checking the delivered product.
- Real Codex account sign-in, subscription entitlement and paid inference were
  not exercised. Protocol fixtures are labelled separately. The user's physical
  Windows computer, GPU and external-project dependencies still need their own
  acceptance run. Claude Office subscription integration remains gated.
- The current product has no per-run Cancel control. Download cancellation and
  process-interruption recovery were tested; a nonexistent control is not claimed
  as covered.
- Meetings save approval-required preparation tasks for written Manager briefs;
  they do not start live multi-agent conversations. Departments group workers.
  Layout controls cover palette/desk placement; search covers loaded office data,
  rather than a full-history index. Report links labelled **Open agent chat** open
  that worker's conversation, not a selected-run viewer.
- Palette preservation is covered; every palette's rendered color was not
  accepted visually. The legacy `sand` value currently falls through to the
  default lavender accent. Existing custom labels are preserved as saved values.
- Manager reporting and owner-started tasks do not provide a durable autonomous
  scheduler that delegates and retries work across different providers. That
  orchestration is a separate capability; neither these tests nor a completed
  model response establish it.
- Desktop data remains local. Same-account login on another computer does not
  synchronize offices or this Codex conversation.
- These checks establish the behavior of the exercised paths and fixes. They do
  not establish an absence of all bugs or unrestricted autonomous operation.

## Reproduction

Use a dedicated QA profile and model store. Live tests intentionally require an
explicit installed model or download tag; an unset option records a skip rather
than a fake success. The scripts never need an owner's native authentication
files.

```sh
npm ci
npm run check
npm run build
npm run desktop:build
AMP_DESKTOP_TEST_MODEL=qwen3:0.6b node scripts/test-desktop-ui.mjs
AMP_DESKTOP_TEST_MODEL=qwen3:0.6b node scripts/test-desktop-workflows.mjs
node scripts/test-desktop-knowledge.mjs
node scripts/test-desktop-edit-conflicts.mjs
AMP_DESKTOP_TEST_MODEL=qwen3:0.6b node scripts/test-desktop-chat.mjs
AMP_DESKTOP_TEST_MODEL=qwen3.5:4b-q4_K_M node scripts/test-desktop-delivery.mjs
```

The Linux managed test display additionally uses `DISPLAY=:98`, explicit test-only
software-GL options and `AMP_DESKTOP_TEST_X11_FOCUS=1`. Ordinary desktop launches
retain production graphics, renderer sandbox and web security. The outage
handshake and old-profile upgrade require their own explicit QA-only setup.
