# Local model library — desktop v0.4

Agent Office v0.4 includes an offline catalog of **30 local model tags** and three
starting packs. Open **Settings → AI Integration → Free local model library** to browse models,
compare download size and suggested RAM, and choose a download. Browsing the
catalog works even when Ollama is missing or stopped.

The catalog is bundled metadata. Ollama and model weights are separate
installations; the application does not download them automatically. Install and
start [Ollama](https://ollama.com/download), then explicitly download a model or
pack. Once weights are installed, local inference does not require a provider
account or API key. Internet access is still needed for downloads and explicit
updates, and the computer supplies the memory, storage and compute.

## Choosing and using a model

1. Open Settings → AI Integration and confirm that local Ollama is running.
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

This Office adapter sends text messages. Vision, audio or tool features described
by a model's upstream family do not enable image/audio inputs or native tool
execution in this adapter. An Ollama response does not run commands or modify
project files on the computer.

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
Ollama may store weights on another volume, including a custom `OLLAMA_MODELS`
location. The app does not inspect that setting or detect GPU/VRAM capacity. Check
Ollama's storage location and hardware requirements before a large download; the
app-data disk estimate is advisory and does not block installation.

## Downloads, cancellation and updates

Both individual downloads and packs use one sequential queue. A batch accepts
one to eight distinct tags, with at most eight downloads queued or active across
the application. Only one downloads at a time. Repeating a request for a tag
already queued or downloading reuses that download rather than starting a second
transfer.

The queue displays Queued, Downloading, Completed, Failed or Cancelled, with
progress from Ollama. Cancel stops an active transfer or removes a queued item.
It preserves installed weights and resumable partial blobs; it does not uninstall
a model. Use Ollama's own model management to remove weights. Closing Agent Office
stops its downloads; choose the tag again to retry, allowing Ollama to reuse any
available partial data.

There is no unattended model updater. **Check / update** is an explicit pull of
the selected tag. Tags can change upstream: a catalog manifest reference records
what was checked, rather than pinning every later download to that digest. Actual
transfer progress and local discovery determine the current state.

## Ollama version requirements

Use a current official Ollama installation. Some catalog sources specify the
following minimum versions; the model's Details shows its recorded requirement.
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

The library, local hardware readings and Ollama queue run in the desktop app on
this computer. The hosted Site cannot use its own localhost to reach the user's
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
