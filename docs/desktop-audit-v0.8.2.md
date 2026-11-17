# Desktop 0.8.2 diagnostic follow-up

Date: 2026-11-17. Candidate for supervised desktop alpha use; final source,
package and installed-Windows acceptance are recorded below when complete.
The [0.8.1 audit](desktop-audit-v0.8.1.md) preserves the earlier eleven fixes,
performance measurements, model-maintenance checks and unsuccessful genuine
product tests. The hosted v6 site and its data are unchanged.

## Concrete problem and change

A genuine local model saved JavaScript with a duplicate declaration. The static
checker rejected it and skipped browser execution, but returned only a generic
syntax-only caveat. The model could not see a useful failure category/location.

Failed compilation now returns fixed readable categories and, when the engine
provides it, a numeric location from the first exact generated-filename header.
Raw parser messages, identifiers, literals, source snippets, filesystem paths
and stack traces are never copied into this diagnostic. The syntax-only caveat,
static failure, browser-skipping and separate execution permission remain intact.
No source is automatically repaired, and no code runs in Node during compilation.

## Verification

- The reviewed patch passed 138 focused Node tests and 80 focused tests using
  Electron 45.3.3 in Node mode (Node 24.22.3 / V8 15.6.75.57-electron.0).
  Eight new actual-parser cases cover useful categories/locations, private-data
  exclusion, multiple inline scripts and nonexecution. These are overlapping
  focused scopes, not additions to the full-suite total.
- Full local `npm run check` passed **1,135 tests in 88 files with no skips**,
  including seven cases against a new disposable PostgreSQL 17 database.
  Lint, all workspace typechecks, full build and desktop build passed. Installed
  Windows acceptance is pending. Dependency pins are unchanged; only the desktop
  version is bumped.
- Counter smoke QA now explicitly allows one attempt; other case/repair budgets
  remain unchanged. This does not alter production behavior or earlier verdicts.

## Product-quality limits and remaining scope

The earlier genuine Taskboard and Stock products failed independent review. CSV
also failed its first dataset: quoted-comma parsing, visible output and original
error-line attribution were wrong; later assertions were not reached. Actual
workflow records prevented a model's unsupported repair/success narrative from
becoming an accepted product. Source checks do not make these products correct.

A new immutable-source counter smoke and a real Manager briefing are planned
against this candidate; execution and human semantic review are separate gates.
Local Ollama has no application hourly/per-token fee or automatic paid fallback,
while hardware and operational bounds remain. Native owner-account Codex sign-in/
inference is unverified here; Claude subscription integration remains gated.
Application installation/update and data transfer remain manual.

The additional dynamic saved-preview WebRTC/TCP probe was blocked by automatic
security review as possible cybersecurity risk. It was not run or credited as
passed. Existing protected-checker tests use a different session and do not prove
complete saved-preview network isolation. Physical power/disk loss, target-machine
account/hardware behavior and future upstream changes remain separate work.
There is no defect-free or universal-model-quality guarantee.
