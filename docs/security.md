# Security notes

> Scope: the original remote-machine security plan remains below. The current office service uses private Sites identity, per-owner/project authorization, encrypted provider connections and approval-bound execution, as described in [ADR 0002](adr/0002-virtual-office-control-plane.md) and the README. Planned OIDC and machine-enrollment mechanisms are separate future integrations.

## Current boundary

This is a development foundation, not a production-ready control plane. Dashboard authentication, authorization, token issuance/rotation, secure secret delivery, runtime services and operational hardening remain implementation work. Do not expose the scaffold publicly or connect it to production machines.

## Human access

Use a maintained OIDC integration and server-managed sessions. Map provider subject identifiers to Users; avoid matching identities only by editable email address. Provision the initial administrator explicitly, then enforce permissions on every management endpoint. Future roles should be additive and deny access by default. Session cookies must be Secure, HttpOnly and appropriately SameSite, with CSRF protection for mutations, session expiry and logout invalidation.

## Installation access

An enrollment token should be cryptographically random, short lived, one use and restricted to the intended registration. Consume it atomically. Issue a distinct installation credential and store only its digest with expiry and revocation metadata. Return the plaintext credential once through TLS and never include it in logs, URLs or ordinary API responses.

Authenticate the installation before processing identifiers or payloads; derive scope from its credential. Support revocation and rotation. Do not share one fleet-wide credential or reuse a dashboard session for a runtime. Disabled installations should keep only the management access required to report health and receive administrative changes.

## Secrets

- Commit example variable names and safe placeholders only. Keep `.env`, local credentials, enrollment tokens, database dumps and private keys out of Git.
- Supply server settings through the deployment platform's environment or secret manager. Do not put credentials into a frontend build variable: frontend bundles are public to their users.
- Store secret references in Agent Configuration records. Resolve values through a secret-manager adapter with least privilege and send only the values explicitly needed by an authorized installation.
- Keep installation credentials in platform-protected storage: restricted service-account permissions on Linux and Windows service-account/credential protections on Windows. Final storage and rotation implementation is a release prerequisite.
- Never embed secrets in command-line arguments or command payload history where process lists, shell history or audit events could expose them.

No real secret is included in phase 1 example configuration. Example development database credentials are local-only defaults and must be replaced for hosted environments.

## Logs, results and errors

Sanitize at the producer, at ingestion and before display/export. Never log Authorization/Cookie headers, tokens, environment dumps, resolved configuration secrets or raw exception objects carrying request state. Use an allowlist for structured metadata and bounded message lengths. Command stdout/stderr must be treated as untrusted and potentially secret-bearing.

Key-name redaction alone cannot reliably remove secret values from arbitrary text. Prefer safe structured event fields and avoid collecting unrestricted output. Audit events should record actor, operation and target without storing secret values. Browser rendering must treat log/configuration content as text to prevent stored script injection.

## Commands and agent types

Registered command types require validated parameters, explicit platform/capability support and scoped authorization. The initial implementation must not provide an unrestricted remote shell. Local handlers should run with the minimum operating-system privileges needed for their function.

Use leases, deadlines and idempotency for retries. An expired command must not execute later merely because a machine reconnects. Remote agent updates require trusted artifacts and integrity verification; restart/update operations need recovery behavior and an audit trail.

## Infrastructure and data

Terminate HTTPS at a configured ingress and verify certificates in remote agents. Keep PostgreSQL private to the application network. The development Compose database binds to loopback only and is not a production topology. Use separate database identities for runtime queries and privileged migrations when deploying.

Before production, define retention, backups, restore drills, monitoring, dependency updates, rate limits, request size limits and incident response. Self-reported machine data is untrusted. Server receive time determines freshness; do not trust a remote clock for authentication expiry or command leases.

## Reporting a suspected leak

Revoke the affected credential, restrict access and rotate dependent secrets. Removing a file in a later commit does not remove it from Git history or logs. Follow the owning account's incident procedure, and avoid copying secret values into tickets or chat.
