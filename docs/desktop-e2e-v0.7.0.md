# Desktop 0.7.0 platform verification and product campaign

Platform verification completed on 2026-11-12. The Windows **0.7.0** installer was
built and installed from `199ed79b673c5160d53d2c46ed680b8953d86dfd`; the last
production feature commit is `a08adca9e9397a9214597abd14817794b3b2989c`.
[Final Windows acceptance](https://github.com/davidght1/agent-management-platform/actions/runs/43234809258)
passed. This run performed new packaging and tested its own installer; it did not
reuse an older artifact. The hosted Site v6 and its D1 database remain separate
and were not deployed by this campaign.

**Generated-product acceptance is still in progress.** All nine original v1-v3
responses failed their product review. The fresh task-board v4 is also unaccepted,
with observed filter, trimming and contrast issues; fresh Inventory and CSV work
remains active. Platform acceptance does not establish that these products work,
that every model is reliable, or that arbitrary work can complete autonomously.
The product table below remains pending until its actual acceptance evidence is
recorded.

The goal is to exercise products created through the Office, rather than count a
completed model response as a working deliverable. A product must pass checks of
its actual UI, data handling, saved state and requested revision. Original
responses, linked run/task/worker records and failures remain distinguishable
from authored QA fixtures and controlled transport tests.

## Verified platform checkpoint

| Surface | Recorded result | What it establishes |
| --- | --- | --- |
| Final Foundation CI | [728/728 tests passed](https://github.com/davidght1/agent-management-platform/actions/runs/43234809278), including seven actual disposable PostgreSQL cases; complete build passed | Source `199ed79b673c5160d53d2c46ed680b8953d86dfd`, with lint and workspace types. PostgreSQL is separate from local Office SQLite/D1. |
| Local checking and builds | 721 tests passed; seven PostgreSQL cases skipped locally; full workspace and desktop builds passed on production source `a08adca9e9397a9214597abd14817794b3b2989c` | Local skips are not passes. Compilation is distinct from installation and provider sign-in. |
| Final Windows source checking | 720 tests passed, eight skipped; checks/build/package/install steps passed | Windows-specific execution and skip counts differ from Foundation; Foundation supplies the actual PostgreSQL coverage. |
| Actual installed Windows local suites | **221 assertions passed**: model download 7, baseline GUI 114, Knowledge 18, editor conflicts 12, chat 14, workflows 56 | Six real installed-app suites, including bounded local-model responses, persistence and crash recovery. See the [suite receipt](qa/desktop-v0.7.0-windows-local-final-2026-11-12.json). |
| Independent installed Windows preview scenario | **31 assertions passed**, for **252 separate installed-suite assertions** in total | Actual Office API/SQLite, session, persistence, restart, conflicts, changed-source recovery and real parent Blob exports. The HTML is an authored QA fixture, not AI-generated output. Its deliberate runtime exception was surfaced; unexpected renderer errors were absent. [Receipt](qa/desktop-v0.7.0-windows-preview-final-2026-11-12.json). |
| Windows managed runtime and ownership helper | Managed runtime **18 assertions**; orchestration/ownership helper **10 assertions**, counted separately | Official portable Ollama verification, private owned service and cleanup. These are not added to the 252 installed-suite total. [Managed runtime](qa/desktop-v0.7.0-windows-managed-final-2026-11-12.json) and [signature-host receipt](qa/desktop-v0.7.0-windows-signature-final-2026-11-12.json). |
| Isolated native Electron policy proofs | 24 navigation/exit baseline assertions and ten unsaved-native-close assertions passed | Production helpers and UI guard in isolated native harnesses, with real owned dialog interactions. Controlled network destinations/OS-open mocks and no provider calls. [Navigation](qa/desktop-v0.7.0-preview-navigation-native-2026-11-12.json); [native close](qa/desktop-v0.7.0-preview-exit-native-2026-11-12.json). |
| Production preview component in Chromium | 35 assertions passed | Real DOM/storage/message behavior with controlled state transport, including selection and retained-frame recovery. [Receipt](qa/desktop-v0.7.0-preview-component-2026-11-12.json). |
| Actual Linux desktop preview scenario | 31 assertions passed | Real local API/SQLite and rebuilt application with authored QA HTML, without provider inference. [Final receipt](qa/desktop-v0.7.0-preview-reliability-final-linux-2026-11-12.json). |
| Real-model multi-product campaign | **Pending** | The original failures and fresh attempts remain separate from the verified platform and installer. No product-quality pass is inferred from these platform results. |

## Verified Windows delivery and crash recovery

The [private installer artifact](https://github.com/davidght1/agent-management-platform/actions/runs/43234809258/artifacts/13952242689)
contains `Agent-Office-Setup-0.7.0.exe`, **368,098,213 bytes**, SHA-256
`d52737f12931f4e1cbe6983432feb345b82a5d70e01d16dbf90e572fa2bfa0c4`.
Independently downloaded bytes match both the adjacent checksum and the actual
installed-app receipt. [Independent comparison](qa/desktop-v0.7.0-final-installer-verification-2026-11-12.json),
[installation](qa/desktop-v0.7.0-windows-installation-final-2026-11-12.json) and
[installer process observations](qa/desktop-v0.7.0-windows-installer-final-2026-11-12.json)
retain the exact source/binary provenance. Installation finished in **42.3 seconds**
with exit zero, the expected shortcut and both bundled native-tool versions.
Those version commands do not establish provider sign-in or paid inference.
Actions artifacts have 30-day retention; Git source and the repository launcher
remain the durable installation route.

The final [workflow recovery receipt](qa/desktop-v0.7.0-windows-workflows-final-2026-11-12.json)
records one post-crash startup attempt: the read-only preflight took **150 ms**
and the application became ready after **2,567 ms**. It did not exceed the original
30-second budget, show an ErrorBox, reseed data or use automatic startup retries.
A private copied-database probe passed SQLite integrity and foreign-key checks;
all 13 packaged SQL migrations and the native v1 extension matched. The original
database, WAL and SHM hashes were unchanged by that probe, and the native-job file
parsed against its production schema. Crash recovery retained the interrupted
outcome and required a new approval plus a separate retry.

The optional Windows real-service outage case was skipped. Per-run cancellation
has no product control; owned-process interruption/recovery is a separate tested
operation. Neither this successful startup nor its longer diagnostic deadline
establishes the cause of the earlier Windows startup timeout. The preserved
failures and bounded QA changes are described below.

## Implemented behavior and verification boundaries

| Finding or product gap | Implemented behavior | Verification boundary |
| --- | --- | --- |
| An opaque saved-HTML preview could not use ordinary browser localStorage reliably. | A trusted bootstrap hydrates a result-scoped Storage-compatible map before artifact scripts run. The trusted Office parent performs authenticated revisioned persistence; the frame receives no Office credentials. | API/SQLite and component regressions plus actual Linux and installed Windows scenarios. This is not full browser filesystem/database support. |
| Preview writes, feedback refreshes, document reloads and source edits could discard or mislabel data. | Saving is acknowledged only for the corresponding document/sequence/source. Metadata-only edits retain the preview; changed HTML requires explicit replacement when local state needs recovery. Conflicts preserve the local copy and current server value for a deliberate choice. | Controlled stale/delayed/lost-ack cases remain distinct from real persistence checks. Selection pinning, bounded-list retention, late historical-fetch races and source-generation recovery have separate regressions. |
| An old frame could try to save against changed code, including an A→B→A source change. | Storage is bound to an exact source hash and monotonic source generation. Source changes reset the new artifact's visible saved data and reject stale capabilities, without silently replaying data from an old generation. | Backend source/revision guards and controlled browser cases. The old copy can be exported for recovery; automatic data migration between different HTML versions is not provided. |
| Preview runtime errors could be hidden inside the iframe. | Runtime exceptions, unhandled rejections, blocked resources and storage failures are surfaced in the trusted Results review surface. | Deliberate authored-fixture failures are not AI-generation failures. Absence of an exception is not proof that business logic is correct. |
| Artifact navigation could attempt to reach the control panel, another origin or a privileged OS browser launch. | Native host controls track saved-preview frame identity and descendants across navigation/process changes. Untrusted frame navigation/redirects/popups are denied; trusted Office website links and result downloads have separate paths. | The isolated Electron proof uses intercepted local destinations and an OS-open mock. It is not a public-site deployment/browser-compatibility test. |
| Closing the desktop during generation could block the main process in a synchronous native dialog. | Close/quit events share one asynchronous decision and one shutdown. Main timers, authenticated HTTP handling and renderer evaluation remain responsive while an exit decision is pending. | The native proof used an owned test cancellation of the real dialog as Keep working. Actual installed Windows workflow recovery passed separately; this does not prove provider-side per-run cancellation. |
| Native close could interact incorrectly with an unsaved preview's beforeunload decision. | Backend shutdown waits for actual window closure. One-use discard permission binds to the exact changing trusted UI snapshot; a newer or unknown unload veto keeps the backend alive. | Ten separate actual native Electron assertions passed, using production helpers/UI guard and a real native dialog. The final full-app 31-assertion scenario also passed ordinary restart/close on the rebuilt source. |
| Saved output could silently lose its beginning, end at a token limit or contain no visible response. | Saved output retains a UTF-8-safe prefix within 80,000 bytes and marks size truncation. Token-limit and empty-response outcomes carry explicit incomplete-output warnings. A completed transport response remains distinct from a verified product. | Controlled runtime/provider regressions; no new paid-provider inference is implied. |
| A follow-up worker could lack its prior artifact or owner feedback, while optional context crowded out the request. | Bounded own-artifact/feedback context and explicit revision references precede optional history. Owner instructions are not silently truncated to fit a local model; oversized requests fail clearly and optional excerpts are labelled. | Input/context regressions and the pending real revision campaign. Workers' private chats remain isolated; Manager receives metadata and owner feedback rather than artifact bodies. |
| A Manager could report a replaced v1 as another unfinished deliverable. | The owner explicitly links a replacement. Current Manager counts exclude an older result only when a linked accepted descendant exists. Historical statuses/content/feedback remain intact and are labelled as history. | New API/SQLite/Manager tests; actual real-model briefing acceptance remains part of the live campaign. No relationship is inferred from titles or prose. |
| A completed but incomplete response could be treated as successful product delivery. | The Manager receives a trusted incomplete-output flag, current worker-attention reason and separate historical diagnostics. A later valid response clears current warning attention without deleting the old diagnostic. | Controlled completed/partial versus normal-response regressions; a model's narrative still needs checking against the records. |
| The legacy Sand palette used the default lavender accent. | Sand/walnut now has an explicit sand-colored accent mapping. | Source/build check; every theme/device combination has not received visual acceptance. |

## Explicit result revisions

The owner can send a revision request to an available connected Agent from a
saved result. It includes the result ID and reference version, the requested
improvement, bounded prior source and bounded feedback. Shortened references are
labelled. This is an explicit new model request: normal usage, runtime capability
and native tool permissions still apply. It does not automatically edit, accept
or deploy the saved result.

When saving the new output, the owner explicitly chooses **Replaces result**.
The API exposes the stored `supersedesResultId`, the direct newer candidate in
`replacementResultId`, and the latest accepted descendant in
`supersededByResultId`. The latter makes an older result historical. A draft
replacement does not resolve an old request for changes. An unrelated accepted
result with a similar title or explanatory prose does not close that request.

Version histories are linear: one direct successor per predecessor. Same-office
references, cycles and conflicting successor claims are guarded in the API and
database. Results outside the bounded list can be read through an owner-scoped
single-result endpoint. Accepted historical artifact bytes, source associations
and review status cannot be silently changed by a stale edit; the database checks
this again if replacement acceptance races the edit or feedback transaction.
Plain historical comments remain possible. Deleting an original uploaded file
continues to detach its reference while retaining the adopted artifact snapshot.

Manager `resultCounts` and `currentResultCounts` describe current deliverables.
`allResultCounts` and `historicalResultCounts` are history totals. Feedback on a
replaced result carries `reviewScope=historical`, rather than being presented as
another outstanding repair. This improves the supplied facts; it does not make
every model's summary infallible.

Migration 0011 adds the relationship in place; migration 0012 adds scoped preview
storage/source-generation handling. Prior migration files remain immutable.
Regression coverage includes concurrent fork/cycle attempts, acceptance racing
an older edit, current-versus-historical Manager counts, a 1,101-result chain and
an old desktop-profile backup/upgrade preserving native values and saved history.
These database fixtures are not a substitute for final Windows upgrade testing.

## Multi-product campaign and acceptance criteria

The live harness uses explicitly selected installed local models, fresh QA
offices and real responses. It preserves original generated source and its
run/task/worker provenance. Adoption creates a draft; generation alone cannot
accept product quality. Owner feedback and revision requests are explicit. No
handwritten replacement HTML may be passed off as a model correction.

| Product | Planned meaningful checks | Final status |
| --- | --- | --- |
| Hebrew task board | RTL Hebrew UI; add by button/Enter; whitespace validation; literal HTML-like titles; complete/filter tasks; state after reload; narrow-screen layout. | Pending live campaign completion. |
| Inventory manager | Actual user-entered items; input validation and text safety; stock operations; search/filter and totals; saved state; readable narrow layout. | Pending live campaign completion. |
| CSV analysis dashboard | CSV parsing of quoted commas/escaped quotes, CRLF/LF and Hebrew; real row/quantity/value totals; invalid-input handling clearing stale success; repeated analysis without duplicates; saved input. | Pending live campaign completion. |

The products are bounded standalone HTML/CSS/JavaScript briefs. Public IDs are an
automation contract for the test controls, not permission to hard-code test data
or substitute fabricated totals. Product checks must read actual state and use
the controls. Layout screenshots and no-console-error checks supplement, rather
than replace, functional assertions.

Two earlier `products062` QA failures are separate from the nine v1-v3
`products070` responses and must stay distinct in the final record:

- The first task-board response contained malformed model-generated source. It
  failed artifact review; a completed model response was not counted as a working
  task board. Final corrected-source acceptance and its evidence are still pending
  in this draft.
- An initial Inventory generation was interrupted by the QA harness attempting
  to close the desktop while inference was still active. The synchronous exit
  path stalled the app. That attempt cannot establish Inventory product quality.
  The asynchronous exit controller and a harness deadline longer than the normal
  provider job limit address the test interruption. Later completed Inventory
  responses in `products070` have their own product-review outcomes; they do not
  turn this interrupted attempt into successful generation or product acceptance.

A separate development-profile startup refusal is not an upgrade result: the
older `products062` QA profile had recorded an uncommitted draft 0011 migration
hash before the migration author finalized it. The database correctly refused
to replace that hash on startup, and the profile was left unchanged. No
production/deployed 0011 migration existed. The new `products070` campaign uses a
fresh QA profile. The refused `products062` launch must not be described as a
successful 0.6→0.7 migration or as evidence that owner data was lost.

The final report must preserve failed attempts and each actual correction, with
model IDs, source hashes, case outcomes and screenshots. A later pass must not
overwrite an earlier failure or turn a harness interruption into a model success.

## Persistence and preview boundaries

Saved preview data has a **256 KiB (262,144-byte) total serialized JSON bound**,
up to 256 string keys, with additional per-key/value limits. It is isolated by
owner, project, result and exact HTML source generation. Editing HTML/kind resets
the new preview's visible data; feedback, title or status metadata alone does not
reset it. A source change is not an automatic migration of an application's data.
Export needed data before loading a replacement source or discarding a local copy.

The product frame remains opaque/sandboxed. The storage bridge does not grant
the parent DOM, Node, authentication cookies, unrestricted networking, IndexedDB,
service workers, filesystem access or native tool execution. Do not store secrets
in generated preview data. Exported standalone HTML uses the browser's ordinary
storage and has a separate origin/data lifetime from the Office preview.

Saving is asynchronous. Product text saying Saved is not a server acknowledgement;
the trusted Office save indicator is authoritative. Failed/conflicting saves and
lost acknowledgements must remain visibly unconfirmed. Recovery export preserves
useful local data; it is not proof those edits reached the server. In-app
navigation and browser-unload guards help prevent accidental loss. The changing-
snapshot native-close protocol has separate actual native Electron proof.
The installed authored-fixture scenario also passed normal
close/restart; none of these checks can prevent an OS-forced termination.

## Remaining limits

- A text-only Ollama/chat adapter generates responses; it has no browser,
  terminal, repository checkout, deployment channel or remote-machine executor.
  Instructions to test or repair cannot create a tool capability that is absent.
- There is no durable autonomous scheduler that delegates, retries and verifies
  arbitrary work across providers. Revision submission/review remains an explicit
  owner action. This campaign is not an unlimited retry or background-work promise.
- Native Codex subscription sign-in and paid inference on the owner's physical
  computer have not been exercised. Native protocol fixtures and tool version
  commands do not establish plan entitlement, model availability or a real paid run.
- Claude subscription integration into Office Agents remains gated on prior
  provider approval. The standalone official CLI is separate; optional Anthropic
  API usage is a separately billed path.
- A generic script, multi-file server application, repository change or deployment
  is not verified by a working single-file preview. Actual commands, target machine,
  runtime results and relevant tests must be recorded for those products.
- Local offices/data remain on the computer. Git source, same-account login and
  this report do not provide automatic office/chat synchronization across devices.
- The bundled model catalog is a reviewed snapshot. Installed/provider discovery
  and selected-tag maintenance do not guarantee automatic availability of every
  newly released family or universal best-model ranking.
- Model quality depends on the selected model, supplied context, tool access and
  hardware/time limits. No empirical benchmark against the assistant behind this
  conversation, every model, every device or arbitrary product request has been
  completed. Passing a bounded campaign cannot establish an absence of all bugs.

## Reproduction and evidence handling

Developer baseline: Node 24/npm 11, locked dependencies, `npm run check`,
`npm run build`, then `npm run desktop:build`. No model response is needed for
`scripts/test-desktop-preview-reliability.mjs` or
`scripts/test-result-preview-bridge.mjs`; their HTML/transport is authored QA
material and must be labelled accordingly.

`scripts/test-desktop-products.mjs --describe` prints the live product briefs
without running inference. Live generation requires explicit
`AMP_DESKTOP_TEST_PRODUCTS_LIVE=1` and installed `AMP_DESKTOP_TEST_MODEL`;
`AMP_DESKTOP_TEST_CSV_MODEL` can select a separately installed CSV Builder model.
Use only a dedicated QA profile/store, retain prior evidence on resume, and inspect
the recorded `stage`/final result rather than interpreting a generated response
as completed acceptance.

Virtual-runner software-GL, reduced-motion and owned-window focus settings belong
to the QA launcher. They do not disable production renderer sandbox/web security
or prove graphics performance on the owner's hardware. Selected evidence should
exclude runtime/model binaries, profiles, databases, authentication files,
credentials and temporary signed download URLs. The installer/source links above
identify the verified platform delivery; generated-product acceptance remains a
separate pending result.

## Shared HTML recognition and revision requests

Results, the preview API and revision prompts use a shared HTML selector. One
unambiguous complete HTML fence may have ordinary prose before or after it;
competing fences/documents remain source rather than being chosen arbitrarily.
Stored output, run provenance and source-bound storage hashes remain exact.
This improves preview recognition, not the generated business logic: valid HTML
with incorrect behavior is still rejected by product review.

Revision prompts place bounded source/feedback references first and the exact
current owner request last. HTML requests ask for one complete document without
echoed references; script/report formatting stays flexible. Source/feedback
limits remain unchanged and fixed prompt overhead is smaller. Tests cover
ordering, verbatim source, Unicode, scoping and budget preservation. These changes
are guidance for the selected model, not a guarantee of correct output.

## Preserved Windows failures and QA changes

The final pass does not erase earlier failures:

- The [first installer attempt](qa/desktop-v0.7.0-windows-first-attempt-2026-11-12.json)
  exceeded its 180-second limit before GUI acceptance. No process/phase evidence
  established its cause. A separately selected rerun used those exact original
  bytes with bounded 480-second observation and installed in 45.6 seconds; its
  [process receipt](qa/desktop-v0.7.0-installer-first-retry-diagnostics-2026-11-12.json)
  records that it also stayed below 180 seconds. The final green run packaged the
  newer `199ed79` source, rather than reusing that first installer. Increasing the
  QA deadline is not evidence of a product fix or a known installer root cause.
- The [first crash-recovery attempt](qa/desktop-v0.7.0-windows-recovery-first-failure-2026-11-12.json)
  observed a genuinely active task and stopped its verified owned process tree,
  then timed out during one 30-second post-crash launch. It did not establish
  recovery. Subsequent QA added one bounded 90-second post-crash allowance,
  read-only copied-database/job-state diagnostics and an owned native-window
  observer. Normal/initial startup limits remain 30 seconds. The final restart
  needed only 2,567 ms; the historical timeout cause remains **unknown**.
- The [first a08 Windows suite attempt](qa/desktop-v0.7.0-windows-a08-first-attempt-2026-11-12.json)
  failed during chat-route cleanup. The QA harness now drains its actual pending
  interception callbacks before removing routes or closing the browser.
  A [nine-assertion controlled lifecycle proof](qa/desktop-v0.7.0-chat-route-drain-2026-11-12.json)
  records delayed real loopback fulfillment, failure cleanup and preservation of
  the original failure. The production chat implementation was not patched to
  disguise this harness error; the final actual Windows chat suite passed.
- The [Windows source-check timeout](qa/desktop-v0.7.0-windows-db-timeout-2026-11-12.json)
  occurred in the synchronous populated SQLite backup/migrations/rebuild test:
  29.383 seconds against a 15-second deadline. No semantic assertion failure was
  observed. Only that test received a 60-second Windows allowance; assertions,
  production behavior and the no-retry/no-skip rule remained intact. The final
  source check passed. Host I/O variation was not independently established as
  the cause.

The draft-migration refusal and interrupted initial product generation described
above also remain failures in their original evidence. Platform installation,
source checking and bounded recovery now have successful current receipts;
model-generated product acceptance remains pending.
