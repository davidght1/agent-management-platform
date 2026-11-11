# ADR 0004: subscription-first model connections

Date: 2026-11-11

Status: Accepted product direction; the subscription and local-runner adapters are
not implemented or connected. Existing API adapters remain available explicitly.

## User requirement

The Office should be the user's everyday interface to their existing ChatGPT/Codex
and Claude Code subscriptions, alongside free local models. A paid provider API key
must not be the mandatory way to use the product. Signing in to the Office remains
distinct from authorizing model usage. Do not silently fall back to API billing.

## Supported connection routes

| Mode | Implementation route | Prerequisite |
| --- | --- | --- |
| ChatGPT plan / Codex | Approved OpenAI plan-sharing OAuth client; supported Responses inference or the documented Codex app-server plan provider | Hosted/private client eligibility and registration, eligible user plan, explicit usage consent |
| Claude Code subscription | Unmodified official Claude Code on an isolated private runner, with the user's native Anthropic sign-in | Persistent runner, eligible subscription and actual CLI authentication |
| Local model | Ollama on a private runner, with local model discovery and chat | Adequate compute and storage; suitable model licence |
| Provider API | Existing explicit API connection | Provider credential and its own billing/credits |

No mode is Connected until its real authentication, entitlement and one inference
have been verified. Display the route actually used, usage-limit errors and runner
availability. Do not manufacture an authenticated connection or promise extra
subscription allowance. Free local inference still uses compute and storage.

## OpenAI hosted-client boundary

The hosted Office is private; neither its private repository nor its existing
Sites identity client establishes plan-sharing approval. Current official guidance
limits the hosted/private integration to eligible registered clients. Preserve the
private repository; publishing source is not an authorized eligibility workaround.
Do not reuse the legacy app-server ChatGPT login as a hosted-service shortcut.

Use the approved client and callback contract when provisioned, with state, nonce,
PKCE, verified ID-token signature/issuer/audience, granted plan-usage scopes and
owner-scoped encrypted tokens. Refresh atomically and handle revocation. Identity
tokens and API credentials must not be substituted for a plan-usage grant.

The documented open-source direct flow instead uses first-time dynamic client
registration and a loopback callback. It is not a drop-in website callback for this
private hosted Office. Its self-hosted-VM procedure does not establish eligibility
for an unrelated hosted client.

Plan-authorized inference uses its own request contract, including streaming
Responses with `store:false`, account-specific models and retained input history.
It cannot be implemented by swapping a token into the existing Managed Agents
API adapter. Native Codex tooling needs the documented runtime configuration and
a process host in addition to inference authorization.

## Claude Code and local execution

Let the user authenticate in the official Claude Code runtime. Do not collect
Claude.ai passwords, scrape browser sessions or build an Office-owned subscription
credential intermediary. Persist the CLI's private per-user configuration and
separate each office's work directory. Explicit API/provider environment overrides
must not cause accidental paid fallback. Verify native auth status and actual
session outcomes before displaying success.

For Ollama, keep its unauthenticated local API on loopback/private networking;
do not expose it publicly as a connection shortcut. Local-only configuration must
exclude cloud model routes. The cloud website's localhost is not the user's PC.

The Sites control plane is a Cloudflare Worker and cannot host these CLI processes
or a local inference model. The runner must have persistent storage and its own
lifecycle, independent of this chat and disposable development workspaces.

## Implementation acceptance

1. Obtain the hosted OpenAI client's eligible registration and exact authorization
   contract; absence is a configuration blocker, not an API-key requirement.
2. Select a durable private runner host for Claude Code, Codex tooling where needed,
   and local models. Keep its access owner-scoped and credentials off the browser.
3. Preserve project/worker isolation, context-bound human approvals, session IDs,
   cancellation, idempotency and actual outcome evidence across every adapter.
4. Verify each route live and distinguish subscription limits, local resources and
   API charges. Model managers and repair loops share the same underlying limits.
5. Present usable artifacts and verification evidence in Results. Do not label
   an API model call as a subscription-authenticated coding runtime.

## Official sources reviewed

- [OpenAI integration availability](https://developers.openai.com/siwc/quickstart)
- [Request a client ID](https://developers.openai.com/siwc/request-client-id)
- [Using a ChatGPT plan in other apps](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites)
- [Open-source registration](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)
- [Plan inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)
- [Codex plan provider](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server)
- [Self-hosted VM guidance](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms)
- [Claude Code authentication](https://code.claude.com/docs/en/authentication)
- [Claude Code hosting and authentication boundaries](https://code.claude.com/docs/en/legal-and-compliance)
- [Ollama local authentication](https://docs.ollama.com/api/authentication)
- [Ollama local configuration](https://docs.ollama.com/faq)
