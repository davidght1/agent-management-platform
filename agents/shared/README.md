# Shared runtime foundation

This package defines transport and handler interfaces only. It does not run a polling loop, enroll a machine, execute commands or install a service yet. Production runtime behavior belongs to the next implementation phase.

The first transport will use HTTPS REST and bounded polling. Installation-scoped credentials will be injected into the transport privately and excluded from request bodies and logs. WebSocket can implement the same interface later.

Command delivery is at least once. Handlers need durable idempotency records before side effects, lease-aware result reporting using command ID, attempt number and opaque lease ID, cancellation and bounded retries. Disabling workload execution must preserve the management channel so an installation can receive enable/configuration updates.

Configuration stores secret references. A future secret-manager adapter will resolve only references explicitly allowed for the installation. Never log resolved values or arbitrary handler output.
