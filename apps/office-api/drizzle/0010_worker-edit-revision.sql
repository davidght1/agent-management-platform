-- Add the column in place: rebuilding workers would discard existing custom
-- security triggers and would not preserve desktop-only native runtime values.
ALTER TABLE workers ADD COLUMN edit_revision INTEGER NOT NULL DEFAULT 0
  CONSTRAINT workers_edit_revision_valid CHECK(typeof(edit_revision)='integer' AND edit_revision>=0);
--> statement-breakpoint
-- The trigger's own +1 update is permitted. Other direct writes cannot reset or
-- skip the revision; a conservative direct +1 cannot conceal a stale client.
CREATE TRIGGER workers_keep_edit_revision_monotonic
BEFORE UPDATE OF edit_revision ON workers
WHEN NEW.edit_revision IS NOT OLD.edit_revision
  AND (typeof(NEW.edit_revision)<>'integer' OR NEW.edit_revision<>OLD.edit_revision+1)
BEGIN
  SELECT RAISE(ABORT,'OFFICE_WORKER_REVISION_MONOTONIC');
END;
--> statement-breakpoint
CREATE TRIGGER workers_advance_edit_revision
AFTER UPDATE OF name,role,instructions,connection_id,runtime,model,color,avatar,is_manager,
  job_title,department,reporting_manager_id,workspace,status ON workers
WHEN NEW.name IS NOT OLD.name OR NEW.role IS NOT OLD.role
  OR NEW.instructions IS NOT OLD.instructions OR NEW.connection_id IS NOT OLD.connection_id
  OR NEW.runtime IS NOT OLD.runtime OR NEW.model IS NOT OLD.model
  OR NEW.color IS NOT OLD.color OR NEW.avatar IS NOT OLD.avatar
  OR NEW.is_manager IS NOT OLD.is_manager OR NEW.job_title IS NOT OLD.job_title
  OR NEW.department IS NOT OLD.department OR NEW.reporting_manager_id IS NOT OLD.reporting_manager_id
  OR NEW.workspace IS NOT OLD.workspace
  OR ((NEW.status='paused') IS NOT (OLD.status='paused'))
BEGIN
  UPDATE workers SET edit_revision=OLD.edit_revision+1 WHERE id=NEW.id AND project_id=NEW.project_id;
END;
