# Windows agent wrapper

Reserved for the Windows service host and platform inventory adapter. This foundation has no runnable agent, installer or registered Windows service. See [installation roadmap](../../docs/agent-installation.md).

The implementation must use the shared runtime contracts, protected service credentials, least-privilege service identity and HTTPS with certificate verification. Do not add unrestricted remote shell commands.
