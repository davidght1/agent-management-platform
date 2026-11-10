-- Approval records begin as pending and retain the exact proposal the user saw.
CREATE TRIGGER approvals_begin_pending
BEFORE INSERT ON approvals
WHEN NEW.status <> 'pending' OR NEW.decided_at IS NOT NULL OR NEW.consumed_run_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'Approvals must begin pending');
END;
--> statement-breakpoint
CREATE TRIGGER approvals_proposal_immutable
BEFORE UPDATE OF id, project_id, task_id, worker_id, title, description, proposal_hash, created_at ON approvals
WHEN NEW.id IS NOT OLD.id
  OR NEW.project_id IS NOT OLD.project_id
  OR NEW.task_id IS NOT OLD.task_id
  OR NEW.worker_id IS NOT OLD.worker_id
  OR NEW.title IS NOT OLD.title
  OR NEW.description IS NOT OLD.description
  OR NEW.proposal_hash IS NOT OLD.proposal_hash
  OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'Approval proposals are immutable');
END;
--> statement-breakpoint
CREATE TRIGGER approvals_decision_immutable
BEFORE UPDATE OF status, decided_at ON approvals
WHEN OLD.status <> 'pending' AND (NEW.status IS NOT OLD.status OR NEW.decided_at IS NOT OLD.decided_at)
BEGIN
  SELECT RAISE(ABORT, 'Approval decisions are immutable');
END;
--> statement-breakpoint
CREATE TRIGGER approvals_consume_once
BEFORE UPDATE OF consumed_run_id ON approvals
WHEN (OLD.consumed_run_id IS NOT NULL AND NEW.consumed_run_id IS NOT OLD.consumed_run_id)
  OR (NEW.consumed_run_id IS NOT NULL AND (OLD.status <> 'approved' OR NEW.status <> 'approved'))
  OR (NEW.consumed_run_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM runs
    WHERE runs.id = NEW.consumed_run_id
      AND runs.project_id = NEW.project_id
      AND runs.task_id = NEW.task_id
      AND runs.worker_id IS NEW.worker_id
  ))
BEGIN
  SELECT RAISE(ABORT, 'Approval consumption must match its approved task and worker and cannot be reused');
END;
