# Desktop alpha verification

Verified on 2026-11-11. Initial GUI verification used `17f4176874772ea244b73de5c2b721646e0f12f9`; subsequent native UTF-8/configuration hardening has separate protocol tests and config-only native probes. The latest delivery commit is recorded in its Windows workflow and private artifact.
The hosted v6 deployment is a separate build and was not replaced by this desktop delivery.

## Desktop v0.5 maintenance — Windows verification pending

The owner authorized automatic maintenance of the app-managed Ollama runtime and
selected installed model tags. The current v0.5 source direction is documented in
[ADR 0005](adr/0005-local-desktop-native-runtimes.md) and the
[local model guide](local-models.md). No new Windows binary, installer checksum,
GUI pass count or live runtime-update success is established by this section.
The v0.4 artifact and evidence below remain historical, independently verified
records; that binary does not contain the v0.5 maintenance changes.

Local source verification passed lint, all workspace type checks and 440 tests;
seven PostgreSQL integration cases await their disposable CI database. Full build
and desktop build passed. The [Linux GUI record](qa/desktop-v0.5-linux-2026-11-11.json)
records the actual native application, saved maintenance preferences and a real
local Qwen response. The [live maintenance comparison](qa/desktop-v0.5-maintenance-live-2026-11-11.json)
passed 11 assertions against actual Ollama0.40.16 and the official model registry,
with unchanged installed weights and no pulls. Changed-manifest auto-updates,
retry backoff, signature/receipt rollback and cancellation have separate protocol
fixtures; these Linux checks do not establish a real Windows bootstrap.

Record verification of the following before claiming the new delivery complete:

- Windows x64/arm64 managed portable setup uses official release archives and
  verified SHA-256; initial setup is explicit and weights are not embedded in the EXE.
- The managed engine uses its private loopback port, owned child process, disabled
  cloud access and separate persistent model store. Updates preserve the previous
  verified version on failure. External Ollama on port 11434 is neither upgraded
  automatically nor stopped by process name.
- Checks run at startup and hourly, with idle application work considered every minute
  and failed-check retry backoff from 15 minutes up to six hours.
  Default policies are enabled with no tracked tags. Model tracking enrolls only an
  exact reviewed tag after an app download or explicit selection of an installed tag;
  no automatic family/size selection or missing-model installation occurs.
- Exact-tag manifest hashing and config/local-model verification reject mismatches
  and remote models. Network failures stay unknown; active jobs, downloads and
  loaded models defer application. Updated models use the cancellable sequential queue.
- Settings, installed weights and local office data survive cancellation and restart.
  The Claude provider-approval gate, hosted/local separation, renderer isolation and
  native permission boundaries remain enforced.

Unit fixtures for release/registry protocols, when recorded, establish the tested
protocol behavior rather than a real multi-gigabyte download, Windows process
transition or live model inference. Keep source checks, actual runtime download,
native GUI acceptance and private artifact provenance distinct. The application
update channel remains manual source/artifact installation through private GitHub.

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
