# ADR 0002 Virtual office control plane

Date: 2026-11-10

Status: Accepted architecture direction. Implementation and deployment verification are tracked separately.

## Context

The initial repository established a PostgreSQL-backed foundation for remote machine agents, installations, heartbeats and commands. The new product direction is an AI project workspace: every Project is an independent virtual Office; Workers are individual AI conversations, and each Office has its own Manager, tasks, memory, files, activity and approvals.

A Worker is therefore not an existing machine Agent Installation. Reusing that installation identity or heartbeat status for a chat worker would couple unrelated runtime and authorization models.

The first hosted website must be available through a private Sites deployment while keeping the user's private GitHub repository canonical. Sites executes Cloudflare Worker modules; it is not a general-purpose process host for local coding-agent CLIs.

## Decisions

### Domain and isolation

Project is the office boundary. Worker, message, task, run, memory, file, activity and approval records belong to exactly one project. Server operations must derive the authenticated owner from trusted Sites identity and verify both ownership and project membership for every referenced object. Client-supplied owner identifiers are not authorization.

Each worker has its own conversation and instructions. Only explicitly shared project memory and assigned task context enter that worker's model request. A Manager may summarize the current project's task and worker state; it must not automatically collect unrelated project data or private worker transcripts.

Approvals identify a concrete proposed action and remain pending until an authorized user decides them. Model output cannot grant its own authorization.

### Hosted storage and API

The virtual office control plane uses Hono on a Cloudflare Worker and D1 as its durable record store. Schema changes are versioned. This is an explicit architecture extension, not an assertion that PostgreSQL data has been migrated or that the existing API is deployed.

The existing PostgreSQL package and Fastify foundation remain a separate remote-machine agent domain. They may later integrate with office workers through authenticated capabilities. They do not own the same office records, and this design does not mirror one office domain across both databases.

Provider credentials supplied through the application's secure connection flow are encrypted with AES-GCM under the runtime secret OFFICE_ENCRYPTION_KEY. Ciphertext storage does not replace ownership checks. Keys, plaintext connection values, authorization headers and raw provider errors must not be serialized into frontend state or routine logs. The user is not asked to paste credentials into a development chat.

### Interface

The React/Vite interface presents a project index followed by a separate office view for the selected project. An original Three.js scene made from primitives provides the office representation. Worker lists, conversations and controls remain usable independently of the 3D canvas and at mobile sizes.

Visual references are [GrokBot virtual office](https://www.youtube.com/watch?v=wzC2r426KWs) and [Rerencangan Hermes 3D demo](https://www.youtube.com/watch?v=GOiEsvm2Ukw), with its [source repository](https://github.com/farizdotid/rerencangan-hermes). The latter was inspected as a visual monitoring reference, not treated as an existing full project-management control plane. No code or assets from the reference are copied.

### Provider capabilities

Provider selection records a connection, model and execution mode. Plain chat calls and managed coding-agent sessions are different capabilities. The initial adapters target actual OpenAI, Anthropic and Gemini chat requests, plus HTTP-managed Codex and Claude agent services where account access permits them. Their availability must be tested and surfaced honestly.

OpenAI's [Agents API](https://developers.openai.com/api/docs/guides/agents-api/overview) provides a managed Codex harness and hosted execution environments. Its [session lifecycle](https://developers.openai.com/api/docs/guides/agents-api/sessions) is asynchronous and supports recovering saved state after a disconnected client. [Claude Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview) similarly provides managed environments and persistent sessions. These HTTP paths can be invoked from a Worker without spawning a local CLI.

CLI and Agent SDK execution remain separate future adapters that require a suitable runner environment. The Cloudflare control plane must not pretend to execute those child processes locally.

Application sign-in is separate from provider inference authorization. [Sign in with ChatGPT](https://developers.openai.com/siwc/quickstart) and its [open-source plan-usage flow](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) are possible future integrations with their own registration and OAuth grants. A Sites identity token does not automatically confer that authorization, and this decision does not claim subscription-based provider login is implemented.

### Run lifecycle and orchestration

Runs retain project and worker scope, selected provider/model, provider session identity where applicable, actual outcome and safe errors. Provider state or received results determine progress. Animation timers and sample text must not create successful runs or simulated assistant responses.

A provider-managed session can continue without an open browser according to that provider's service contract. This does not establish application-level 24/7 cross-vendor orchestration. That capability requires a durable task graph or queue, scheduling or webhooks, idempotency, cancellation, budget handling and recovery. Until implemented and tested, cross-worker planning, delegation proposals and manually initiated work must not be described as autonomous background completion.

### Source and publication

The private GitHub repository remains the canonical source of application code, infrastructure configuration and documentation. The managed Sites source repository is a deployment mirror. Changes must be committed and pushed to GitHub and mapped to the published source/version.

The existing React application is retained rather than replaced with a starter. A custom ESM build embeds frontend assets into the Worker deployment artifact. The tracked hosting manifest identifies the registered Site; deployment success and the returned URL, not the presence of a manifest, establish publication.

The registered Site project is appgprj_6af2da0dcd9c81918c64688404010862. Registration alone is not a completed deployment. The final URL and verification outcome must be recorded after native deployment succeeds.

## Consequences

- The office domain has a clear owner/project boundary, while existing remote-machine functionality remains distinct and available for later integration.
- D1 makes the hosted first slice possible without assuming a managed PostgreSQL credential has been provisioned. PostgreSQL operations and office migrations must stay separately identified in scripts and documentation.
- Provider keys and account entitlements are genuine external prerequisites; missing access must produce an actionable connection state rather than fabricated work.
- A successful model response is not proof that a coding task, Git push or deployment succeeded. Those effects require their own reported evidence and, where needed, explicit approvals.
- The virtual office can be useful for persistent chats, task tracking and management before continuous autonomous orchestration is complete.

## Acceptance evidence required

Verify project and worker CRUD, durable chat and task records, cross-project access rejection, safe credential responses, isolated prompt construction, approval state transitions and real provider error handling. Verify browser interactions at desktop and mobile sizes and publish the private Site through the supported workflow. Report untested live provider paths when credentials or provider access are not configured. Keep these results distinct from architecture decisions.

