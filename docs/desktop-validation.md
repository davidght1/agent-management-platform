# Desktop alpha verification

Initial verification was on 2026-11-11; desktop v0.6 was verified on 2026-11-12. Initial GUI verification used `17f4176874772ea244b73de5c2b721646e0f12f9`; subsequent native UTF-8/configuration hardening has separate protocol tests and config-only native probes. The latest delivery commit is recorded in its Windows workflow and private artifact.
The hosted v6 deployment is a separate build and was not replaced by this desktop delivery.

## Desktop 0.8.0 local build/check/repair and portable backups

[0.8.0 verification](desktop-e2e-v0.8.0.md) records 1,006 source tests, 256 installed-app
assertions, actual Windows 22 browser/26 workflow checks and a genuine 1.7B counter
failure→repair→checkedpreview. The [private download](https://github.com/davidght1/agent-management-platform/releases/tag/v0.8.0)
retains exact accepted 6a2ba9c installer bytes. Negative model/setup/harness runs and
remaining scoped-feature/owner-login limits remain documented separately.

## Desktop v0.7.0 verified platform; separate reference and native outcomes

[Latest Windows acceptance](https://github.com/davidght1/agent-management-platform/actions/runs/43260446900)
passed using the exact original f933 installer from run `43247399234`, with QA
validator `b6f0edd21e0562f0da2e18570caaef33c2828250`. The
[private installer artifact](https://github.com/davidght1/agent-management-platform/actions/runs/43260446900/artifacts/13964670335)
contains `Agent-Office-Setup-0.7.0.exe`, **368,098,240 bytes**, SHA-256
`29347c1698429eeeeb5dd8722675295dd4bc83ef4319d411fc42f205642b5ddb`.
Production source is `f9338ad7eda844159e41674c125f88f9d11e7eec`: behavior through
`a08adca9e9397a9214597abd14817794b3b2989c` plus two capability-copy changes.
Acceptance reused the original bytes rather than packaging a new installer.
[Independent comparison](qa/desktop-v0.7.0-f933-verification-2026-11-12.json)
matches the original adjacent checksum and actual installation receipt.
Installation finished in 47.5 seconds with exit zero and the expected shortcut;
artifact retention is 30 days. Native version commands do not prove paid login.

Installed Windows suites passed **254 assertions**: six local suites contributed
223 (download 7, baseline 114, Knowledge 18, edits 12, chat 14, workflows 58), and
the independent authored-HTML preview fixture contributed 31. Managed runtime 18
and ownership/orchestration helper ten remain separate counts.
[Local suites](qa/desktop-v0.7.0-f933-windows-local-2026-11-12.json),
[preview](qa/desktop-v0.7.0-f933-windows-preview-2026-11-12.json) and
[workflow reconciliation](qa/desktop-v0.7.0-f933-windows-workflows-2026-11-12.json)
retain the outcomes. [Latest Foundation CI](https://github.com/davidght1/agent-management-platform/actions/runs/43260362496)
passed **728/728 tests**, including seven actual PostgreSQL cases, and the build.
Windows source checking passed 720 with eight skips. Latest f933 local checking
passed 19 focused UI tests, type checking, lint and desktop build; the earlier
full a08 local run passed 721 with seven skips plus workspace/desktop builds.

The verified owned stop took **3,509 ms**, with five captured descendants and none
remaining. One post-crash startup used **394 ms** of read-only preflight and
**19,893 ms** to readiness. Original DB/WAL/SHM hashes were unchanged; copied-
database integrity/FK checks, all 13 packaged SQL migrations, native v1 extension
and native-job schema passed. No native startup error dialog, automatic retry,
reseed or excess over the original 30-second startup budget was observed.
This run reconciled an exact durable job that had already completed with 21
bytes while the database still reported running; restored bytes/SHA and no-error
completion matched. It does not establish an in-flight interruption in this run
or correctness of that counting task. The [earlier 199-source receipt](qa/desktop-v0.7.0-windows-workflows-final-2026-11-12.json)
retains the genuinely interrupted-running-job recovery branch.

Original f933 failure `43247399234` used an invalid unconditional interruption
oracle for that completion race. First reuse `43253277317` failed before stop
capture when PowerShell exceeded 20 seconds; its phase/cause remains unknown.
The latest QA helper adds bounded sanitized phase diagnostics and stop-only
60-second outer/15-second CIM limits, retaining exact ownership/kill scope and
the 10-second descendant deadline without retries. Its current 3,509 ms pass does
not establish the earlier timeout cause. These and older installer, route,
database-test and startup failures remain in the [detailed report](desktop-e2e-v0.7.0.md).

**Three actual foreground assisted reference products were accepted separately**:
a Hebrew task board, Inventory manager and CSV dashboard. Real Office UI/API/
SQLite review, Saved acknowledgements, new-browser-context restoration and a
graceful QA-host restart passed against unchanged original HTML; final mobile
screenshots were visually reviewed. The protected QA-only host recorded
`chatgpt_assisted_test`, exact model ID null and zero normal provider runs. Three
older claims actually expired after a host outage; fresh claims received actual
foreground replies. Five invalid harness assertions remain preserved/excluded,
with corrected checks and earlier feedback retained. The [UI receipt](qa/desktop-v0.7.0-foreground-reference-ui-2026-11-12.json),
[host provenance](qa/desktop-v0.7.0-foreground-reference-host-2026-11-12.json) and
[report](qa/desktop-v0.7.0-foreground-reference-report-2026-11-12.md) retain the
details; this cohort does not prove production native-provider/Ollama execution.

The separate [Manager report/approval-boundary proof](qa/desktop-v0.7.0-foreground-reference-manager-2026-11-12.json)
passed 64 actual UI checks. An actual foreground Manager reply was accepted as a
report and identified the exact pending Builder task/Approvals link. An unapproved
claim returned 409; the proposal stayed PENDING with no Builder run and zero
normal provider runs. The three code products/source/data stayed unchanged: this
report is not a fourth code product or native Manager inference. A nonblocking
test-mode caption mismatch remains: Runtime says `Conversation · provider API`,
while Provider correctly says `ChatGPT-assisted test (no provider API)`.

**Native Ollama campaign finished with no accepted product.** Its 22 actual
runs comprise 21 completed responses and one 20-minute cancellation. Task-board
v8 still fails label/ARIA requirements; Inventory v7 has blank-field data mutations
and runtime/text-safety defects; CSV v7 erases input before processing. Its v6
partial output remains unadopted. Native Manager and supplemental acceptance
were not run because the gates never opened. The three assisted reference passes
are separate; arbitrary autonomous quality is not certified. See the detailed
report for exact sources and bounded outcomes.

## Desktop v0.6.1 end-to-end regression campaign

Application source: `ebd093e17727506e73502edfd562dab42c4c9026`.
The [detailed end-to-end report](desktop-e2e-v0.6.1.md) records fixes for concurrent
settings/Agent/task/memory edits, duplicate submission, Manager readiness, chat
ordering, navigation, visual output, download counters and native pipe failure.
[Final Foundation CI](https://github.com/davidght1/agent-management-platform/actions/runs/43194420216)
passed **601/601 tests**, including seven actual PostgreSQL cases, all workspace
type checks, lint and the complete build. Local checking passed 594 tests with the
seven PostgreSQL cases skipped; local desktop and workspace builds passed.

Actual Linux Electron scenarios passed: **115** final baseline assertions, **52**
final office/task/interruption assertions (plus **59** in the initial campaign
including actual service outage), **18** knowledge assertions, **17** old-profile
upgrade assertions, **12** organization/Agent editor conflict assertions, **11**
real-chat ordering assertions, **5** failed-chat/tab assertions, **19** generated-
product review assertions and **10** actual Manager pending-approval assertions.
Separate Chromium component fixtures passed **16** task-editor assertions and
**27** Agent-editor assertions. First installation of a selected model tag,
cancellation/restart and a repaired cached-download counter have separate real
UI receipts; this does not prove partial-byte resumption or network-byte totals.

These scenarios used disposable local profiles and actual free local Qwen models.
The report identifies the campaign source for each scenario, distinguishes
provider/transport fixtures and retains original model-quality, headless-input
and Windows failures. It records remaining product limits rather than asserting
zero bugs, paid subscription acceptance, automatic cross-vendor correction loops
or automatic synchronization between computers. The v0.6 section below remains
historical evidence for its own binary.

The [final Windows acceptance](https://github.com/davidght1/agent-management-platform/actions/runs/43201573950)
passed against the exact `ebd093e` installer, using QA source `407aa44` (no
application-source changes). Its [private 0.6.1 installer artifact](https://github.com/davidght1/agent-management-platform/actions/runs/43201573950/artifacts/13936410628)
contains a 368,055,628-byte EXE, SHA-256
`e06816645f0f7649df34996b3a172589bf314222ea5944c6ea300fb80388646b`.
Independent downloaded bytes match its checksum and actual installation receipt.
Build/package were intentionally skipped for exact reuse; original packaging
was in run `43194420289`. The final workflow installed and re-uploaded those bytes.

Actual Windows suites passed **217 assertions**: download 7, baseline 114,
Knowledge 18, organization/Agent conflicts 12, chat 14 and workflows 52. The
managed runtime passed 18 separately and the ownership/helper passed 10.
Crash recovery stopped only the verified native main tree, removed five observed
descendants, confirmed launcher exit and retained partial output as failed. A
new approval and separate retry returned actual `RECOVERED.`. No uncaught renderer
errors occurred and the QA service was stopped. Optional Windows service-outage
testing was skipped; actual Linux outage evidence remains separate.

The [selected Windows receipt](qa/desktop-v0.6.1-windows-local-2026-11-12.json),
[installation](qa/desktop-v0.6.1-windows-installation-2026-11-12.json),
[managed runtime](qa/desktop-v0.6.1-windows-managed-2026-11-12.json) and
[workflow recovery](qa/desktop-v0.6.1-windows-workflows-2026-11-12.json) retain
application/validation provenance. An additional final-source Linux smoke passed
27 retained-file/restart checks with matching UTF-8 bytes/hashes. Native provider
sign-in and paid inference remain untested. See the detailed report for existing
feature gaps and the source mapping of each scenario.

## Desktop v0.6 per-Agent models

Application source: `73dc5ff1835959f5eee4ef722f4c3678e5c75f2d`.
Verified locally on 2026-11-12: `npm run check` passed lint, all workspace type
checks and **504 tests**, with seven disposable PostgreSQL checks skipped locally.
The [Linux CI workflow](https://github.com/davidght1/agent-management-platform/actions/runs/43177222491)
then passed **511/511 tests**, including all seven actual PostgreSQL integration
checks in its disposable database, and the complete build.
The complete workspace build and desktop build passed. Vite retains its existing
large-chunk advisory; the build succeeds.

The actual Linux Electron GUI passed **108 assertions** with no uncaught renderer
exceptions or screenshot warnings. It assigned the actual installed `qwen3:0.6b`
through the existing Agent editor, searched the installed inventory, explicitly
refreshed it, matched the displayed freshness timestamp to runtime metadata and
preserved the model across refresh and a full app restart. The approved local task
returned `READY`; status and worker-idle transitions passed. The separately saved
HTML QA result, its JavaScript, feedback and restart persistence also passed.
No new model weights or managed runtime were downloaded during this GUI suite.

An actual screenshot exposed a fieldset scrolling issue in the longer model tab.
The editor now uses a separate body scrollport while retaining the disabled
fieldset. Geometry and pointer hit tests verify that the header, tabs and footer
remain in view and that the refresh and model controls are reachable without
footer overlap. [Linux GUI evidence](qa/desktop-v0.6-linux-2026-11-12.json) records
the measured bounds and actual local response.

Protocol fixtures separately cover more than one Codex page, repeated/invalid
cursors, a 15-second aggregate catalog deadline, same-auth-session stale catalogs,
native account/workspace switches, 1,000-ID/60-KiB bounds and compatible installed
namespace models. Quota tests exercise both precheck and atomic insert: the 61st
trusted desktop Codex/Ollama run is accepted, while the 61st API run is blocked;
native runs do not consume the API counter. These fixtures are not evidence of
real subscription login, plan entitlement or paid inference. No user subscription
was consumed by this validation. Claude subscription integration remains gated.

The [Windows workflow](https://github.com/davidght1/agent-management-platform/actions/runs/43177222626)
completed successfully. Its [private 0.6.0 installer artifact](https://github.com/davidght1/agent-management-platform/actions/runs/43177222626/artifacts/13924962337)
contains `Agent-Office-Setup-0.6.0.exe` (368,036,333 bytes), SHA-256
`e06878c2212e90e203c329449ddb80dd8fe6a817a66a8d16bac2e1e1c6a6e95e`.
The independently downloaded bytes match the adjacent checksum and the actual
installed-app evidence. Actions artifacts have 30-day retention; Git source and
the repository launcher remain the permanent installation route.

- Actual Windows installation, shortcut and both bundled native tool version
  commands passed. The installed app passed **68 GUI assertions**, including the
  existing Agent editor's source groups, scrolling geometry, working HTML preview,
  feedback and restart persistence. No uncaught renderer exceptions or screenshot
  warnings were recorded. Windows CI did not log into a provider or download local
  model weights; the live `READY` inference above was performed on Linux.
- Actual Windows managed Ollama acceptance passed **18 assertions** against the
  official **0.40.16** portable archive. Official SHA-256, actual Valid/Ollama Inc.
  Authenticode, owned private-port API/CLI, model-store preservation, offline restart
  and an independent process all passed. No model weights or paid inference were
  used. The separate native signature-host probe passed as well.

Selected records: [Windows installation/GUI](qa/desktop-v0.6-windows-2026-11-12.json),
[managed Ollama](qa/desktop-v0.6-managed-ollama-windows-2026-11-12.json),
[signature host](qa/desktop-v0.6-signature-host-2026-11-12.json).
The verified v0.5 records below remain historical evidence.

## Desktop v0.5 maintenance — verified Windows delivery

Verified application and validation source: `af7f8391dbbfaa6f3cff4770d19f86ec4d156182`.
The [Windows workflow](https://github.com/davidght1/agent-management-platform/actions/runs/43067008203)
completed successfully. Its [private installer artifact](https://github.com/davidght1/agent-management-platform/actions/runs/43067008203/artifacts/13876832737)
contains Agent Office **0.5.0**, with 30-day Actions retention. Source and the
repository launcher remain the permanent installation route. Installer SHA-256:
`8a01539ad729bc5c2b5349f7f3af62453bc09ee1d15a0f5587ada3b10e73cbb3`.

- [Linux CI](https://github.com/davidght1/agent-management-platform/actions/runs/43067008089)
  passed **460/460 tests**, all workspace type checks, lint and the complete build,
  including seven actual disposable PostgreSQL integration checks.
- Native Linux Electron GUI passed **66 assertions**, including an actual local
  Qwen response, maintenance preferences and persistence. No renderer errors,
  screenshot warnings or automatic runtime/model downloads occurred.
- Actual Windows portable-runtime acceptance passed **18 assertions**. It downloaded
  the official **Ollama 0.40.16** amd64 ZIP (1,618,244,995 bytes), verified its official
  SHA-256 and actual **Valid / Ollama Inc.** Authenticode result, then independently
  matched the installed executable hash to its signature-verified activation receipt.
  Its own private port, actual API/CLI version, cloud-disabled environment, separate
  model store, restart without public metadata/download requests, and preservation
  of an independent native Ollama process all passed. No model weights were downloaded and no inference
  was performed by this Windows runtime check. A QA marker tested model-store
  preservation; it is not a claim of running every catalog model. OS-wide network
  isolation was not tested.
- Actual NSIS installation, desktop shortcut and both bundled native-tool version
  commands passed. The installed app passed **60 GUI assertions**, including the
  maintenance panel/policies, the bundled catalog, working HTML preview, feedback
  and persistence after restart. It captured the 3D office with no renderer errors
  or screenshot warnings. SwiftShader and occlusion flags were test-launcher-only;
  production graphics, renderer sandbox and web security remain unchanged.
- Actual read-only maintenance comparison passed **11 assertions** against local
  Ollama 0.40.16 and the official Qwen registry manifest. Installed weights were
  unchanged and no pull occurred. Changed-manifest updates, licence changes,
  hourly scheduling, persisted retry backoff, busy/cancelled transitions and
  rollback have separate protocol-fixture coverage. A real cross-version native
  upgrade and paid Codex/Claude subscription inference were not performed here.

A real Windows test exposed inherited PowerShell 7 modules being loaded by the
Windows PowerShell 5 child. Native helpers now select the system interpreter's
module environment; signature requirements and OS trust settings remain unchanged.
The fast signature-host probe passed, including rejection of Microsoft's valid
certificate as an Ollama publisher. The native runtime check records the actual
production certificate verification once and binds it to an independently checked
file hash; it avoids a redundant online certificate query.

Selected evidence, without runtime binaries, model weights or local profiles:

- [Windows installation and GUI](qa/desktop-v0.5-windows-2026-11-11.json)
- [Actual managed Ollama runtime](qa/desktop-v0.5-managed-ollama-windows-2026-11-11.json)
- [Native signature-host check](qa/desktop-v0.5-signature-host-2026-11-11.json)
- [Linux GUI](qa/desktop-v0.5-linux-2026-11-11.json)
- [Live maintenance comparison](qa/desktop-v0.5-maintenance-live-2026-11-11.json)

Automatic maintenance starts no first engine/model installation. Explicit setup
prepares the managed engine; selected installed tags then update while idle.
Checks run on startup and hourly while the app is open. Failures and cancelled
managed updates have persistent retry pauses. Unknown/offline state never proves
latest status. Application self-updates remain a separate manual private GitHub
installer/source channel. Claude subscription approval and hosted/local data
boundaries are unchanged.

## Desktop v0.4 local model catalog

The v0.4 catalog contains 30 tags reviewed on 2026-11-11 against official Ollama
registry manifests, small configs and licence blobs. The review records exact
byte sums, digest references, local-weight metadata and tag-specific licences;
it did not download all 30 weight sets or test inference/quality on all 30 models.
The live local inference evidence below concerns `qwen3:0.6b` only.

The source now includes offline catalog browsing, explicit individual/pack pulls,
an eight-item sequential queue, cancellation and advisory local hardware readings.
Local `npm run check` passed lint, all workspace type checks and 327 tests.
Seven PostgreSQL tests were skipped because their disposable database was not
configured. The v0.4 source build also passed; CI verifies its database separately.
The [Linux CI run](https://github.com/davidght1/agent-management-platform/actions/runs/43052850735)
passed **334/334 tests**, including all seven PostgreSQL integration checks, and
the complete workspace build at `3197c5f655ba2aaea0e228825fae3f89ec63e068`.

A real CPU-only `qwen3:0.6b` call through the new runtime metadata path completed
with `Ready.`. The prompt requested uppercase `READY`, so that response has a
format mismatch; it is evidence of a completed adapter response, not exact
instruction compliance or a quality benchmark.

The real queue adapter also completed an explicit pull of the same already-cached
tag, with 522,653,767 aggregate bytes accounted for and all six existing blobs
unchanged. This verifies the real pull protocol, not a fresh multi-gigabyte transfer.
See the [v0.4 local runtime record](qa/local-runtime-v0.4-2026-11-11.json).

Native Linux Electron acceptance passed 52 assertions with a fresh QA profile,
zero renderer errors and an actual `READY` worker response. It exercised all
catalog filters, installed/chat-ready distinctions, pack contents and sizes,
source/licence details, real hardware guidance and the absence of automatic pulls.
The baseline office/Manager, approval/task, interactive HTML preview, feedback and
restart-persistence checks also passed. Installed Ollama weights stayed unchanged.
The renderer sandbox stayed enabled; SwiftShader was used only by the QA launcher.
These checks do not establish that an older v0.3 installer contains these features.
The [Windows v0.4 workflow](https://github.com/davidght1/agent-management-platform/actions/runs/43052850263)
completed successfully with actual NSIS installation, shortcut and both native
tool version checks. Its installed application passed **46 GUI assertions**,
including the full 30-model catalog without Ollama installed, a functioning HTML
preview and restart persistence. No renderer errors or screenshot warnings occurred;
the 3D office was captured. No subscription login or inference ran on Windows CI.
The [selected Windows record](qa/desktop-v0.4-windows-2026-11-11.json) retains those
limits and the exact installation/GUI results. Binary source and validation source
are both `3197c5f655ba2aaea0e228825fae3f89ec63e068`, installer version `0.4.0`.
The installer SHA-256 is
`143fb25210b15ef1591aaf502172c94a62ffc6f818148bb97a88979c27117c65`.
The [private installer artifact](https://github.com/davidght1/agent-management-platform/actions/runs/43052850263/artifacts/13870453106)
has 30-day Actions retention; source and the repository launcher remain the permanent
installation route. The workflow did not request a Release publication.
The [Linux GUI record](qa/desktop-v0.4-linux-2026-11-11.json) contains the selected
assertions and model/catalog facts, without the disposable local data profile.

See the [local model guide](local-models.md) and
[metadata review record](qa/local-model-catalog-2026-11-11.json) for licence/version
details and the scope of verification. App-data-volume free disk is not a reading
of a custom Ollama model store; RAM recommendations assume one loaded model.
The Claude subscription provider-approval gate and hosted/local separation remain
unchanged.

## Historical v0.3 evidence and limits

- `npm run check`: lint, all workspace type checks, **263 tests passed** locally after the native-runtime and provider-approval fixes.
  The [Linux CI run](https://github.com/davidght1/agent-management-platform/actions/runs/43005590835)
  exercised the disposable PostgreSQL service: **263/263 tests passed** before
  the additional provider-approval regressions. Current source contains 270 cases.
- `npm run build` and `npm run desktop:build`: passed.
- Linux unpacked Electron package: built successfully, including SQLite and the actual
  platform Codex/Claude executables. Full native GUI flow also passed against that
  packaged application, not just the development source tree.
- Native Electron GUI: **22 checks passed** with a fresh, isolated QA workspace.
  Created an office through the UI; confirmed its automatic Manager; added a worker
  through the editor; checked cross-office rejection; discovered and bound Ollama;
  created a task, reviewed its concrete test-owner approval, then explicitly ran it;
  received a real local response and observed Done/idle states; opened an HTML test
  product, added and completed a task inside its preview, saved feedback/acceptance;
  restarted the native app and verified persisted workers/results/feedback. Renderer
  Node access and anonymous loopback access were rejected. The final GUI run also
  verified the production Claude approval gate and absence of an Office subscription
  login while retaining the standalone official tool action. No uncaught renderer errors.
- Actual free local inference: **Ollama 0.40.16**, CPU-only **qwen3:0.6b**, cloud disabled.
  The runtime adapter and the approved desktop task both returned actual `READY`
  responses. This is not evidence of a paid Codex/Claude subscription connection.
- Actual Manager briefing: with Ollama configured for **8,192 context tokens**, the
  Manager named `QA REVIEW WAITING`, its `Pending QA Worker`, the waiting state and
  the required owner review. The approval stayed pending. An earlier 512-token
  test-server configuration truncated the office context and produced an irrelevant
  reply; a successful model response alone is not proof of a correct briefing.
- Official tools were discovered and their native version commands ran: Codex
  **0.167.1**, Claude Code **2.1.322**. Codex subscription inference requires the
  owner's native sign-in and remains unverified on the owner's computer. Claude
  Office subscription login/inference is disabled: this third-party SDK product
  has no prior Anthropic approval. Opening the unmodified standalone CLI is a
  separate path, does not create Office runs and does not establish that approval.
- The native runtime tests, including Codex JSONL and Claude SDK permission/outcome tests use explicitly labeled protocol
  fixtures. These test pending/deny/allow-once, account/session scope, stale approval
  rejection and authoritative failed outcomes; they are not live paid-provider runs.

The managed Linux test display has no working hardware WebGL context. Its ordinary
launch displayed the accessible team fallback. The recorded 3D GUI test used
SwiftShader flags **only in the test launcher**; production launchers do not enable
those flags, disable the renderer sandbox or disable web security.

The hosted Windows runner uses a virtual graphics environment. The final
[installed-app acceptance](https://github.com/davidght1/agent-management-platform/actions/runs/43010392157)
passed **17 GUI checks**, actual NSIS installation, the desktop shortcut and both
native version commands. It also captured the 3D office successfully and verified
saved data after a full native restart. The installer SHA-256 is
`d23f7cc782816fdc6ce4efce330914b8c43bc57d51c6689341909058e8fc8104`.

The tested binary is the unchanged build from `313062420d2ed8cb8243e89790a9545f3bd38bdf`;
its acceptance harness is `92965fb09d29b315c90728382571cf14999ac8ea`. The reuse workflow
checks original artifact provenance and the adjacent checksum before installation,
recording binary source and test source separately. Windows QA uses SwiftShader,
reduced motion and test-only occlusion flags; production graphics and sandbox
settings remain unchanged. Early virtual-GPU/capture failures are not counted as
passes. Capture warnings are recorded separately and do not replace persistence
checks; the final evidence has no warnings and a captured office image.

That workflow's installation/GUI step passed, but its later automated Release
publication returned GitHub 403. The tested installer and selected evidence are
retained as private Actions artifacts. Overall publication status must be assessed
separately from the successful native acceptance step. Release publication is now an
explicit optional workflow input; acceptance and private artifact delivery do not
require that unavailable API permission. The repository source launcher is the
permanent installation path; Actions binary downloads have 30-day retention.

The HTML preview test caught a real issue: a sandbox without `allow-forms` suppressed
JavaScript submit handlers. The iframe and response now permit local form events;
`form-action 'none'`, `connect-src 'none'` and the opaque origin remain enforced.
The test HTML is an explicit software fixture, not a claim of new model-built output.

## Reproduce the GUI check

Build first. Install/start Ollama and pull the chosen local model if live local
inference is desired; omit `AMP_DESKTOP_TEST_MODEL` for office/results UI tests only.
No provider password or API key belongs in these commands.

```bash
npm ci
npm run desktop:build
AMP_DESKTOP_TEST_MODEL=qwen3:0.6b npm run desktop:test:ui
```

On Windows PowerShell:

```powershell
$env:AMP_DESKTOP_TEST_MODEL = 'qwen3:0.6b'
npm run desktop:test:ui
```

A Linux headless runner needs a working display. On a display without hardware GL,
set `AMP_DESKTOP_TEST_SOFTWARE_GL=1` for this QA process. To test an unpacked package,
set `AMP_DESKTOP_TEST_EXECUTABLE` to its executable instead. The runner always creates
a fresh local data profile and never approves work in an existing user workspace.

The runner prints its evidence path. Share selected screenshots and `evidence.json`
only; the adjoining local profile contains private application configuration and
must not be committed or included in a downloadable source backup.

The Windows installer workflow checks PowerShell syntax, runs source tests, builds
the NSIS x64 installer and emits a SHA-256 checksum. It then installs that artifact,
checks the actual desktop shortcut and bundled native versions, and exercises the
installed application with a new QA profile. The installer artifact is saved before
acceptance, so its presence proves packaging rather than a successful GUI check;
review the workflow conclusion and selected acceptance evidence separately. Codex browser
account sign-in and a real subscription task on the owner's computer remain unverified.
Claude SDK subscription integration remains blocked pending Anthropic product approval;
its fixture protocol tests are not an available production login/inference route.
