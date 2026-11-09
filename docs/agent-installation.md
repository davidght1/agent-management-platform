# Agent installation plan

## Phase 1 status

There is currently **no installable agent executable, Windows service, Linux service or production enrollment command**. The `agents` workspaces establish shared interfaces and platform boundaries only. Do not copy the scaffold onto a remote machine expecting it to run monitoring or accept commands.

The procedures below specify the intended installation design and release requirements. Replace them with tested, versioned package instructions when the runtime is implemented.

## Shared installation lifecycle

1. An authorized administrator creates an Agent definition and assigns its registered type and validated configuration.
2. The administrator creates an expiring one-use enrollment token with the intended scope.
3. A trusted, versioned agent package is installed on the target machine. The package must verify the central server's TLS certificate.
4. The runtime exchanges the token for its own installation credential and reports machine identity metadata. The server stores the credential digest, not the plaintext value.
5. The runtime securely persists its credential and stable installation identity, then starts heartbeat, configuration polling and bounded log delivery.
6. The runtime claims supported commands, persists execution identity and safely reports results across reconnects or restarts.

Enrollment tokens and credentials must not be put in shell history, process arguments, service definitions, screenshots or logs. The final installer needs a secure input mechanism and clear rotation/re-enrollment behavior.

## Linux service requirements

- Run under a dedicated service account with minimal filesystem and operating-system privileges.
- Restrict credential/state file access to that account and authorized administrators.
- Provide a tested systemd unit, restart/backoff behavior and graceful shutdown.
- Keep configuration, durable execution state and logs in documented service directories.
- Verify package integrity and provide versioned update/uninstall instructions.

No systemd unit is shipped as a functioning service in phase 1.

## Windows service requirements

- Provide a tested Windows Service wrapper and explicit service identity/permissions.
- Protect credential material using Windows credential protection and restrictive ACLs appropriate to the service account.
- Document service installation, startup recovery, upgrade and removal.
- Persist execution state before restart commands so the service can recover and report completion after startup.
- Verify signed/trusted distribution artifacts before installation or upgrade.

No working Windows installer or service registration is shipped in phase 1.

## Connectivity and operations

Initial agents use outbound HTTPS polling; they do not require inbound firewall access to the managed machine. Configure the approved server URL and any required corporate proxy/CA through supported settings without disabling TLS verification. Poll with jitter and bounded exponential backoff when offline.

An administratively disabled installation should stop assigned work but retain the management channel needed for health and re-enablement. Revoking a credential should block further access. Uninstall should revoke the installation credential, stop its service and remove protected local state according to the organization's retention policy.

Before releasing either platform, test enrollment replay prevention, revoked credentials, disconnection, clock skew, duplicate commands, interrupted restart, bounded queues and log/secret sanitization on the actual operating system.
