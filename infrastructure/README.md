# Infrastructure foundation

`compose.dev.yml` runs a persistent local PostgreSQL 17 instance on loopback only.
It is development infrastructure, not a production deployment. `db:down` retains its
volume. Initial startup also creates `amp_test` for isolated schema integration tests.
If the volume predates this initialization script, create the test database manually.

Production design and deployment gates: [cloud deployment](../docs/cloud-deployment.md).
No production resource, public endpoint, or paid service is provisioned by this phase.
