# Desktop 0.8.2 diagnostic follow-up

Date: 2026-11-17. Published private supervised desktop alpha. Source, package and
installed-Windows acceptance passed; genuine product/report quality is assessed
separately and does not establish reliable autonomous work.
The [0.8.1 audit](desktop-audit-v0.8.1.md) preserves the earlier eleven fixes,
performance measurements, model-maintenance checks and unsuccessful genuine
product tests. The hosted v6 site and its data are unchanged.

The [private release v0.8.2](https://github.com/davidght1/agent-management-platform/releases/tag/v0.8.2)
preserves release ID `448761798` and all seven accepted asset identities. Annotated
tag `v0.8.2` resolves to source `7b7c453`. The exact Windows x64 installer is
368,415,172 bytes, SHA-256
`9c9bc2e9e96ec6dc527e2f43dd348667272aa878f4ca861a03dd7713195e98f8`.
Its sidecar and local export were verified; no rebuild/reupload occurred. The
installer remains unsigned and earlier releases are preserved.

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
  Windows acceptance also passed. Dependency pins are unchanged; only the desktop
  version is bumped.
- Counter smoke QA now explicitly allows one attempt; other case/repair budgets
  remain unchanged. This does not alter production behavior or earlier verdicts.

[Foundation 44101133981](https://github.com/davidght1/agent-management-platform/actions/runs/44101133981)
passed all 1,135 tests without skips, including seven PostgreSQL cases.
[Windows 44101133921, attempt 2](https://github.com/davidght1/agent-management-platform/actions/runs/44101133921)
passed **266 installed-app assertions** (235 local-model/UI + 31 preview), with
wrapper ownership 10, managed-engine 18 and source checker/build 22 + 26 counted
separately. Windows source tests passed 1,126 with nine documented PostgreSQL/POSIX
skips covered by Foundation. The workflow scenario skip list is empty.

The real outage stopped only verified owned Ollama, preserved its binary hash and
model store, blocked offline work without hidden/paid fallback, and required an
explicit reconnect/new Run. Recovery run `2bad4e58-ba46-4a13-95f8-5f2d904e8ef9`
completed with READY. The old task was not silently resumed. Owned cleanup and
fresh production Authenticode verification passed. The separate host-probe ZIP
is explicitly reused from attempt 1 for the same source; it is not runtime
publisher proof by itself.

Attempt 1 failed before download/signature/process work because official engine
metadata could not be verified. Its safe error path discarded the low-level
cause, which remains unknown. One bounded failed-job retry passed on unchanged
source/guards. Both attempts and exact curated ZIP hashes are preserved.

Linux packaging used already-built inputs without lifecycle rebuilds. All 40
frozen input hashes stayed unchanged, 162 bundled sources matched local inputs
and 45 tracked bundled blobs matched `7b7c453`. Its 173 files total 1,425,795,233
logical bytes; main bundle SHA-256 is
`0005b27194f37a36cb794e2c7ca0329587cb62533e617c023b59bcc0347e1ff9`.
No symlinks or credential/profile/database/weight filename matches were found;
known development/advisory package paths were absent. This inventory is not
exhaustive secret or native-binary dependency detection.

## Product-quality limits and remaining scope

The earlier genuine Taskboard and Stock products failed independent review. CSV
also failed its first dataset: quoted-comma parsing, visible output and original
error-line attribution were wrong; later assertions were not reached. Actual
workflow records prevented a model's unsupported repair/success narrative from
becoming an accepted product. Source checks do not make these products correct.

The new immutable-source counter saved 932 genuine model bytes, SHA-256
`55910e87a9ef56a9ff5c6654ebba32c92914ec510d55768fa6e252f4ec595c22`.
Its automatic workflow failed because the model requested selectors unrelated
to its own source. A separate exact-source, no-inference replay passed ten
assertions, including trusted 0→1→2 clicks and computed control names. Feedback
preserved Draft status; no completed workflow/Ready/acceptance was fabricated.
Both source closures stayed stable and cleanup completed. This is successful
counter behavior, not an automatic agent-workflow pass.

A real Manager briefing passed twenty technical assertions with exactly one plain
`qwen3:4b-instruct-2507-q4_K_M` inference; its coding worker kept qwen3.5. The
actual pending task approval stayed undecided/unconsumed and dispatched no work.
Other-office canary data was absent, source/main/current-WAL/bundle stayed
unchanged, and owned shutdown completed. **Human factual review failed**: alongside
correct counts/blockers, it claimed no app had been built/tested/rendered and
invented a global dependency on the synthetic approval. Actual owner feedback
contradicted those absence claims. Technical transport/consent integrity does not
certify report accuracy. [Exact review](qa/desktop-v0.8.2-manager-human-review-2026-11-17.json)
and [unmodified report/proof](qa/desktop-v0.8.2-manager-quality-2026-11-17.json)
are retained.

Two earlier Manager harness attempts stopped before inference: opening original
SQLite read-only created empty auxiliary files, then an Electron callback/cleanup
API error interrupted setup. Both failures were preserved. Executed v3 uses bounded
file-only main/WAL copies and opens SQLite only in disposable staging. Its
preservation claim covers the original main/current-WAL baseline, not restoration
of the earlier auxiliary-file presence or every profile file.

The last authorized Stock repair used explicit qwen3 general, a fresh scoped
owner/approval and the exact prior genuine seed. Twenty minutes ended without a
completed replacement or check. Retained 8,281-byte source was the old seed,
not new model output. Its independent no-inference replay failed the same actual
duplicate-declaration/alert requirement. The model chose list/read and attempted
a full rewrite instead of the requested initial diagnostic check, so **the new
diagnostic was not observed by this model run**. Parser/runtime tests verify the
fix; this failed generation does not demonstrate model repair efficacy. No third
Stock repair or further generation was performed.

| Genuine local case | Actual outcome |
| --- | --- |
| Counter, final source | Source passed ten independent checks; automatic model verification failed; Draft retained. |
| Taskboard | Filtered deletion remained broken after bounded feedback repairs. |
| Stock | Initial valid-save/validation defects, then invalid syntax; final repair produced no replacement. |
| CSV | Quoted-comma row rejected, wrong total/original line numbers; later cases unexecuted. |
| Manager | Twenty technical checks passed; whole-report factual accuracy failed. |

[Final case index](qa/desktop-v0.8.2-genuine-campaign-closure-2026-11-17.json) and
[final Stock evidence](qa/desktop-v0.8.2-stock-final-quality-2026-11-17.json)
preserve unsuccessful outputs and setup interruptions separately. This campaign
recorded **zero source-stable qualifying automatic genuine HTML-build workflows**;
that excludes successful text-only connectivity runs and source-only replay.
One final-source counter replay passed; it is not reclassified as an automated
workflow success.

All owned QA apps, private Ollama and X98 were stopped after exact process identity
checks; the private listener/display socket closed. Private test home was removed
without reading keys. Both disposable PostgreSQL containers and root X99 were
also cleaned up. [Cleanup evidence](qa/desktop-v0.8.2-owned-resource-cleanup-2026-11-17.json)
retains scope and identities; user/global services and model/evidence caches were
not removed.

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
