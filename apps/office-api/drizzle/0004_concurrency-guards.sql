-- These checks run in the same transaction as the change they protect. They close
-- races between preflight reads and writes from concurrent office requests.
CREATE TRIGGER provider_connections_keep_active_credentials
BEFORE DELETE ON provider_connections
WHEN EXISTS (
  SELECT 1 FROM runs
  WHERE runs.connection_id = OLD.id AND runs.status IN ('starting', 'running')
)
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_CONFLICT_ACTIVE_CONNECTION');
END;
--> statement-breakpoint
CREATE TRIGGER tasks_keep_active_snapshot
BEFORE UPDATE ON tasks
WHEN EXISTS (
  SELECT 1 FROM runs
  WHERE runs.project_id = OLD.project_id AND runs.task_id = OLD.id
    AND runs.status IN ('starting', 'running')
) AND (
  NEW.title IS NOT OLD.title
  OR NEW.description IS NOT OLD.description
  OR NEW.worker_id IS NOT OLD.worker_id
  OR NEW.requires_approval IS NOT OLD.requires_approval
  OR NEW.status <> 'running'
)
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_CONFLICT_ACTIVE_TASK');
END;
--> statement-breakpoint
CREATE TRIGGER projects_keep_active_offices_open
BEFORE UPDATE OF archived ON projects
WHEN NEW.archived = 1 AND EXISTS (
  SELECT 1 FROM runs
  WHERE runs.project_id = OLD.id AND runs.status IN ('starting', 'running')
)
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_CONFLICT_ACTIVE_OFFICE');
END;
--> statement-breakpoint
CREATE TRIGGER runs_require_open_office
BEFORE INSERT ON runs
WHEN EXISTS (
  SELECT 1 FROM projects
  WHERE projects.id = NEW.project_id AND projects.archived = 1
)
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_CONFLICT_ACTIVE_OFFICE');
END;
--> statement-breakpoint
CREATE TRIGGER workers_keep_active_status
BEFORE UPDATE OF status ON workers
WHEN NEW.status = 'idle' AND EXISTS (
  SELECT 1 FROM runs
  WHERE runs.project_id = OLD.project_id AND runs.worker_id = OLD.id
    AND runs.status IN ('starting', 'running')
)
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_CONFLICT_ACTIVE_WORKER');
END;
