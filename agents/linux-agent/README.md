# Linux agent wrapper

Reserved for the Linux systemd service host and platform inventory adapter. This foundation has no runnable agent, installer or registered systemd unit. See [installation roadmap](../../docs/agent-installation.md).

The implementation must use the shared runtime contracts, a dedicated unprivileged service account, protected credentials and HTTPS with certificate verification. Do not add unrestricted remote shell commands.
