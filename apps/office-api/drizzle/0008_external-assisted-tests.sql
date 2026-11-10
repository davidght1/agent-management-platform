CREATE TABLE `external_test_offices` (
	`project_id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`request_id` text NOT NULL,
	`execution_source` text DEFAULT 'chatgpt_assisted_test' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`closed_at` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "external_test_offices_owner_bound" CHECK(length("external_test_offices"."owner_id") BETWEEN 1 AND 255),
	CONSTRAINT "external_test_offices_request_bound" CHECK(length("external_test_offices"."request_id") BETWEEN 1 AND 128),
	CONSTRAINT "external_test_offices_source_valid" CHECK("external_test_offices"."execution_source" = 'chatgpt_assisted_test'),
	CONSTRAINT "external_test_offices_closed_time" CHECK("external_test_offices"."closed_at" IS NULL OR (julianday("external_test_offices"."closed_at") IS NOT NULL AND julianday("external_test_offices"."closed_at") >= julianday("external_test_offices"."created_at")))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `external_test_offices_owner_request_unique` ON `external_test_offices` (`owner_id`,`request_id`);--> statement-breakpoint
CREATE TABLE `external_test_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`worker_id` text NOT NULL,
	`task_id` text,
	`request_id` text NOT NULL,
	`approval_id` text,
	`context_hash` text NOT NULL,
	`input_content` text NOT NULL,
	`lease_token_hash` text NOT NULL,
	`lease_expires_at` text NOT NULL,
	`status` text DEFAULT 'working' NOT NULL,
	`output` text DEFAULT '' NOT NULL,
	`error` text,
	`submission_hash` text,
	`result_id` text,
	`exact_model_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`finished_at` text,
	FOREIGN KEY (`project_id`) REFERENCES `external_test_offices`(`project_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`approval_id`) REFERENCES `approvals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`,`worker_id`) REFERENCES `workers`(`project_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`,`task_id`) REFERENCES `tasks`(`project_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`,`approval_id`) REFERENCES `approvals`(`project_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`,`result_id`) REFERENCES `project_results`(`project_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "external_test_runs_request_bound" CHECK(length("external_test_runs"."request_id") BETWEEN 1 AND 128),
	CONSTRAINT "external_test_runs_context_hash_valid" CHECK(length("external_test_runs"."context_hash") = 64 AND "external_test_runs"."context_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "external_test_runs_lease_hash_valid" CHECK(length("external_test_runs"."lease_token_hash") = 64 AND "external_test_runs"."lease_token_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "external_test_runs_submission_hash_valid" CHECK("external_test_runs"."submission_hash" IS NULL OR (length("external_test_runs"."submission_hash") = 64 AND "external_test_runs"."submission_hash" NOT GLOB '*[^0-9a-f]*')),
	CONSTRAINT "external_test_runs_input_bound" CHECK(length(CAST("external_test_runs"."input_content" AS BLOB)) BETWEEN 1 AND 64000),
	CONSTRAINT "external_test_runs_output_bound" CHECK(length(CAST("external_test_runs"."output" AS BLOB)) <= 262144),
	CONSTRAINT "external_test_runs_error_bound" CHECK("external_test_runs"."error" IS NULL OR length("external_test_runs"."error") BETWEEN 1 AND 2000),
	CONSTRAINT "external_test_runs_status_valid" CHECK("external_test_runs"."status" IN ('working', 'completed', 'failed', 'cancelled', 'expired')),
	CONSTRAINT "external_test_runs_model_unverified" CHECK("external_test_runs"."exact_model_id" IS NULL),
	CONSTRAINT "external_test_runs_terminal_time" CHECK(("external_test_runs"."status" <> 'working') = ("external_test_runs"."finished_at" IS NOT NULL)),
	CONSTRAINT "external_test_runs_lease_time" CHECK(julianday("external_test_runs"."created_at") IS NOT NULL AND julianday("external_test_runs"."lease_expires_at") IS NOT NULL AND julianday("external_test_runs"."lease_expires_at") > julianday("external_test_runs"."created_at")),
	CONSTRAINT "external_test_runs_finished_time" CHECK("external_test_runs"."finished_at" IS NULL OR (julianday("external_test_runs"."finished_at") IS NOT NULL AND julianday("external_test_runs"."finished_at") >= julianday("external_test_runs"."created_at"))),
	CONSTRAINT "external_test_runs_completed_proof" CHECK("external_test_runs"."status" <> 'completed' OR ("external_test_runs"."submission_hash" IS NOT NULL AND length(trim("external_test_runs"."output")) > 0 AND "external_test_runs"."error" IS NULL AND julianday("external_test_runs"."finished_at") <= julianday("external_test_runs"."lease_expires_at"))),
	CONSTRAINT "external_test_runs_failure_reason" CHECK("external_test_runs"."status" NOT IN ('failed', 'expired') OR "external_test_runs"."error" IS NOT NULL),
	CONSTRAINT "external_test_runs_result_terminal" CHECK("external_test_runs"."result_id" IS NULL OR "external_test_runs"."status" = 'completed')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `external_test_runs_approval_id_unique` ON `external_test_runs` (`approval_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `external_test_runs_one_working_worker` ON `external_test_runs` (`project_id`,`worker_id`) WHERE "external_test_runs"."status" = 'working';--> statement-breakpoint
CREATE UNIQUE INDEX `external_test_runs_one_working_task` ON `external_test_runs` (`project_id`,`task_id`) WHERE "external_test_runs"."task_id" IS NOT NULL AND "external_test_runs"."status" = 'working';--> statement-breakpoint
CREATE INDEX `external_test_runs_office_status_idx` ON `external_test_runs` (`project_id`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `external_test_runs_project_id_unique` ON `external_test_runs` (`project_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `external_test_runs_request_unique` ON `external_test_runs` (`project_id`,`worker_id`,`request_id`);--> statement-breakpoint
-- A test office is born empty and cannot be converted to or from a real office.
CREATE TRIGGER external_test_offices_new_empty_only
BEFORE INSERT ON external_test_offices
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_OWNER')
  WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id=NEW.project_id AND p.owner_id=NEW.owner_id AND p.archived=0);
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_NEW_ONLY')
  WHERE NEW.closed_at IS NOT NULL
    OR EXISTS(SELECT 1 FROM workers WHERE project_id=NEW.project_id)
    OR EXISTS(SELECT 1 FROM tasks WHERE project_id=NEW.project_id)
    OR EXISTS(SELECT 1 FROM runs WHERE project_id=NEW.project_id)
    OR EXISTS(SELECT 1 FROM messages WHERE project_id=NEW.project_id)
    OR EXISTS(SELECT 1 FROM approvals WHERE project_id=NEW.project_id)
    OR EXISTS(SELECT 1 FROM files WHERE project_id=NEW.project_id)
    OR EXISTS(SELECT 1 FROM project_memory WHERE project_id=NEW.project_id)
    OR EXISTS(SELECT 1 FROM project_results WHERE project_id=NEW.project_id)
    OR EXISTS(SELECT 1 FROM activity WHERE project_id=NEW.project_id);
END;
--> statement-breakpoint
CREATE TRIGGER external_test_offices_identity_immutable
BEFORE UPDATE ON external_test_offices
WHEN NEW.project_id IS NOT OLD.project_id OR NEW.owner_id IS NOT OLD.owner_id
  OR NEW.request_id IS NOT OLD.request_id OR NEW.execution_source IS NOT OLD.execution_source
  OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_IDENTITY_IMMUTABLE');
END;
--> statement-breakpoint
CREATE TRIGGER external_test_offices_keep_marker
BEFORE DELETE ON external_test_offices
WHEN EXISTS(SELECT 1 FROM projects WHERE id=OLD.project_id)
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_IDENTITY_IMMUTABLE');
END;
--> statement-breakpoint
CREATE TRIGGER projects_keep_external_test_owner
BEFORE UPDATE OF owner_id ON projects
WHEN NEW.owner_id IS NOT OLD.owner_id AND EXISTS(SELECT 1 FROM external_test_offices WHERE project_id=OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_OWNER');
END;
--> statement-breakpoint
CREATE TRIGGER external_test_offices_close_guard
BEFORE UPDATE OF closed_at ON external_test_offices
WHEN (OLD.closed_at IS NOT NULL AND NEW.closed_at IS NOT OLD.closed_at)
  OR (NEW.closed_at IS NOT NULL AND EXISTS(SELECT 1 FROM external_test_runs WHERE project_id=OLD.project_id AND status='working'))
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_CLOSE_CONFLICT');
END;
--> statement-breakpoint
CREATE TRIGGER runs_no_provider_in_external_test_office
BEFORE INSERT ON runs
WHEN EXISTS(SELECT 1 FROM external_test_offices WHERE project_id=NEW.project_id)
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_PROVIDER_DISABLED');
END;
--> statement-breakpoint
CREATE TRIGGER workers_no_test_provider_insert
BEFORE INSERT ON workers
WHEN NEW.connection_id IS NOT NULL AND EXISTS(SELECT 1 FROM external_test_offices WHERE project_id=NEW.project_id)
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_PROVIDER_DISABLED');
END;
--> statement-breakpoint
CREATE TRIGGER workers_no_test_provider_update
BEFORE UPDATE OF connection_id,project_id ON workers
WHEN NEW.connection_id IS NOT NULL AND EXISTS(SELECT 1 FROM external_test_offices WHERE project_id=NEW.project_id)
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_PROVIDER_DISABLED');
END;
--> statement-breakpoint
CREATE TRIGGER external_test_runs_scope_insert
BEFORE INSERT ON external_test_runs
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_OFFICE_UNAVAILABLE')
  WHERE NOT EXISTS(SELECT 1 FROM external_test_offices e JOIN projects p ON p.id=e.project_id
    JOIN workers w ON w.project_id=p.id AND w.id=NEW.worker_id
    WHERE e.project_id=NEW.project_id AND e.closed_at IS NULL AND e.owner_id=p.owner_id
      AND p.archived=0 AND w.status<>'paused' AND w.connection_id IS NULL);
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_INITIAL_STATE')
  WHERE NEW.status<>'working' OR NEW.finished_at IS NOT NULL OR NEW.result_id IS NOT NULL
    OR NEW.submission_hash IS NOT NULL OR NEW.output<>'' OR NEW.error IS NOT NULL;
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_TASK_SCOPE')
  WHERE NEW.task_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM tasks t
    WHERE t.id=NEW.task_id AND t.project_id=NEW.project_id AND t.worker_id=NEW.worker_id AND t.status<>'running');
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_APPROVAL_REQUIRED')
  WHERE NEW.task_id IS NOT NULL AND NEW.approval_id IS NULL
    AND EXISTS(SELECT 1 FROM tasks t WHERE t.id=NEW.task_id AND t.project_id=NEW.project_id AND t.requires_approval=1);
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_APPROVAL_SCOPE')
  WHERE NEW.approval_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM approvals a
    WHERE a.id=NEW.approval_id AND a.project_id=NEW.project_id AND a.task_id=NEW.task_id
      AND a.worker_id=NEW.worker_id AND a.status='approved' AND a.consumed_run_id IS NULL
      AND a.proposal_hash=NEW.context_hash
      AND NOT EXISTS(SELECT 1 FROM approvals newer WHERE newer.project_id=a.project_id AND newer.task_id=a.task_id
        AND (newer.created_at>a.created_at OR (newer.created_at=a.created_at AND newer.rowid>a.rowid))));
END;
--> statement-breakpoint
CREATE TRIGGER external_test_runs_identity_immutable
BEFORE UPDATE ON external_test_runs
WHEN NEW.id IS NOT OLD.id OR NEW.project_id IS NOT OLD.project_id OR NEW.worker_id IS NOT OLD.worker_id
  OR NEW.task_id IS NOT OLD.task_id OR NEW.request_id IS NOT OLD.request_id OR NEW.approval_id IS NOT OLD.approval_id
  OR NEW.context_hash IS NOT OLD.context_hash OR NEW.input_content IS NOT OLD.input_content OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_RUN_IMMUTABLE');
END;
--> statement-breakpoint
CREATE TRIGGER external_test_runs_terminal_immutable
BEFORE UPDATE ON external_test_runs
WHEN OLD.status<>'working' AND NOT (
  OLD.status='completed' AND OLD.result_id IS NULL AND NEW.result_id IS NOT NULL
  AND NEW.id IS OLD.id AND NEW.project_id IS OLD.project_id AND NEW.worker_id IS OLD.worker_id
  AND NEW.task_id IS OLD.task_id AND NEW.request_id IS OLD.request_id AND NEW.approval_id IS OLD.approval_id
  AND NEW.context_hash IS OLD.context_hash AND NEW.input_content IS OLD.input_content
  AND NEW.lease_token_hash IS OLD.lease_token_hash AND NEW.lease_expires_at IS OLD.lease_expires_at
  AND NEW.status IS OLD.status AND NEW.output IS OLD.output AND NEW.error IS OLD.error
  AND NEW.submission_hash IS OLD.submission_hash AND NEW.exact_model_id IS OLD.exact_model_id
  AND NEW.created_at IS OLD.created_at AND NEW.finished_at IS OLD.finished_at
)
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_TERMINAL_IMMUTABLE');
END;
--> statement-breakpoint
CREATE TRIGGER external_test_runs_result_scope
BEFORE UPDATE OF result_id ON external_test_runs
WHEN NEW.result_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM project_results r
  WHERE r.id=NEW.result_id AND r.project_id=NEW.project_id AND r.worker_id=NEW.worker_id
    AND r.task_id IS NEW.task_id AND r.run_id IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_RESULT_SCOPE');
END;
--> statement-breakpoint
CREATE TRIGGER workers_keep_external_test_snapshot
BEFORE UPDATE ON workers
WHEN EXISTS(SELECT 1 FROM external_test_runs e WHERE e.project_id=OLD.project_id AND e.worker_id=OLD.id AND e.status='working')
  AND (NEW.id IS NOT OLD.id OR NEW.project_id IS NOT OLD.project_id OR NEW.name IS NOT OLD.name
    OR NEW.role IS NOT OLD.role OR NEW.instructions IS NOT OLD.instructions
    OR NEW.connection_id IS NOT OLD.connection_id OR NEW.runtime IS NOT OLD.runtime OR NEW.model IS NOT OLD.model
    OR NEW.status='idle')
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_ACTIVE_WORKER');
END;
--> statement-breakpoint
CREATE TRIGGER tasks_keep_external_test_snapshot
BEFORE UPDATE ON tasks
WHEN EXISTS(SELECT 1 FROM external_test_runs e WHERE e.project_id=OLD.project_id AND e.task_id=OLD.id AND e.status='working')
  AND (NEW.id IS NOT OLD.id OR NEW.project_id IS NOT OLD.project_id OR NEW.title IS NOT OLD.title
    OR NEW.description IS NOT OLD.description OR NEW.worker_id IS NOT OLD.worker_id
    OR NEW.requires_approval IS NOT OLD.requires_approval OR NEW.status<>'running')
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_ACTIVE_TASK');
END;
--> statement-breakpoint
CREATE TRIGGER projects_keep_external_test_office_open
BEFORE UPDATE OF archived ON projects
WHEN NEW.archived=1 AND EXISTS(SELECT 1 FROM external_test_runs e WHERE e.project_id=OLD.id AND e.status='working')
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_EXTERNAL_TEST_ACTIVE_OFFICE');
END;
