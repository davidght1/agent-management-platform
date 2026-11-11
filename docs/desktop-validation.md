# Desktop alpha verification

Verified on 2026-11-11. Initial GUI verification used `17f4176874772ea244b73de5c2b721646e0f12f9`; subsequent native UTF-8/configuration hardening has separate protocol tests and config-only native probes. The latest delivery commit is recorded in its Windows workflow and release.
The hosted v6 deployment is a separate build and was not replaced by this desktop delivery.

## Evidence and limits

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

The hosted Windows runner also uses a virtual graphics environment. Its first
[installed-app acceptance run](https://github.com/davidght1/agent-management-platform/actions/runs/43002959260)
verified the real installer, desktop shortcut, bundled native tool versions and
interactive HTML review, then timed out while waiting for the office visualization.
The selected evidence contains no office or failure screenshot, so it does not
establish successful 3D rendering. The workflow now requests SwiftShader only for
its isolated GUI test process; the production application retains normal graphics
selection. A rerun must pass before recording full Windows GUI acceptance.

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
