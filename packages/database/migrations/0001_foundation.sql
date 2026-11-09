-- PostgreSQL 17. No application credentials, real secret values or production data.
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  oidc_issuer text NOT NULL,
  oidc_subject text NOT NULL,
  display_name text NOT NULL,
  email text,
  disabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (oidc_issuer, oidc_subject)
);

CREATE TABLE roles (
  key text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_-]{0,63}$'),
  description text NOT NULL
);
INSERT INTO roles (key, description) VALUES
  ('admin', 'Manage users, agents, machines, configuration and commands'),
  ('viewer', 'Read authorized inventory, status and sanitized logs');

CREATE TABLE user_roles (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_key text NOT NULL REFERENCES roles(key),
  PRIMARY KEY (user_id, role_key)
);

CREATE TABLE user_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_digest bytea NOT NULL UNIQUE CHECK (octet_length(token_digest) = 32),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  revoked_at timestamptz CHECK (revoked_at >= created_at)
);
CREATE INDEX user_sessions_user_idx ON user_sessions(user_id);
CREATE INDEX user_sessions_expiry_idx ON user_sessions(expires_at);

CREATE TABLE agent_types (
  key text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9._-]{0,127}$'),
  display_name text NOT NULL,
  manifest_version integer NOT NULL DEFAULT 1 CHECK (manifest_version > 0),
  supported_platforms text[] NOT NULL CHECK (
    cardinality(supported_platforms) > 0 AND supported_platforms <@ ARRAY['windows', 'linux']::text[]
  ),
  configuration_schema jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(configuration_schema) = 'object'),
  command_schemas jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(command_schemas) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  type_key text NOT NULL REFERENCES agent_types(key),
  instructions text NOT NULL DEFAULT '',
  enabled boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agents_type_idx ON agents(type_key);

CREATE TABLE agent_configurations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  type_version text NOT NULL DEFAULT 'unversioned' CHECK (length(type_version) BETWEEN 1 AND 80),
  instructions text NOT NULL DEFAULT '',
  configuration jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(configuration) = 'object'),
  -- Values are secret-manager references, never resolved secret values.
  secret_references jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(secret_references) = 'object'),
  schedule jsonb CHECK (schedule IS NULL OR jsonb_typeof(schedule) = 'object'),
  created_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (agent_id, revision),
  UNIQUE (agent_id, id)
);

-- Version history is append-only. Deletion remains available for explicit retention/agent deletion.
CREATE FUNCTION prevent_configuration_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Agent configuration revisions are immutable; insert a new revision';
END;
$$;
CREATE TRIGGER agent_configuration_immutable BEFORE UPDATE ON agent_configurations
  FOR EACH ROW EXECUTE FUNCTION prevent_configuration_update();

CREATE TABLE machines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  computer_name text NOT NULL,
  platform text NOT NULL CHECK (platform IN ('windows', 'linux')),
  operating_system text NOT NULL,
  os_version text NOT NULL DEFAULT '',
  architecture text NOT NULL DEFAULT '',
  reported_ip inet,
  ip_addresses inet[] NOT NULL DEFAULT '{}',
  tags text[] NOT NULL DEFAULT '{}',
  groups text[] NOT NULL DEFAULT '{}',
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX machines_name_idx ON machines(computer_name);
CREATE INDEX machines_tags_idx ON machines USING gin(tags);

CREATE TABLE agent_installations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id),
  machine_id uuid NOT NULL REFERENCES machines(id),
  desired_configuration_id uuid,
  applied_configuration_revision integer CHECK (applied_configuration_revision > 0),
  enabled boolean NOT NULL DEFAULT true,
  runtime_status text NOT NULL DEFAULT 'starting' CHECK (runtime_status IN ('starting', 'healthy', 'error', 'stopped')),
  runtime_version text NOT NULL DEFAULT 'unknown',
  type_version text NOT NULL DEFAULT 'unknown',
  last_heartbeat_at timestamptz,
  last_activity_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (agent_id, machine_id),
  UNIQUE (agent_id, id),
  UNIQUE (machine_id, id),
  FOREIGN KEY (agent_id, desired_configuration_id) REFERENCES agent_configurations(agent_id, id),
  FOREIGN KEY (agent_id, applied_configuration_revision) REFERENCES agent_configurations(agent_id, revision)
);
CREATE INDEX agent_installations_machine_idx ON agent_installations(machine_id);
CREATE INDEX agent_installations_heartbeat_idx ON agent_installations(last_heartbeat_at);

CREATE TABLE agent_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  installation_id uuid NOT NULL REFERENCES agent_installations(id) ON DELETE CASCADE,
  token_digest bytea NOT NULL UNIQUE CHECK (octet_length(token_digest) = 32),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  revoked_at timestamptz CHECK (revoked_at >= created_at),
  last_used_at timestamptz
);
CREATE INDEX agent_credentials_installation_idx ON agent_credentials(installation_id);
CREATE INDEX agent_credentials_expiry_idx ON agent_credentials(expires_at);

CREATE TABLE enrollment_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id),
  machine_id uuid REFERENCES machines(id),
  token_digest bytea NOT NULL UNIQUE CHECK (octet_length(token_digest) = 32),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  used_at timestamptz CHECK (used_at >= created_at AND used_at < expires_at),
  revoked_at timestamptz CHECK (revoked_at >= created_at),
  consumed_installation_id uuid,
  CHECK ((used_at IS NULL) = (consumed_installation_id IS NULL)),
  FOREIGN KEY (agent_id, consumed_installation_id) REFERENCES agent_installations(agent_id, id),
  FOREIGN KEY (machine_id, consumed_installation_id) REFERENCES agent_installations(machine_id, id)
);
CREATE INDEX enrollment_tokens_expiry_idx ON enrollment_tokens(expires_at);

CREATE TABLE heartbeats (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  installation_id uuid NOT NULL REFERENCES agent_installations(id),
  received_at timestamptz NOT NULL DEFAULT now(),
  reported_at timestamptz,
  runtime_status text NOT NULL CHECK (runtime_status IN ('starting', 'healthy', 'error', 'stopped')),
  runtime_version text NOT NULL,
  machine_information jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(machine_information) = 'object')
);
CREATE INDEX heartbeats_installation_time_idx ON heartbeats(installation_id, received_at DESC);
CREATE INDEX heartbeats_received_idx ON heartbeats(received_at);

CREATE TABLE logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  installation_id uuid NOT NULL REFERENCES agent_installations(id),
  event_id uuid NOT NULL,
  severity text NOT NULL CHECK (severity IN ('debug', 'info', 'warn', 'error', 'fatal')),
  event_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  message text NOT NULL CHECK (octet_length(message) <= 16384),
  metadata jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
  CHECK (octet_length(metadata::text) <= 65536),
  UNIQUE (installation_id, event_id)
);
CREATE INDEX logs_installation_time_idx ON logs(installation_id, received_at DESC);
CREATE INDEX logs_severity_time_idx ON logs(severity, received_at DESC);
CREATE INDEX logs_received_idx ON logs(received_at);
CREATE INDEX logs_search_idx ON logs USING gin(to_tsvector('simple', message));

CREATE TABLE commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  installation_id uuid NOT NULL REFERENCES agent_installations(id),
  command_type text NOT NULL CHECK (command_type ~ '^[a-z][a-z0-9._-]{0,127}$'),
  payload jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(payload) = 'object'),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'leased', 'running', 'succeeded', 'failed', 'cancelled', 'expired')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 100),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  not_before timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  started_at timestamptz CHECK (started_at >= created_at),
  finished_at timestamptz CHECK (finished_at >= created_at),
  CHECK (attempt_count <= max_attempts),
  CHECK ((status IN ('succeeded', 'failed', 'cancelled', 'expired')) = (finished_at IS NOT NULL)),
  CHECK (status <> 'running' OR started_at IS NOT NULL),
  CHECK (started_at IS NULL OR finished_at IS NULL OR finished_at >= started_at),
  UNIQUE (installation_id, idempotency_key)
);
CREATE INDEX commands_installation_created_idx ON commands(installation_id, created_at DESC);
CREATE INDEX commands_pending_idx ON commands(installation_id, not_before, created_at) WHERE status = 'queued';

CREATE TABLE command_attempts (
  command_id uuid NOT NULL REFERENCES commands(id) ON DELETE CASCADE,
  attempt_number integer NOT NULL CHECK (attempt_number > 0),
  lease_id uuid NOT NULL DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'leased' CHECK (status IN ('leased', 'running', 'succeeded', 'failed', 'expired')),
  leased_at timestamptz NOT NULL DEFAULT now(),
  lease_expires_at timestamptz NOT NULL CHECK (lease_expires_at > leased_at),
  started_at timestamptz CHECK (started_at >= leased_at),
  finished_at timestamptz CHECK (finished_at >= leased_at),
  CHECK ((status IN ('succeeded', 'failed', 'expired')) = (finished_at IS NOT NULL)),
  CHECK (status <> 'running' OR started_at IS NOT NULL),
  PRIMARY KEY (command_id, attempt_number),
  UNIQUE (command_id, attempt_number, lease_id)
);
CREATE UNIQUE INDEX command_attempts_active_idx ON command_attempts(command_id) WHERE status IN ('leased', 'running');
CREATE INDEX command_attempts_lease_expiry_idx ON command_attempts(lease_expires_at) WHERE status IN ('leased', 'running');

CREATE TABLE command_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  command_id uuid NOT NULL,
  attempt_number integer NOT NULL,
  lease_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('succeeded', 'failed')),
  received_at timestamptz NOT NULL DEFAULT now(),
  result jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(result) = 'object'),
  error text,
  CHECK ((status = 'failed') = (error IS NOT NULL)),
  CHECK (error IS NULL OR length(error) BETWEEN 1 AND 16384),
  CHECK (octet_length(result::text) <= 65536),
  UNIQUE (command_id, attempt_number),
  FOREIGN KEY (command_id, attempt_number, lease_id) REFERENCES command_attempts(command_id, attempt_number, lease_id)
);

CREATE TABLE audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_kind text NOT NULL CHECK (actor_kind IN ('user', 'agent', 'system')),
  actor_user_id uuid REFERENCES users(id),
  actor_installation_id uuid REFERENCES agent_installations(id),
  action text NOT NULL,
  target_type text NOT NULL,
  target_id uuid,
  received_at timestamptz NOT NULL DEFAULT now(),
  metadata jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
  CHECK (
    (actor_kind = 'user' AND actor_user_id IS NOT NULL AND actor_installation_id IS NULL) OR
    (actor_kind = 'agent' AND actor_installation_id IS NOT NULL AND actor_user_id IS NULL) OR
    (actor_kind = 'system' AND actor_user_id IS NULL AND actor_installation_id IS NULL)
  )
);
CREATE INDEX audit_events_time_idx ON audit_events(received_at DESC);
CREATE INDEX audit_events_target_idx ON audit_events(target_type, target_id, received_at DESC);
