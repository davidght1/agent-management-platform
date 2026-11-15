# Desktop 0.7.1 verification — November 15, 2026

## Accepted delivery checkpoint

[Private QA prerelease 0.7.1](https://github.com/davidght1/agent-management-platform/releases/tag/v0.7.1) is published. The exact installer passed [Windows acceptance 43723037710](https://github.com/davidght1/agent-management-platform/actions/runs/43723037710), attempt 1, and was promoted by [publication 43726828050](https://github.com/davidght1/agent-management-platform/actions/runs/43726828050) without rebuilding or re-uploading its EXE. Packaging/validation source and existing version tag are `ad234ea57bb21ee2f7916d6b771a9bb46af9bcef`; production behavior is from `bb6c8e9`, with later QA-only changes.

| Verification | Actual result and scope |
| --- | --- |
| [Foundation CI 43723037805](https://github.com/davidght1/agent-management-platform/actions/runs/43723037805) | **751/751 source tests**, zero skips, including seven actual PostgreSQL cases; **16 controlled storage tests** and the full build passed. |
| Installed Windows suites | **256 assertions**: 225 across six local-model/UI suites plus 31 independent authored-preview assertions. Managed-runtime 18 and orchestration/ownership helper 10 are separate. |
| Current Linux Electron/UI/API/SQLite | **155 assertions** across five suites; no model inference. Model-dependent workflow branches were explicitly skipped here and exercised separately by Windows where applicable. |
| Protected real Office protocol-fixture regression | **23 assertions**, including incomplete warning, Manager metadata, undecided approval, clean follow-up and exact Draft adoption; not real model inference. |
| Actual default-native negative paths | **25 assertions**: unidentified Codex and provider-gated Claude are rejected without creating connections/runs or calling login externally. Positive owner sign-in remains unverified. |
| Genuine interruption/recovery | The durably running local Ollama job was interrupted and restored with its exact 32-byte partial output/hash and an explained failure. A new attempt required a fresh explicit request/approval. Optional service-outage coordination remains untested. |

`Agent-Office-Setup-0.7.1.exe`: **368,098,728 bytes**, SHA-256 `2572694d898a14a5886d56b14513e8861934f1e10fd7ebbeaa40b2a52a7dd6ae`. Independent downloaded bytes, checksum sidecar, installed receipt and GitHub asset digest agree; asset ID `751244501` remained unchanged through publication. The EXE is not publisher-signed.

[Delivery receipt and all asset digests](qa/desktop-v0.7.1-verification-2026-11-15.json) · [Linux suites](qa/desktop-v0.7.1-linux-suite-summary-2026-11-15.json) · [Controlled real Office regression](qa/desktop-v0.7.1-real-output-diagnostics-2026-11-15.json) · [Actual native negative paths](qa/desktop-v0.7.1-native-account-negative-gui-2026-11-15.json) · [Installed Windows local suites](qa/desktop-v0.7.1-windows-local-2026-11-15.json). Exact original Windows JSON/PNG bytes are in the service-hashed release ZIPs; Git's readable JSON copies can normalize line endings.

This is bounded platform acceptance, **not certification of arbitrary model products or an autonomous repair system**. The older 22-run local-model campaign accepted no product. Its three separately assisted reference demos, protocol fixtures and current negative account tests do not establish a successful paid/native owner task.


This follow-up starts from a clean clone of private main `43648cc`. The disposable
workspace and local model weights from November 12 were no longer present. The
hosted Site v6 and its D1 data are separate and remain unchanged.

## Corrections found by this campaign

- A latest completed response with an empty/size/token-limit warning could leave
  an idle worker looking problem-free. Office attention and the worker drawer now
  show **Response incomplete**, with an amber diagnostic badge. Paused availability
  and pending owner proposals keep their own primary labels. Run completion does
  not become a product acceptance or a manufactured execution failure.
- After more than 80 project-detail / 200 history rows, another worker's history
  could hide a current incomplete diagnostic while Manager still counted it.
  The scoped query now retains each worker's latest relevant diagnostic separately
  from bounded history. A newer successful response clears the older diagnostic.
  Latest failed/cancelled responses remain visible for paused workers too.
- Equal-millisecond runs could sort by random UUID while Manager used insertion
  order. Run lists and their history limits now use the same `created_at, rowid`
  order as Manager. Tasks and approvals keep their existing ordering.
- Native Codex could report ChatGPT authentication without identifying its owner.
  The UI now explains that precise condition. Authentication remains false, models
  stay unverified and the account/run gate remains closed. No identity is invented.

New regression cases first reproduced the diagnostic and ordering failures, then
passed after the corrections. No migrations, provider entitlements or native tool
permissions were weakened.

## Verification completed before packaging

- `npm ci` from the retained lockfile and Node 24 / npm 11.
- `npm run check`: **750/750 tests passed**, no skips, including all seven actual
  disposable PostgreSQL cases against PostgreSQL 17.12.
- Complete workspace build and desktop build passed.
- Independent review and focused actual SQLite/API checks passed, including
  equal-time runs, canonical warning prefixes, owner/project isolation, paused
  workers and successful follow-up clearing.
- A Chromium component/CSS fixture passed ten checks of visible incomplete
  notices, computed amber styling, paused/approval priority and later completion.
  It is an authored fixture, not provider inference or complete Office E2E.

The Linux GUI suite originally stopped twice at an authored preview Add click:
no task row appeared within five seconds. The original failures remain recorded;
no runtime error was observed and the exact original input-delivery cause was not
established. The QA fixture now gives its own buttons stable IDs, explicitly
focuses the target, sends one 50-ms trusted mouse click and observes delivery.
There is no mutation retry. On an isolated authenticated QA display, both real
clicks and 76 baseline assertions passed before the final source build. The subsequent rebuilt 0.7.1 multi-suite UI and Windows acceptance completed
successfully and are recorded in the checkpoint above; the earlier baseline
observation remains a separate pre-final-build test.

## Actual native account probe and limits

The application's default bundled official Codex 0.167.1 passed actual RPC
initialization and `account/read`. A separate read-only protocol diagnostic saw
nine models, but its ChatGPT account returned no account ID, email or routing
identity. The production adapter correctly returned `authenticated:false`,
`authMode:none`, `status:error` and no verified models. A fresh probe after the
message correction preserved this gate and displayed the precise explanation.
The global Cloud CLI is a different version and its login-status message does
not verify an Office account. Authentication files were never read or copied;
no real inference, login or logout was performed by these probes.

Real owner subscription sign-in/inference therefore remains unverified. Claude
subscription integration stays gated on prior Anthropic approval; opening the
standalone tool is separate. Ollama/ordinary chat adapters still generate
text/code without browser/terminal/repository tools. A durable autonomous
cross-provider verify/repair scheduler and a per-run Cancel control are not
implemented features; repeating tests does not create them. Local Office data
does not automatically synchronize between computers.

The November 12 campaign's three assisted reference products and its 22 actual
local-model runs with zero accepted products remain separate historical evidence
in [the 0.7.0 report](desktop-e2e-v0.7.0.md). This follow-up does not relabel those
failures or the current read-only account probe as successful subscription work.

## Current UI and evidence storage follow-up

All five rebuilt Linux Electron/UI/API/SQLite suites passed on the committed
0.7.1 application source: baseline 76, Knowledge 18, editor conflicts 12, preview
reliability 31 and workflow records 18, **155 assertions total**. The model-dependent
workflow branches were explicitly skipped because no local model was installed
on this freshly restored computer. No native subscription inference is claimed.

A separate persistent `verify-desktop-output-diagnostics.mjs` regression passed
23 checks using the real protected HTTP server, real SQLite, built Office UI and
an explicitly authored native-protocol child fixture. It verifies the incomplete
warning, current Manager count, an undecided proposal, subsequent clean response,
historical diagnostic retention and exact Draft result adoption. These are not
real model products or a generated Manager briefing.

The first Windows follow-up, run `43718535498`, failed on GitHub Actions artifact
storage quota. Source checks, the signature-host probe and managed runtime checks
passed, but installer upload failed before installation/local-model/preview
acceptance could run. That failed attempt is not Windows product acceptance.
No old artifact was deleted and no billing setting was changed.

The workflow now defaults to a private **draft Release** evidence backend, with
Actions artifacts still available explicitly. Both backends use the same curated
file lists. The release helper needs no npm dependencies for the signature probe,
checks the exact private repository, rejects unsafe files and overwrites, targets
its exact run source and keeps every candidate labelled UNVERIFIED. Eleven
controlled storage tests passed, including real ZIP readback and absent-file
layout. Foundation CI also runs these tests. Every product acceptance check and
failure condition remains in place. The later successful Windows run listed above satisfies this requirement;
its exact accepted installer was then published.

The first private-storage attempt (`43720287675`, source `1a4b5ed`) also failed
closed before installation: an immediate release-list lookup after draft creation
did not yield a verifiable draft, although later metadata showed the correct
private draft, tag and source. Later evidence uploads to that existing draft
succeeded. The helper now creates a draft with structured REST JSON and validates
the returned object directly. It does not retry, weaken draft/source checks or
replace an asset. Sixteen controlled helper tests pass, including stale-list
visibility and malformed creation responses. That failed run and its drafts
remain historical diagnostics, not Windows acceptance.

A separate actual Electron/default-native-runtime negative-path run passed
**25 checks**: visible Codex identity error, blocked connection, visible Claude
provider-approval restriction, blocked connection/login and zero provider runs,
connections, tasks, approvals, permissions or downloads. No positive owner login
or paid inference was tested. Normal close stopped seven exact owned processes,
with none remaining. An earlier cleanup-observer failure is preserved: this
computer does not implement `/proc/PID/task/TID/children`; the final observer uses
PID/PPID/start-time metadata from `/proc/*/stat` instead. Authentication files,
process environment and command-line secrets were not read.

Run `43721718920` verified the signature probe and its private ZIP upload, but
Windows source checking then failed in a controlled managed-engine update test.
The test had treated `ready` as operation completion; the engine intentionally
publishes readiness before its previous-process stop and archive cleanup finish.
A second install could therefore be correctly deduplicated before the first
operation ended, leaving no new retry timestamp. The QA helper now joins the
existing public `start()` completion fence after `install()`. A controlled stop
gate regression reproduces readiness with pending cleanup and verifies joining,
deduplication and a subsequent genuine retry. All 41 focused managed-engine tests
passed. No production code, global test timeouts, backoff values, retries or skips were
changed. The incidental readiness-poll deadline is replaced by joining the actual
operation under the existing test timeout. The failed Windows log does not
establish its exact historical asynchronous subphase. This failed source-check run did not install or validate a new binary.
