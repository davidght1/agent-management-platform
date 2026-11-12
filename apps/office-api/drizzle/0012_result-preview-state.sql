-- Preserve source/result history and all existing security/lineage triggers.
ALTER TABLE project_results ADD COLUMN preview_source_revision INTEGER NOT NULL DEFAULT 0
  CONSTRAINT project_results_preview_source_revision_valid
  CHECK(typeof(preview_source_revision)='integer' AND preview_source_revision BETWEEN 0 AND 9007199254740991);
--> statement-breakpoint
CREATE TRIGGER project_results_keep_preview_source_revision
BEFORE UPDATE OF preview_source_revision ON project_results
WHEN NEW.preview_source_revision IS NOT OLD.preview_source_revision
  AND (typeof(NEW.preview_source_revision)<>'integer' OR NEW.preview_source_revision<>OLD.preview_source_revision+1)
BEGIN
  SELECT RAISE(ABORT,'OFFICE_PREVIEW_SOURCE_REVISION_MONOTONIC');
END;
--> statement-breakpoint
CREATE TRIGGER project_results_advance_preview_source_revision
AFTER UPDATE OF kind,content ON project_results
WHEN NEW.kind IS NOT OLD.kind OR NEW.content IS NOT OLD.content
BEGIN
  UPDATE project_results SET preview_source_revision=OLD.preview_source_revision+1 WHERE id=NEW.id AND project_id=NEW.project_id;
END;
--> statement-breakpoint
CREATE TABLE `result_preview_state` (
	`project_id` text NOT NULL,
	`result_id` text NOT NULL,
	`source_hash` text NOT NULL,
	`revision` integer NOT NULL,
	`state_json` text NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`project_id`, `result_id`),
	FOREIGN KEY (`project_id`,`result_id`) REFERENCES `project_results`(`project_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "result_preview_state_hash_valid" CHECK(length("result_preview_state"."source_hash")=64 AND "result_preview_state"."source_hash" NOT GLOB '*[^a-f0-9]*'),
	CONSTRAINT "result_preview_state_revision_valid" CHECK(typeof("result_preview_state"."revision")='integer' AND "result_preview_state"."revision" BETWEEN 1 AND 9007199254740991),
	CONSTRAINT "result_preview_state_json_valid" CHECK(json_valid("result_preview_state"."state_json") AND json_type("result_preview_state"."state_json")='object' AND length(CAST("result_preview_state"."state_json" AS BLOB))<=262144)
);

--> statement-breakpoint
CREATE TRIGGER result_preview_state_initial_revision
BEFORE INSERT ON result_preview_state
WHEN NOT EXISTS(SELECT 1 FROM result_preview_state s WHERE s.project_id=NEW.project_id AND s.result_id=NEW.result_id)
  AND NEW.revision<>1
BEGIN
  SELECT RAISE(ABORT,'OFFICE_PREVIEW_STATE_REVISION_MONOTONIC');
END;
--> statement-breakpoint
CREATE TRIGGER result_preview_state_monotonic_revision
BEFORE UPDATE ON result_preview_state
WHEN NEW.project_id IS NOT OLD.project_id OR NEW.result_id IS NOT OLD.result_id
  OR typeof(NEW.revision)<>'integer' OR NEW.revision<>OLD.revision+1
BEGIN
  SELECT RAISE(ABORT,'OFFICE_PREVIEW_STATE_REVISION_MONOTONIC');
END;
--> statement-breakpoint
CREATE TRIGGER result_preview_state_validate_insert
BEFORE INSERT ON result_preview_state
WHEN CASE WHEN json_valid(NEW.state_json) THEN
  (SELECT count(*) FROM json_each(NEW.state_json))>256 OR EXISTS(
    SELECT 1 FROM json_each(NEW.state_json) entry
    WHERE entry.type<>'text' OR length(CAST(entry.key AS BLOB))>512 OR length(CAST(entry.value AS BLOB))>131072
  ) ELSE 1 END
BEGIN
  SELECT RAISE(ABORT,'OFFICE_PREVIEW_STATE_DATA_INVALID');
END;
--> statement-breakpoint
CREATE TRIGGER result_preview_state_validate_update
BEFORE UPDATE ON result_preview_state
WHEN CASE WHEN json_valid(NEW.state_json) THEN
  (SELECT count(*) FROM json_each(NEW.state_json))>256 OR EXISTS(
    SELECT 1 FROM json_each(NEW.state_json) entry
    WHERE entry.type<>'text' OR length(CAST(entry.key AS BLOB))>512 OR length(CAST(entry.value AS BLOB))>131072
  ) ELSE 1 END
BEGIN
  SELECT RAISE(ABORT,'OFFICE_PREVIEW_STATE_DATA_INVALID');
END;
