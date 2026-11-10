-- Add profile fields without rebuilding either populated table. In particular,
-- retaining projects/workers preserves existing data, inbound FKs and custom
-- approval/run concurrency triggers. Existing profiles remain unassigned.
ALTER TABLE `projects` ADD `categories_json` text DEFAULT '[]' NOT NULL
  CONSTRAINT `projects_categories_json` CHECK (
    json_valid(`categories_json`)
    AND json_type(`categories_json`) = 'array'
    AND json_array_length(`categories_json`) <= 8
  );
--> statement-breakpoint
ALTER TABLE `workers` ADD `job_title` text DEFAULT '' NOT NULL
  CONSTRAINT `workers_job_title_length` CHECK (length(`job_title`) <= 100);
--> statement-breakpoint
ALTER TABLE `workers` ADD `department` text DEFAULT '' NOT NULL
  CONSTRAINT `workers_department_length` CHECK (length(`department`) <= 100);
--> statement-breakpoint
ALTER TABLE `workers` ADD `reporting_manager_id` text REFERENCES `workers`(`id`);
--> statement-breakpoint
ALTER TABLE `workers` ADD `workspace` text DEFAULT '' NOT NULL
  CONSTRAINT `workers_workspace_length` CHECK (length(`workspace`) <= 100);
--> statement-breakpoint
CREATE UNIQUE INDEX `workers_workspace_unique` ON `workers` (`project_id`, `workspace`)
  WHERE `workspace` <> '';
--> statement-breakpoint
CREATE TRIGGER workers_reporting_insert_guard
BEFORE INSERT ON workers
WHEN NEW.reporting_manager_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_PROFILE_REPORTING_CYCLE')
  WHERE NEW.reporting_manager_id = NEW.id;
  SELECT RAISE(ABORT, 'OFFICE_PROFILE_REPORTING_SCOPE')
  WHERE NOT EXISTS (
    SELECT 1 FROM workers
    WHERE id = NEW.reporting_manager_id AND project_id = NEW.project_id
  );
  SELECT RAISE(ABORT, 'OFFICE_PROFILE_REPORTING_CYCLE')
  WHERE EXISTS (
    WITH RECURSIVE reporting_chain(id, manager_id) AS (
      SELECT id, reporting_manager_id FROM workers
      WHERE id = NEW.reporting_manager_id AND project_id = NEW.project_id
      UNION
      SELECT workers.id, workers.reporting_manager_id FROM workers
      JOIN reporting_chain ON workers.id = reporting_chain.manager_id
      WHERE workers.project_id = NEW.project_id
    )
    SELECT 1 FROM reporting_chain WHERE id = NEW.id
  );
END;
--> statement-breakpoint
CREATE TRIGGER workers_reporting_update_guard
BEFORE UPDATE OF reporting_manager_id, project_id, id ON workers
WHEN NEW.reporting_manager_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_PROFILE_REPORTING_CYCLE')
  WHERE NEW.reporting_manager_id = NEW.id;
  SELECT RAISE(ABORT, 'OFFICE_PROFILE_REPORTING_SCOPE')
  WHERE NOT EXISTS (
    SELECT 1 FROM workers
    WHERE id = NEW.reporting_manager_id AND project_id = NEW.project_id
  );
  SELECT RAISE(ABORT, 'OFFICE_PROFILE_REPORTING_CYCLE')
  WHERE EXISTS (
    WITH RECURSIVE reporting_chain(id, manager_id) AS (
      SELECT id, reporting_manager_id FROM workers
      WHERE id = NEW.reporting_manager_id AND project_id = NEW.project_id
      UNION
      SELECT workers.id, workers.reporting_manager_id FROM workers
      JOIN reporting_chain ON workers.id = reporting_chain.manager_id
      WHERE workers.project_id = NEW.project_id
    )
    SELECT 1 FROM reporting_chain WHERE id = NEW.id
  );
END;
--> statement-breakpoint
CREATE TRIGGER workers_reporting_manager_scope_guard
BEFORE UPDATE OF project_id ON workers
WHEN NEW.project_id <> OLD.project_id AND EXISTS (
  SELECT 1 FROM workers
  WHERE project_id = OLD.project_id AND reporting_manager_id = OLD.id
)
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_PROFILE_REPORTING_SCOPE');
END;
--> statement-breakpoint
CREATE TRIGGER workers_keep_office_manager
BEFORE UPDATE OF is_manager ON workers
WHEN OLD.is_manager = 1 AND NEW.is_manager = 0
BEGIN
  SELECT RAISE(ABORT, 'OFFICE_PROFILE_MANAGER_REQUIRED');
END;
