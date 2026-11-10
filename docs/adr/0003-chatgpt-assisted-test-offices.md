# ADR 0003: foreground ChatGPT-assisted test offices

The owner requested testing the website with the model in the current conversation,
for tests only. A ChatGPT session is not a provider API credential. The Site exposes
a small authenticated MCP tool set so an active conversation can read a test
worker's context and submit its actual model-generated response.

## Isolation and execution

- Tools create new, owner-scoped test offices with Manager, Builder and Tester.
  Existing offices cannot be converted. The immutable test marker is persisted in
  D1; normal provider calls and provider connection binding are disabled there.
- The execution source is `chatgpt_assisted_test`. Exact model identity is not
  verified and is stored as null. No fake provider connection or provider run is
  created. External reply records are separate from normal provider history.
- Reading context exposes only the selected worker's conversation and explicitly
  shared office context. Manager snapshots expose operational summaries, not other
  workers' private replies. Other offices are excluded.
- Claiming a task freezes its current context and leases it for ten minutes. A
  hashed lease proof, idempotent submission and transactional state changes bind
  the returned response to the claim. Expired or terminal claims cannot complete
  again. Core edits are blocked while an external claim is active.
- MCP can prepare approval proposals but cannot decide them. The owner reviews
  and approves concrete proposals in the website. Approval-required claims require
  a current, unconsumed approval. Tasks explicitly created without an approval
  requirement do not ask for one.
- Completed outputs may be explicitly adopted into Results with their source
  attribution. Feedback and acceptance remain ordinary owner decisions. Closing a
  test office preserves its history and prevents new external work.

## Authentication and connection

Sites authenticates `/mcp` callers and injects a Site-scoped user identity. Each tool
also checks owner and test-office membership. Discovery schemas contain no office
data. Never forge visitor identity or reuse a Sites service token as an owner.

The hosting manifest advertises MCP. Publishing provisions the Site's private
plugin. Native tool availability and a successful authenticated read are required
before reporting that the chat is connected. If needed, the owner installs or
connects this exact plugin through the native plugin UI.

## Limits and verification

This is foreground assisted testing while the conversation is active. It is not a
background scheduler, subscription OAuth integration or an always-on model service.
The shared delivery policy asks every worker to check, repair and retest within its
available capabilities, and to report real blockers and execution evidence. It adds
no executor or autonomous retry service. Updating this server-side policy changes
the task context hash; old approvals must be refreshed and decided again.
Real responses must be generated from the claimed context; fixtures in automated
tests do not demonstrate live inference. SQL/migration, MCP boundary, integration
and component-render tests verify the implementation. A successful native tool call
and saved live response are separate evidence; browser interaction and visual QA
must also be reported separately.
