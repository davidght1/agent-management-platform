# Desktop 0.7.0 product-quality and end-to-end campaign

Draft validation report, 2026-11-12. The 0.7.0 working tree is still being tested;
the architecture checkpoint is `0d8aec0e128e9834219b9b3224ef9ad9bc38c546`.
[Foundation CI](https://github.com/davidght1/agent-management-platform/actions/runs/43217609035)
passed 690/690 tests including seven actual PostgreSQL cases and the complete build.
Windows acceptance and final generated-product outcomes remain pending. A successful older 0.6.1 installer run is historical
evidence, not acceptance of the new behavior described below. The hosted Site v6
and its D1 database remain separate and were not deployed by this campaign.

The goal is to exercise products created through the Office, rather than count a
completed model response as a working deliverable. A product must pass checks of
its actual UI, data handling, saved state and requested revision. The original
response, linked run/task/worker records and failures must remain distinguishable
from authored QA fixtures and controlled transport tests.

## Validation checkpoint

These are point-in-time results, not a final release acceptance claim. Later
selection/recovery hardening and its additional checks are still being integrated.

| Surface | Recorded checkpoint | What it establishes |
| --- | --- | --- |
| Local checking | Coordinator reported 683 passed, seven PostgreSQL tests skipped locally | Lint, workspace types and automated regression coverage at that checkpoint. Skipped PostgreSQL tests are not local passes. |
| Workspace and desktop builds | Coordinator reported passed; desktop rebuilt after the later UI selection change | Compilation/bundling of the working source. This is not a Windows installer or an account sign-in test. |
| Isolated native Electron policy proof | 24 baseline assertions passed | Controlled navigation/exit policy exercise using production helpers in a separate Electron harness; its application distribution was not rebuilt. No real external network or provider calls. The later unsaved-native-close interaction has a separate ten-assertion native proof. |
| Production preview component in Chromium | 35 assertions passed | Real DOM/storage/message behavior with controlled state transport, including parent selection and retained-frame recovery. This supersedes the initial 25-assertion component checkpoint. |
| Actual desktop preview-reliability scenario | 31 assertions passed | Real local Office API/SQLite, session, saved preview state, restart, conflicts and changed-source recovery. The HTML is an explicit authored QA fixture; there was no provider inference or invented approval. |
| Real-model multi-product campaign | In progress | Actual generated products and revisions. Final functional results and model/run identities are still pending. |
| Windows 0.7.0 installation and acceptance | Pending | No new installer or successful Windows acceptance is claimed yet. |

The native baseline proof receipt was inspected at
`/workspace/scratch/preview-navigation-native-proof/evidence.json`; the initial
portable bridge receipt was inspected at
`/tmp/office-preview-bridge-Uz1R0Y/evidence.json`. Those workspace paths
are not permanent delivery links. The selected
[35-assertion component receipt](qa/desktop-v0.7.0-preview-component-2026-11-12.json)
and [31-assertion actual desktop receipt](qa/desktop-v0.7.0-preview-reliability-linux-2026-11-12.json)
are available with this draft. Final source/installer provenance remains pending.

## Implementation under verification

| Finding or product gap | Implemented behavior | Verification boundary |
| --- | --- | --- |
| An opaque saved-HTML preview could not use ordinary browser localStorage reliably. | A trusted bootstrap hydrates a result-scoped Storage-compatible map before artifact scripts run. The trusted Office parent performs authenticated revisioned persistence; the frame receives no Office credentials. | API/SQLite and component regressions plus the ongoing actual desktop scenario. This is not full browser filesystem/database support. |
| Preview writes, feedback refreshes, document reloads and source edits could discard or mislabel data. | Saving is acknowledged only for the corresponding document/sequence/source. Metadata-only edits retain the preview; changed HTML requires explicit replacement when local state needs recovery. Conflicts preserve the local copy and current server value for a deliberate choice. | Controlled stale/delayed/lost-ack cases are distinct from real persistence checks. Final root-selection and source-generation checks are still being added. |
| An old frame could try to save against changed code, including an A→B→A source change. | Storage is bound to an exact source hash and monotonic source generation. Source changes reset the new artifact's visible saved data and reject stale capabilities, without silently replaying data from an old generation. | Backend source/revision guards and controlled browser cases. The old copy can be exported for recovery; automatic data migration between different HTML versions is not provided. |
| Preview runtime errors could be hidden inside the iframe. | Runtime exceptions, unhandled rejections, blocked resources and storage failures are surfaced in the trusted Results review surface. | Deliberate authored-fixture failures are not AI-generation failures. Absence of an exception is not proof that business logic is correct. |
| Artifact navigation could attempt to reach the control panel, another origin or a privileged OS browser launch. | Native host controls track saved-preview frame identity and descendants across navigation/process changes. Untrusted frame navigation/redirects/popups are denied; trusted Office website links and result downloads have separate paths. | The isolated Electron proof uses intercepted local destinations and an OS-open mock. It is not a public-site deployment/browser-compatibility test. |
| Closing the desktop during generation could block the main process in a synchronous native dialog. | Close/quit events share one asynchronous decision and one shutdown. Main timers, authenticated HTTP handling and renderer evaluation remain responsive while an exit decision is pending. | The native proof used an owned test cancellation of the real dialog as Keep working. Full current-app/window-close acceptance is separate. |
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

Two initial failures must stay distinct in the final record:

- The first task-board response contained malformed model-generated source. It
  failed artifact review; a completed model response was not counted as a working
  task board. Final corrected-source acceptance and its evidence are still pending
  in this draft.
- An initial Inventory generation was interrupted by the QA harness attempting
  to close the desktop while inference was still active. The synchronous exit
  path stalled the app. That attempt cannot establish Inventory product quality.
  The asynchronous exit controller and a harness deadline longer than the normal
  provider job limit address the test interruption; a fresh successful real-model
  Inventory run must still be recorded separately.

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
navigation and browser-unload guards help prevent accidental loss, but the full
current desktop native-close interaction remains an acceptance item until its
own actual-app checks finish.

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
credentials and temporary signed download URLs. Final delivery/source hashes and
verified installer links remain pending in this draft.

## Follow-up candidate: format, revision and Windows startup

The next candidate uses a shared HTML selector in Results, the preview API and
revision prompts. One unambiguous complete HTML fence may have ordinary prose
before or after it; competing fences/documents remain source rather than being
chosen arbitrarily. Stored output, run provenance and the source-bound storage
hash remain exact. This improves preview recognition, not the generated business
logic. A 7b response with retained logic defects is still rejected.

Revision prompts now place bounded source/feedback references first and the exact
current owner request last. HTML requests ask for one complete document without
echoed references. Script/report formatting stays flexible. Source and feedback
limits remain unchanged and fixed prompt overhead is smaller. The helper/API/web/
revision target passed 78 tests, with types and lint, before the full next check.

The exact first installer succeeded on the second Windows runner in 45.6 seconds
with exit zero, the expected shortcut/native versions and matching SHA-256. Five
installed suites passed (7 + 114 + 18 + 12 + 14 assertions). The workflow recovery
scenario then timed out during a single 30-second post-crash Electron launch.
It observed a genuinely starting task and verified stopping the owned tree, but
that attempt does not establish successful recovery. The original installer
timeout cause remains unknown; the second install did not exceed 180 seconds.

The next Windows acceptance attempt adds one 90-second post-crash startup budget,
a private copied-database integrity/migration/job-state probe with original file
hashes unchanged, and an owned native-window observer. Initial/normal startup
limits remain 30 seconds. No automatic startup retry or data reseeding is added.
The fresh-profile preview fixture can run independently after successful install
even if another suite fails; the overall workflow and release gate still fail
when any required suite fails. These diagnostics are not yet recovery acceptance.
