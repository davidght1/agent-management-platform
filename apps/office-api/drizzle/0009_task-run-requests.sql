CREATE TABLE `task_run_requests` (
	`project_id` text NOT NULL,
	`request_id` text NOT NULL,
	`claim_id` text NOT NULL,
	`task_id` text NOT NULL,
	`worker_id` text NOT NULL,
	`expected_updated_at` text,
	`input_hash` text NOT NULL,
	`approval_id` text,
	`run_id` text,
	`invalidated_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`project_id`, `request_id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`,`task_id`) REFERENCES `tasks`(`project_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`,`worker_id`) REFERENCES `workers`(`project_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`,`approval_id`) REFERENCES `approvals`(`project_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`,`run_id`) REFERENCES `runs`(`project_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "task_run_requests_request_length" CHECK(length("task_run_requests"."request_id") BETWEEN 1 AND 128),
	CONSTRAINT "task_run_requests_hash_valid" CHECK(length("task_run_requests"."input_hash") = 64 AND "task_run_requests"."input_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "task_run_requests_one_outcome" CHECK("task_run_requests"."approval_id" IS NULL OR "task_run_requests"."run_id" IS NULL)
);
--> statement-breakpoint
CREATE INDEX `task_run_requests_task_idx` ON `task_run_requests` (`project_id`,`task_id`);
--> statement-breakpoint
-- Editing a definition invalidates previous submissions permanently, including ABA edits.
CREATE TRIGGER task_run_requests_invalidate_task_definition
AFTER UPDATE OF title,description,worker_id,requires_approval ON tasks
WHEN NEW.title IS NOT OLD.title OR NEW.description IS NOT OLD.description
  OR NEW.worker_id IS NOT OLD.worker_id OR NEW.requires_approval IS NOT OLD.requires_approval
BEGIN
  UPDATE task_run_requests SET invalidated_at=COALESCE(invalidated_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    WHERE project_id=OLD.project_id AND task_id=OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER task_run_requests_invalidate_worker_definition
AFTER UPDATE OF name,role,instructions,connection_id,runtime,model ON workers
WHEN NEW.name IS NOT OLD.name OR NEW.role IS NOT OLD.role OR NEW.instructions IS NOT OLD.instructions
  OR NEW.connection_id IS NOT OLD.connection_id OR NEW.runtime IS NOT OLD.runtime OR NEW.model IS NOT OLD.model
BEGIN
  UPDATE task_run_requests SET invalidated_at=COALESCE(invalidated_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    WHERE project_id=OLD.project_id AND worker_id=OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER task_run_requests_keep_identity
BEFORE UPDATE ON task_run_requests
WHEN NEW.project_id IS NOT OLD.project_id OR NEW.request_id IS NOT OLD.request_id
  OR NEW.claim_id IS NOT OLD.claim_id OR NEW.task_id IS NOT OLD.task_id OR NEW.worker_id IS NOT OLD.worker_id
  OR NEW.expected_updated_at IS NOT OLD.expected_updated_at OR NEW.input_hash IS NOT OLD.input_hash
  OR NEW.created_at IS NOT OLD.created_at
  OR (OLD.invalidated_at IS NOT NULL AND NEW.invalidated_at IS NOT OLD.invalidated_at)
  OR (OLD.approval_id IS NOT NULL AND NEW.approval_id IS NOT OLD.approval_id)
  OR (OLD.run_id IS NOT NULL AND NEW.run_id IS NOT OLD.run_id)
BEGIN
  SELECT RAISE(ABORT,'OFFICE_TASK_REQUEST_IMMUTABLE');
END;
--> statement-breakpoint
CREATE TRIGGER task_run_requests_outcome_scope
BEFORE UPDATE OF approval_id,run_id ON task_run_requests
WHEN (NEW.approval_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM approvals a WHERE a.id=NEW.approval_id AND a.project_id=NEW.project_id
    AND a.task_id=NEW.task_id AND a.worker_id=NEW.worker_id
)) OR (NEW.run_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM runs r WHERE r.id=NEW.run_id AND r.project_id=NEW.project_id
    AND r.task_id=NEW.task_id AND r.worker_id=NEW.worker_id AND r.request_id=NEW.request_id
))
BEGIN
  SELECT RAISE(ABORT,'OFFICE_TASK_REQUEST_OUTCOME_SCOPE');
END;
--> statement-breakpoint
CREATE TRIGGER task_run_requests_outcome_scope_insert
BEFORE INSERT ON task_run_requests
WHEN (NEW.approval_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM approvals a WHERE a.id=NEW.approval_id AND a.project_id=NEW.project_id
    AND a.task_id=NEW.task_id AND a.worker_id=NEW.worker_id
)) OR (NEW.run_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM runs r WHERE r.id=NEW.run_id AND r.project_id=NEW.project_id
    AND r.task_id=NEW.task_id AND r.worker_id=NEW.worker_id AND r.request_id=NEW.request_id
))
BEGIN
  SELECT RAISE(ABORT,'OFFICE_TASK_REQUEST_OUTCOME_SCOPE');
END;
