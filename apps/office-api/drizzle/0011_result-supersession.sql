-- Extend in place: preserve result provenance, feedback, desktop schema and guards.
ALTER TABLE project_results ADD COLUMN supersedes_result_id TEXT
  REFERENCES project_results(id)
  CONSTRAINT project_results_not_self_replacement
  CHECK(supersedes_result_id IS NULL OR supersedes_result_id<>id);
--> statement-breakpoint
-- A version history is linear. The owner must extend the latest candidate
-- rather than create competing replacements whose accepted state is ambiguous.
CREATE UNIQUE INDEX project_results_single_successor_idx
ON project_results(project_id,supersedes_result_id)
WHERE supersedes_result_id IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER project_results_lineage_identity
BEFORE UPDATE OF id,project_id ON project_results
WHEN NEW.id IS NOT OLD.id OR NEW.project_id IS NOT OLD.project_id
BEGIN
  SELECT RAISE(ABORT,'OFFICE_RESULT_LINEAGE_IDENTITY');
END;
--> statement-breakpoint
-- Recheck at the write boundary, not only in an API preflight: another view can
-- accept a replacement while an older artifact's edit/decision is in flight.
-- file_id detach is intentionally exempt so deleting an original uploaded file
-- retains the adopted content snapshot, as the existing results contract does.
CREATE TRIGGER project_results_lineage_keep_historical_artifact
BEFORE UPDATE OF kind,content,url,worker_id,task_id,run_id,status ON project_results
WHEN (NEW.kind IS NOT OLD.kind OR NEW.content IS NOT OLD.content
  OR NEW.url IS NOT OLD.url OR NEW.worker_id IS NOT OLD.worker_id
  OR NEW.task_id IS NOT OLD.task_id OR NEW.run_id IS NOT OLD.run_id
  OR NEW.status IS NOT OLD.status)
AND EXISTS(
  WITH RECURSIVE newer(id,status) AS (
    SELECT child.id,child.status FROM project_results child
      WHERE child.project_id=OLD.project_id AND child.supersedes_result_id=OLD.id
    UNION ALL
    SELECT child.id,child.status FROM project_results child
      JOIN newer previous ON child.supersedes_result_id=previous.id
      WHERE child.project_id=OLD.project_id
  ) SELECT 1 FROM newer WHERE status='accepted'
)
BEGIN
  SELECT RAISE(ABORT,'OFFICE_RESULT_LINEAGE_HISTORICAL');
END;
--> statement-breakpoint
CREATE TRIGGER project_results_lineage_insert
BEFORE INSERT ON project_results
WHEN NEW.supersedes_result_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT,'OFFICE_RESULT_LINEAGE_SCOPE')
  WHERE NOT EXISTS(SELECT 1 FROM project_results parent
    WHERE parent.id=NEW.supersedes_result_id AND parent.project_id=NEW.project_id);
  SELECT RAISE(ABORT,'OFFICE_RESULT_LINEAGE_CYCLE')
  WHERE NEW.supersedes_result_id=NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER project_results_lineage_update
BEFORE UPDATE OF supersedes_result_id ON project_results
WHEN NEW.supersedes_result_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT,'OFFICE_RESULT_LINEAGE_SCOPE')
  WHERE NOT EXISTS(SELECT 1 FROM project_results parent
    WHERE parent.id=NEW.supersedes_result_id AND parent.project_id=NEW.project_id);
  SELECT RAISE(ABORT,'OFFICE_RESULT_LINEAGE_CYCLE')
  WHERE EXISTS(
    WITH RECURSIVE ancestors(id) AS (
      SELECT NEW.supersedes_result_id
      UNION
      SELECT parent.supersedes_result_id FROM project_results parent
      JOIN ancestors chain ON parent.id=chain.id
      WHERE parent.project_id=NEW.project_id AND parent.supersedes_result_id IS NOT NULL
    ) SELECT 1 FROM ancestors WHERE id=NEW.id
  );
END;
