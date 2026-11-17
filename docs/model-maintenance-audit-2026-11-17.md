# Model maintenance audit — 2026-11-17

נבדקו המטא־דאטה הרשמי של Ollama, כל 30 התגים שבקטלוג והתנהגות התחזוקה
בקוד. תוקנה לולאה שחידשה הורדת עדכון שנכשלה או בוטלה כבר בדקת ההמתנה
הבאה. כעת נשמרת השהיה לכל תג גם לאחר פתיחה מחדש, ומוצגים מועד הניסיון
הבא ואפשרות לניסיון ידני. בדיקה זו אינה מעידה שכל 30 המודלים הותקנו או
הפיקו מוצרים תקינים.

This records the 0.8.1 source audit. Installer acceptance and genuine product
inference are separate evidence; see [0.8.0 verification](desktop-e2e-v0.8.0.md)
and the [local-model guide](local-models.md).

## Official metadata observations

Only public release metadata, manifests, small configs and the checksum manifest
were fetched. This audit did not download engine archives or model weights,
start a service, read native credentials or change a global installation.

| Observation completed at (UTC) | Result |
| --- | --- |
| `2026-11-17T09:31:15.768423Z` | Official latest stable release: **Ollama 0.40.16**, published `2026-11-09T18:21:19Z`; not a draft or prerelease. The small official checksum manifest also passed its advertised SHA-256 and length checks. |
| `2026-11-17T09:31:48.640646Z` | **30/30** exact registry manifest digests and reviewed licence-layer digest sets matched the bundled **2026-11-11** snapshot. All manifests advertised local model layers; declared config-plus-layer totals matched the catalog. |
| `2026-11-17T09:33:43.662638Z` | **29/30** configs passed both their referenced SHA-256 and declared byte length and contained no remote host/model route. One upstream length inconsistency remained blocked, as detailed below. |

Sources: [official stable release](https://github.com/ollama/ollama/releases/tag/v0.40.16),
[release API](https://api.github.com/repos/ollama/ollama/releases/latest),
[official checksum manifest](https://github.com/ollama/ollama/releases/download/v0.40.16/sha256sum.txt),
and the exact tags/provenance in
[`local-models.ts`](../packages/office-contracts/src/local-models.ts).

For `qwen3-coder:30b-a3b-q4_K_M`, the official
[manifest](https://registry.ollama.ai/v2/library/qwen3-coder/manifests/30b-a3b-q4_K_M)
declares a **539-byte** config. The official
[config blob](https://registry.ollama.ai/v2/library/qwen3-coder/blobs/sha256:24a94682582c6045f4950846fc7711479dcecb478b86759f0306a2ef8484d318)
contains **542 bytes**, with the exact referenced SHA-256
`24a94682582c6045f4950846fc7711479dcecb478b86759f0306a2ef8484d318`.
Matching the hash alone does not satisfy the update gate. A controlled test of
this combination confirms failed/blocked validation and zero weight pulls; this
audit did not install that tag. No integrity check was weakened. The metadata
audit does not classify this tag as fully verified/current.

## Scheduling and negative-case coverage

Startup/hourly checks, minute idle polling, failed metadata-check backoff, runtime
rollback/cancellation, licence changes, remote routes and config/manifest integrity
were included in the **151/151** passing focused baseline tests. After the retry
fix, maintenance/UI tests passed **48/48**, with owned-file lint and desktop/web
TypeScript checks passing. These are controlled protocol/filesystem tests rather
than inference benchmarks or a new installed-app acceptance run.

Failed selected-tag pulls and queue-start failures now persist an automatic retry
delay of **15, 30, 60, 120, 240, then 360 minutes**, capped at six hours.
Cancellation preserves weights and pauses that tag for **one hour**, without
increasing its failure count. Tests cover expiry, restart, independent tags,
malformed persisted state, cancellation before the next status poll, and clearing
failure history after the installed digest is verified current. The UI exposes
`updateRetryAt`/`updateError` and an explicit retry.

Manual retry bypasses the timer while retaining idle/loaded-model checks, exact
installed-tag scope, local config verification and unchanged reviewed licence
digests. Initial engine setup and new tags/packs still require an explicit choice.
Updates never enroll discovered models or switch an Agent's selected model.

## Installation, cost and practical limits

הקטלוג הוא רשימה שנבדקה בתאריך מסוים. בחירת העובד מתבססת על המודלים
המותקנים בפועל בשירות המקומי ועל היכולות שהוא מדווח. הימצאות בקטלוג,
השלמת הורדה או תשובת צ'אט אינן הוכחה לאיכות התוצאה.

The installed-model inventory is separate from the bundled snapshot. Only actual
local text-completion models are offered to workers; discovery marks incomplete
inventories at its **1,000-model / 60-KiB identifier** boundaries. A refresh does
not install weights or override upstream native-provider caches. Offline or failed
update checks remain unknown. Enabled maintenance works while the app is open and
waits for idle time; application/catalog updates use the separate manual delivery
channel. External Ollama installations retain their own update flow.

Local Ollama inference needs no paid provider account or inference API key and
has **no application hourly run quota or provider per-token charge**. The separate
native Codex lane also has no application hourly quota, while its subscription
limits still apply. There is no automatic fallback to a paid provider. Explicit
provider-API connections retain separate billing and the application's 60-run/hour
guard.

Local work uses the computer's RAM, disk, CPU/GPU and electricity. Operational
bounds remain: four active/stopping local runs, one per worker, a default
20-minute run deadline, up to **16,384 context tokens / 30,000 UTF-8 input bytes**
(reduced for smaller model contexts), twelve workspace tool turns, bounded repair
attempts, and at most eight queued/active model downloads processed sequentially.
RAM recommendations are advisory; this audit did not establish GPU capacity,
speed, Hebrew accuracy or output quality for every model.

No result here establishes a universal smartest-model ranking, instant newest
state, unlimited compute or equivalence to every Codex/Claude/Gemini/Grok product.
Reliable acceptance still requires testing the actual generated product against
the user's requirements and preserving unsuccessful outcomes.

Final build-context follow-up: explicit tool builds may request up to 32,768 tokens
and retain up to 60,000 serialized history bytes only when actual model metadata
reports at least that window. Ordinary chat remains 16,384 / 30,000 or the smaller
reported limit. Complete history is retained; additional RAM may be required.
