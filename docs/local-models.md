# Local model library and maintenance

Agent Office includes an offline catalog of **30 local model tags** and three
starting packs. Open **Settings → AI Integration → Free local model library** to browse models,
compare download size and suggested RAM, and choose a download. Browsing the
catalog works even when Ollama is missing or stopped.

The catalog is bundled metadata. Ollama and model weights are separate downloads;
neither is embedded in the Agent Office installer. The v0.5 source adds an explicit
managed-engine setup and automatic maintenance of selected installed tags. Its
delivery/acceptance status is recorded in [desktop validation](desktop-validation.md);
the historical v0.4 installer does not contain this new maintenance behavior.
Once weights are installed, local inference does not require a provider account
or API key. Internet access is needed for downloads and update checks, and the
computer supplies the memory, storage and compute.

## Desktop 0.8.0 build tools

Ordinary Ollama conversations retain text-only behavior. An explicit desktop
**Tasks → Build & verify** workflow can attach approved workspace file tools and
isolated standalone-HTML browser checks when the actual installed model reports
`tools` and `completion`. This adds neither arbitrary shell execution nor a
cross-provider orchestrator. Model quality and actual output remain separate from
adapter support. See the [workflow guide](local-build-workflows.he.md) and
[verification report](desktop-e2e-v0.8.0.md).

## Ollama engine setup

On Windows x64/arm64, use the managed-engine setup button in AI Integration to
download the official portable Ollama archive. The initial download is roughly
1.6 GB, depending on the release and architecture, and is separate from model
weights. Setup is explicit; launching a fresh Office installation does not silently
download that runtime or a starter pack.

The managed engine binds a private loopback port and runs as an app-owned child
process with Ollama cloud access disabled. Versioned engine files are separate
from its persistent model store, so switching engine versions does not replace
downloaded weights. Archives are verified against the official release SHA-256
before use. A failed runtime update retains the previous verified version.

An existing [official Ollama installation](https://ollama.com/download) on port
11434 remains supported, including platforms without managed-engine setup. Agent
Office does not automatically upgrade that external installation, launch Ollama's
global installer or stop unrelated processes. Update an external engine through
its own supported installation route.

## Choosing and using a model

1. Open Settings → AI Integration. Set up/start the managed engine on supported
   Windows computers, or confirm that your external local Ollama is running.
2. Browse the library. Search by family or use, filter by download size, or use the
   RAM-estimate filter. Open **Details** for source, licence, manifest reference and
   any listed minimum Ollama version.
3. Choose **Download model** or a starting pack. Review the displayed size and
   model names before starting.
4. Wait for completion, then refresh local status. Connect Ollama and select an
   actually installed model in the worker's settings.
5. Try a small task and inspect its response. Model size, a completed download and
   a successful chat response do not establish that generated software works.

The worker selector comes from the running local service, independently of the
bundled catalog. Discovery checks real model metadata for text-generation
capability; embedding-only, unsupported and remote/cloud models are excluded.
The model is checked again before inference. A catalog entry alone never marks a
model installed or a connection ready.

The library can show that weights are physically installed even when their chat
metadata is unverified or incompatible. An installed badge does not add such a
model to the worker selector: only verified local text-generation models belong
there. Refresh after resolving the Ollama version or metadata issue.

Ordinary Ollama chat sends text and does not execute tools. Explicit
**Tasks → Build & verify** can attach `list_files`, `read_file`, `write_file` and
`check_html` to a compatible local model within its worker directory, with the
displayed one-time approvals. There is no shell/npm, Git checkout or execution
on a target machine in this lane. Upstream vision/audio capabilities do not
enable image/audio inputs in Office.

## Starting packs

These are initial download totals from the reviewed metadata. Already installed
tags are omitted when the app queues a pack; shared layers can also reduce actual
network transfer. Sizes use decimal GB.

| Pack | Exact model tags | Initial download | Suggested system RAM |
| --- | --- | --- | --- |
| Small | `qwen3.5:2b-q4_K_M`, `qwen2.5-coder:1.5b` | About 2.9 GB | 8 GB |
| Balanced | `qwen3.5:4b-q4_K_M`, `phi4-mini:3.8b-q4_K_M` | About 5.8 GB | 16 GB |
| Powerful | `qwen3.5:9b-q4_K_M`, `qwen2.5-coder:14b`, `phi4-mini:3.8b-q4_K_M` | About 18 GB | 24 GB |

RAM guidance assumes **one loaded model at a time**, roughly 4K–8K context, and
room for the operating system and application. It is a recommendation rather
than a measured minimum or speed guarantee. Larger context, several loaded
models, parallel workers and other applications need more memory. Download bytes
and RAM requirements measure different things; parameter count alone does not
predict either, because tags can use different quantization or precision.

The app reports actual system RAM and available CPU parallelism. Its optional
free-disk reading applies only to the **volume holding Agent Office's app data**.
An external Ollama installation may store weights on another volume, including a
custom `OLLAMA_MODELS` location. The app does not inspect that external setting or
detect GPU/VRAM capacity. Check
Ollama's storage location and hardware requirements before a large download; the
app-data disk estimate is advisory and does not block installation.

## Downloads and cancellation

Both individual downloads and packs use one sequential queue. A batch accepts
one to eight distinct tags, with at most eight downloads queued or active across
the application. Only one downloads at a time. Repeating a request for a tag
already queued or downloading reuses that download rather than starting a second
transfer.

The queue displays Queued, Downloading, Completed, Failed or Cancelled, with
progress from Ollama. Cancel stops an active transfer or removes a queued item.
It preserves installed weights and resumable partial blobs; it does not uninstall
a model. Use Ollama's own model management to remove weights. Closing Agent Office
stops its downloads. Choose an interrupted first download again to retry, allowing
Ollama to reuse any available partial data; tracked installed models can also be
retried by a later enabled maintenance cycle.

## Automatic maintenance

The owner authorized maintenance of selected installed tags. **Automatic checks**,
**managed runtime updates** and **tracked model updates** default to enabled; the
tracked-model list starts empty. A download of a reviewed library tag selects that
exact tag for tracking. You can also explicitly track a reviewed tag already
installed locally. A model present on the computer is not automatically enrolled
just because discovery found it. Change the policies and tracked tags in Settings;
preferences survive restart and cancellation.

While Agent Office is open, maintenance checks run at startup and hourly. Failed
checks retry with backoff from 15 minutes up to six hours. Idle work is considered
every minute. Runtime updates apply only to an already installed managed engine;
this policy never triggers the initial engine setup. Updates wait
for active jobs/downloads to finish and for Ollama to report no loaded models.
An external engine is checked as external and is never automatically replaced.

Failed runtime installations also persist a 15-minute to six-hour retry backoff,
so a failed archive does not download again every minute. An explicit retry can
start sooner. Cancelling an existing managed update pauses its next automatic
attempt for one hour; turning off its automatic-update setting pauses it indefinitely.
The existing healthy engine remains available while that update waits.

For each tracked tag, the check reads the exact public registry manifest and
computes its SHA-256 from the returned bytes, then compares it with the installed
digest. Before updating, it also verifies the referenced config digest and confirms
local model layers rather than a remote/cloud model. A manifest/config mismatch,
unavailable registry, failed local discovery or unverified response stays **unknown**
or **failed**, rather than being presented as current. A tracked tag that is no
longer installed is not silently downloaded again.

Automatic updates also require the reviewed licence-layer digests to remain the
same. If upstream terms change, maintenance pauses that update for review; the
normal explicit library download remains available after checking the model's
current source and terms.

Available updates use the existing cancellable, sequential pull queue. Automatic
maintenance follows the same exact tag: it does not select a new family, substitute
a larger weight variant or download a newly added catalog entry. The bundled catalog
is a reviewed snapshot, not a live feed of every model published upstream. Tags can
change upstream; its recorded manifest references describe the reviewed metadata
rather than pinning all future pulls. Actual transfer outcomes and discovery still
determine installation and worker availability.

Checking for an update does not itself download model weights. Downloads use network
bandwidth and disk even though local inference has no provider token charge. Cancel
an active model download without deleting installed weights; disable automatic model
updates if you do not want a later maintenance cycle to retry an available update.

“Current” means a successful comparison at the displayed check time. No updater
can promise instant latest state when the computer is offline, the app is closed
or an update is waiting for idle time. Agent Office application updates are separate:
use the private GitHub source or installer artifact manually. This maintenance
policy does not make the desktop application update itself.

## Ollama version requirements

Use a current managed engine or official external Ollama installation. Some catalog
sources specify the following minimum versions; the model's Details shows its recorded requirement.
An entry without a recorded minimum is not a promise of compatibility with old
Ollama versions.

| Catalog tags | Recorded minimum Ollama version |
| --- | --- |
| `qwen3.5:0.8b`, `qwen3.5:2b-q4_K_M`, `qwen3.5:4b-q4_K_M`, `qwen3.5:9b-q4_K_M` | 0.30.0 |
| `qwen3.8:27b-q4_K_M` | 0.32.12 |
| `gemma4:e2b-it-q4_K_M`, `gemma4:e4b-it-q4_K_M` | 0.30.9 |
| `gemma3:4b-it-q4_K_M` | 0.30.0 |

If a downloaded model does not appear in the worker selector, check the running
Ollama version, model compatibility and local text-generation capability, then
refresh. Updating Ollama is separate from pulling model weights.

## Metadata verification, licences and limits

The 30 tags were reviewed against official public Ollama registry manifests,
small configs and licence blobs on **2026-11-11**. Download totals sum the config
and model layers. Each reviewed entry had local model weights and no remote host
or remote model in its registry config. This verification downloaded metadata,
**not all 30 sets of weights**, and did not benchmark or run inference on all 30
models. Actual live local inference recorded separately used `qwen3:0.6b`;
see [desktop validation](desktop-validation.md).

The canonical tags, exact reviewed byte counts, RAM guidance, source/licence
links and digest references are in
[`local-models.ts`](../packages/office-contracts/src/local-models.ts). The
[metadata review record](qa/local-model-catalog-2026-11-11.json) documents the
scope and exclusions. The catalog includes general, coding, reasoning and
multilingual options; these categories do not establish task quality or Hebrew
accuracy. Phi-4-mini's upstream model card explicitly lists Hebrew, while that
does not prove its answers on a user's tasks.

Open each model's licence details before choosing it for a project:

- **Apache-2.0:** retain applicable licence, attribution and NOTICE obligations.
- **MIT:** retain the copyright and licence notice. The listed DeepSeek Qwen-based
  distillations also carry applicable Apache-2.0 base-model notices.
- **Gemma custom terms:** `gemma3:4b-it-q4_K_M` uses Gemma terms and the prohibited-use
  policy, with redistribution/notice obligations. It is not an Apache/MIT model.
  The listed Gemma 4 tags have their own reviewed Apache-2.0 licence links.

Licences are tag-specific. For example, `qwen2.5-coder:3b` was excluded because its
research licence needs separate permission for commercial use. Free local
execution is not a blanket commercial-use permission for every upstream model.

## Desktop, cloud and provider boundaries

The library, maintenance, local hardware readings and Ollama queue run in the
desktop app on this computer. The hosted Site cannot use its own localhost to reach the user's
Ollama, and these desktop routes are absent there. Local offices, model weights
and downloads do not automatically synchronize through Git, another desktop or
the hosted D1 database.

These features do not change the Claude subscription gate: this product has no
prior Anthropic approval to offer Claude.ai subscription login or Agent SDK
inference inside Office. Native CLI login and owner task approval cannot unlock
it. **Open official Claude Code** remains a separate, unmodified standalone tool;
its terminal conversations are not Office runs. Optional Anthropic API use has
separate billing. Codex subscription work uses its own official native sign-in,
with no automatic fallback to paid API billing. See
[ADR 0005](adr/0005-local-desktop-native-runtimes.md) for the full boundaries.
