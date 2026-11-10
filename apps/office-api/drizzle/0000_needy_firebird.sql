CREATE TABLE `activity` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`worker_id` text,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`detail` text DEFAULT '' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`,`worker_id`) REFERENCES `workers`(`project_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "activity_title_bound" CHECK(length("activity"."title") BETWEEN 1 AND 240),
	CONSTRAINT "activity_detail_bound" CHECK(length("activity"."detail") <= 8192)
);
--> statement-breakpoint
CREATE INDEX `activity_project_time_idx` ON `activity` (`project_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `approvals` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`task_id` text NOT NULL,
	`worker_id` text,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`proposal_hash` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`decided_at` text,
	`consumed_run_id` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`,`task_id`) REFERENCES `tasks`(`project_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`,`worker_id`) REFERENCES `workers`(`project_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`,`consumed_run_id`) REFERENCES `runs`(`project_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "approvals_status_valid" CHECK("approvals"."status" IN ('pending', 'approved', 'rejected')),
	CONSTRAINT "approvals_hash_valid" CHECK(length("approvals"."proposal_hash") = 64 AND "approvals"."proposal_hash" NOT GLOB '*[^0-9a-f]*'),
	CONSTRAINT "approvals_decision_time" CHECK(("approvals"."status" = 'pending') = ("approvals"."decided_at" IS NULL))
);
--> statement-breakpoint
CREATE INDEX `approvals_project_status_idx` ON `approvals` (`project_id`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `approvals_project_id_unique` ON `approvals` (`project_id`,`id`);--> statement-breakpoint
CREATE TABLE `files` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`name` text NOT NULL,
	`mime_type` text DEFAULT 'text/plain' NOT NULL,
	`content` text NOT NULL,
	`size` integer NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "files_name_bound" CHECK(length("files"."name") BETWEEN 1 AND 255),
	CONSTRAINT "files_size_bound" CHECK("files"."size" BETWEEN 0 AND 262144 AND "files"."size" = length(CAST("files"."content" AS BLOB)))
);
--> statement-breakpoint
CREATE INDEX `files_project_idx` ON `files` (`project_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `files_project_id_unique` ON `files` (`project_id`,`id`);--> statement-breakpoint
CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`worker_id` text NOT NULL,
	`role` text NOT NULL,
	`content` text NOT NULL,
	`run_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`,`worker_id`) REFERENCES `workers`(`project_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`,`worker_id`,`run_id`) REFERENCES `runs`(`project_id`,`worker_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "messages_role_valid" CHECK("messages"."role" IN ('user', 'assistant', 'system')),
	CONSTRAINT "messages_content_bound" CHECK(length(CAST("messages"."content" AS BLOB)) <= 262144)
);
--> statement-breakpoint
CREATE INDEX `messages_worker_time_idx` ON `messages` (`project_id`,`worker_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `messages_assistant_run_unique` ON `messages` (`run_id`) WHERE "messages"."role" = 'assistant' AND "messages"."run_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `project_memory` (
	`project_id` text PRIMARY KEY NOT NULL,
	`content` text DEFAULT '' NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "project_memory_content_bound" CHECK(length(CAST("project_memory"."content" AS BLOB)) <= 131072)
);
--> statement-breakpoint
CREATE TABLE `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`goal` text DEFAULT '' NOT NULL,
	`theme` text DEFAULT 'sage' NOT NULL,
	`repository_url` text,
	`archived` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "projects_name_length" CHECK(length("projects"."name") BETWEEN 1 AND 160),
	CONSTRAINT "projects_owner_length" CHECK(length("projects"."owner_id") BETWEEN 1 AND 255),
	CONSTRAINT "projects_archived_boolean" CHECK("projects"."archived" IN (0, 1))
);
--> statement-breakpoint
CREATE INDEX `projects_owner_updated_idx` ON `projects` (`owner_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `provider_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`provider` text NOT NULL,
	`encrypted_key` text NOT NULL,
	`status` text NOT NULL,
	`models_json` text DEFAULT '[]' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "provider_connections_provider_valid" CHECK("provider_connections"."provider" IN ('openai', 'anthropic', 'gemini')),
	CONSTRAINT "provider_connections_status_valid" CHECK("provider_connections"."status" IN ('connected', 'error')),
	CONSTRAINT "provider_connections_name_length" CHECK(length("provider_connections"."name") BETWEEN 1 AND 160),
	CONSTRAINT "provider_connections_ciphertext_length" CHECK(length("provider_connections"."encrypted_key") BETWEEN 1 AND 65536),
	CONSTRAINT "provider_connections_models_json" CHECK(json_valid("provider_connections"."models_json") AND json_type("provider_connections"."models_json") = 'array' AND length("provider_connections"."models_json") <= 65536)
);
--> statement-breakpoint
CREATE INDEX `provider_connections_owner_idx` ON `provider_connections` (`owner_id`);--> statement-breakpoint
CREATE TABLE `runs` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`worker_id` text NOT NULL,
	`task_id` text,
	`connection_id` text,
	`request_id` text NOT NULL,
	`provider` text NOT NULL,
	`runtime` text NOT NULL,
	`model` text NOT NULL,
	`provider_session_id` text,
	`cursor` text,
	`status` text DEFAULT 'starting' NOT NULL,
	`output` text DEFAULT '' NOT NULL,
	`error` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`finished_at` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`connection_id`) REFERENCES `provider_connections`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`project_id`,`worker_id`) REFERENCES `workers`(`project_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`project_id`,`task_id`) REFERENCES `tasks`(`project_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "runs_request_length" CHECK(length("runs"."request_id") BETWEEN 1 AND 128),
	CONSTRAINT "runs_provider_valid" CHECK("runs"."provider" IN ('openai', 'anthropic', 'gemini')),
	CONSTRAINT "runs_runtime_valid" CHECK("runs"."runtime" IN ('chat', 'codex', 'claude-managed')),
	CONSTRAINT "runs_status_valid" CHECK("runs"."status" IN ('starting', 'running', 'completed', 'failed', 'cancelled')),
	CONSTRAINT "runs_terminal_time" CHECK(("runs"."status" IN ('completed', 'failed', 'cancelled')) = ("runs"."finished_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `runs_project_status_idx` ON `runs` (`project_id`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `runs_project_id_unique` ON `runs` (`project_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `runs_project_worker_id_unique` ON `runs` (`project_id`,`worker_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `runs_request_unique` ON `runs` (`project_id`,`worker_id`,`request_id`);--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`worker_id` text,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`requires_approval` integer DEFAULT true NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`,`worker_id`) REFERENCES `workers`(`project_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "tasks_title_length" CHECK(length("tasks"."title") BETWEEN 1 AND 240),
	CONSTRAINT "tasks_status_valid" CHECK("tasks"."status" IN ('queued', 'running', 'needs_approval', 'done', 'failed')),
	CONSTRAINT "tasks_approval_boolean" CHECK("tasks"."requires_approval" IN (0, 1))
);
--> statement-breakpoint
CREATE INDEX `tasks_project_status_idx` ON `tasks` (`project_id`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `tasks_project_id_unique` ON `tasks` (`project_id`,`id`);--> statement-breakpoint
CREATE TABLE `workers` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`name` text NOT NULL,
	`role` text NOT NULL,
	`instructions` text DEFAULT '' NOT NULL,
	`connection_id` text,
	`runtime` text DEFAULT 'chat' NOT NULL,
	`model` text DEFAULT '' NOT NULL,
	`color` text DEFAULT '#8580d8' NOT NULL,
	`avatar` integer DEFAULT 0 NOT NULL,
	`is_manager` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'idle' NOT NULL,
	`current_task` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`connection_id`) REFERENCES `provider_connections`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "workers_name_length" CHECK(length("workers"."name") BETWEEN 1 AND 160),
	CONSTRAINT "workers_runtime_valid" CHECK("workers"."runtime" IN ('chat', 'codex', 'claude-managed')),
	CONSTRAINT "workers_status_valid" CHECK("workers"."status" IN ('idle', 'working', 'waiting_approval', 'paused', 'error')),
	CONSTRAINT "workers_manager_boolean" CHECK("workers"."is_manager" IN (0, 1)),
	CONSTRAINT "workers_avatar_range" CHECK("workers"."avatar" BETWEEN 0 AND 255)
);
--> statement-breakpoint
CREATE INDEX `workers_project_idx` ON `workers` (`project_id`);--> statement-breakpoint
CREATE INDEX `workers_connection_idx` ON `workers` (`connection_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `workers_project_id_unique` ON `workers` (`project_id`,`id`);