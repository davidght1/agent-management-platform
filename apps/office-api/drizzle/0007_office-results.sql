CREATE TABLE `project_results` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`title` text NOT NULL,
	`kind` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`content` text DEFAULT '' NOT NULL,
	`url` text,
	`worker_id` text,
	`task_id` text,
	`run_id` text,
	`file_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`,`worker_id`) REFERENCES `workers`(`project_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`,`task_id`) REFERENCES `tasks`(`project_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`,`worker_id`,`run_id`) REFERENCES `runs`(`project_id`,`worker_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`,`file_id`) REFERENCES `files`(`project_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "project_results_title_length" CHECK(length("project_results"."title") BETWEEN 1 AND 160),
	CONSTRAINT "project_results_kind_valid" CHECK("project_results"."kind" IN ('website', 'code', 'document', 'report', 'other')),
	CONSTRAINT "project_results_status_valid" CHECK("project_results"."status" IN ('draft', 'ready_for_review', 'changes_requested', 'accepted')),
	CONSTRAINT "project_results_summary_bound" CHECK(length(CAST("project_results"."summary" AS BLOB)) <= 8000),
	CONSTRAINT "project_results_content_bound" CHECK(length(CAST("project_results"."content" AS BLOB)) <= 80000),
	CONSTRAINT "project_results_url_bound" CHECK("project_results"."url" IS NULL OR length("project_results"."url") <= 4096),
	CONSTRAINT "project_results_website_url_required" CHECK("project_results"."kind" <> 'website' OR ("project_results"."url" IS NOT NULL AND "project_results"."url" LIKE 'https://%')),
	CONSTRAINT "project_results_run_worker_required" CHECK("project_results"."run_id" IS NULL OR "project_results"."worker_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX `project_results_project_updated_idx` ON `project_results` (`project_id`,`updated_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `project_results_project_id_unique` ON `project_results` (`project_id`,`id`);--> statement-breakpoint
CREATE TABLE `result_feedback` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`result_id` text NOT NULL,
	`content` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`,`result_id`) REFERENCES `project_results`(`project_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "result_feedback_content_bound" CHECK(length(CAST("result_feedback"."content" AS BLOB)) BETWEEN 1 AND 8000)
);
--> statement-breakpoint
CREATE INDEX `result_feedback_project_time_idx` ON `result_feedback` (`project_id`,`created_at`);
--> statement-breakpoint
CREATE TRIGGER project_results_run_scope_insert
BEFORE INSERT ON project_results
WHEN NEW.run_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM runs r
  WHERE r.id = NEW.run_id AND r.project_id = NEW.project_id
    AND r.worker_id = NEW.worker_id AND r.task_id IS NEW.task_id
)
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_RESULT_RUN_SCOPE');
END;
--> statement-breakpoint
CREATE TRIGGER project_results_run_scope_update
BEFORE UPDATE OF project_id, worker_id, task_id, run_id ON project_results
WHEN NEW.run_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM runs r
  WHERE r.id = NEW.run_id AND r.project_id = NEW.project_id
    AND r.worker_id = NEW.worker_id AND r.task_id IS NEW.task_id
)
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_RESULT_RUN_SCOPE');
END;
--> statement-breakpoint
CREATE TRIGGER project_results_detach_deleted_file
BEFORE DELETE ON files
BEGIN
  UPDATE project_results SET file_id = NULL
  WHERE project_id = OLD.project_id AND file_id = OLD.id;
END;
