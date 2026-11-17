import type { DatabaseSync } from 'node:sqlite';
import type { ManagerRuntimeContext } from '../../office-api/src/manager.js';

const definitionPolicy = 'Definition counts cover only the latest saved workflow per task. Current means matching goal revisions, not a finished or accepted build. Changed, unknown or unavailable definitions need fresh build review; old passed checks and accepted Results do not fulfill a revised task or project goal. Prior workflows are history, but an unconfirmed stop still needs attention. Result counts describe artifact lineage, not current goal fulfillment.';

/** Read-only local delivery metadata, separate from immutable Result review history. */
export function desktopManagerBuildContext({ sqlite, ownerId, projectId }: { sqlite: DatabaseSync; ownerId: string; projectId: string }): Pick<ManagerRuntimeContext, 'desktopWorkflowCount' | 'desktopBuildDefinitionSummary' | 'desktopWorkflowsExcerptFirst12'> {
  const scoped = `WITH scoped AS (
    SELECT f.id,f.rowid AS workflow_rowid,f.worker_id,f.task_id,f.status,f.attempt,f.max_attempts,f.run_id,f.approval_id,f.stop_pending,f.created_at,
      f.task_definition_revision,f.project_definition_revision,
      t.id AS scoped_task_id,t.worker_id AS current_worker_id,
      td.revision AS current_task_revision,pd.revision AS current_project_revision,
      r.status AS result_status,
      row_number() OVER(PARTITION BY f.task_id ORDER BY f.created_at DESC,f.rowid DESC) AS task_rank
    FROM desktop_workflows f JOIN projects p ON p.id=f.project_id AND p.owner_id=f.owner_id
    LEFT JOIN tasks t ON t.id=f.task_id AND t.project_id=f.project_id
    LEFT JOIN desktop_task_definition_revisions td ON td.task_id=t.id AND td.project_id=p.id AND td.owner_id=p.owner_id
    LEFT JOIN desktop_project_definition_revisions pd ON pd.project_id=p.id AND pd.owner_id=p.owner_id
    LEFT JOIN project_results r ON r.id=f.run_id AND r.run_id=f.run_id AND r.project_id=f.project_id AND r.worker_id=f.worker_id AND r.task_id=f.task_id
    WHERE f.project_id=? AND f.owner_id=?
  ), classified AS (
    SELECT *,CASE WHEN scoped_task_id IS NULL THEN 'unavailable'
      WHEN task_definition_revision IS NULL OR project_definition_revision IS NULL OR current_task_revision IS NULL OR current_project_revision IS NULL THEN 'unknown'
      WHEN worker_id IS NOT current_worker_id OR task_definition_revision<>current_task_revision OR project_definition_revision<>current_project_revision THEN 'changed'
      ELSE 'current' END AS definition_scope FROM scoped
  )`;
  const totals = sqlite.prepare(`${scoped} SELECT count(*) AS total,
    coalesce(sum(task_rank=1),0) AS latest,
    coalesce(sum(task_rank=1 AND definition_scope='current'),0) AS current_count,
    coalesce(sum(task_rank=1 AND definition_scope='changed'),0) AS changed_count,
    coalesce(sum(task_rank=1 AND definition_scope='unknown'),0) AS unknown_count,
    coalesce(sum(task_rank=1 AND definition_scope='unavailable'),0) AS unavailable_count,
    coalesce(sum(task_rank>1),0) AS prior_count,
    coalesce(sum(stop_pending=1),0) AS unconfirmed_stop_count FROM classified`).get(projectId, ownerId)!;
  const changed = Number(totals.changed_count), unknown = Number(totals.unknown_count), unavailable = Number(totals.unavailable_count);
  const rows = sqlite.prepare(`${scoped} SELECT * FROM classified ORDER BY
    CASE WHEN stop_pending=1 THEN 0 WHEN task_rank=1 AND definition_scope<>'current' THEN 1
      WHEN task_rank=1 AND status IN ('waiting_approval','blocked','failed','interrupted') THEN 2 WHEN task_rank=1 THEN 3 ELSE 4 END,
    created_at DESC,workflow_rowid DESC LIMIT 12`).all(projectId, ownerId);
  // Read saved observations only for the bounded excerpt, never every historic
  // workflow's goal, request capability or potentially large check payload.
  const observations = sqlite.prepare('SELECT checks_json FROM desktop_workflows WHERE id=? AND project_id=? AND owner_id=?');
  return {
    desktopWorkflowCount: Number(totals.total),
    desktopBuildDefinitionSummary: {
      latestTaskBuildCount: Number(totals.latest), currentDefinitionCount: Number(totals.current_count),
      changedDefinitionCount: changed, unknownDefinitionCount: unknown, unavailableDefinitionCount: unavailable,
      definitionReviewRequiredCount: changed + unknown + unavailable, priorWorkflowCount: Number(totals.prior_count),
      unconfirmedStopWorkflowCount: Number(totals.unconfirmed_stop_count),
      policy: definitionPolicy,
    },
    desktopWorkflowsExcerptFirst12: rows.map(row => {
      let lastCheck: { passed: boolean; scope: string } | null = null;
      try {
        const checks: unknown = JSON.parse(String(observations.get(String(row.id), projectId, ownerId)?.checks_json));
        const last: unknown = Array.isArray(checks) ? checks.at(-1) : undefined;
        if (last && typeof last === 'object' && 'passed' in last && typeof last.passed === 'boolean' && 'scope' in last && typeof last.scope === 'string') lastCheck = { passed: last.passed, scope: last.scope.slice(0, 160) };
      } catch { /* Unreadable saved observations are not evidence of a pass. */ }
      return {
        workflowId: String(row.id), workerId: String(row.worker_id), taskId: String(row.task_id), status: String(row.status),
        attempt: Number(row.attempt), maxAttempts: Number(row.max_attempts),
        runId: row.run_id === null ? null : String(row.run_id), approvalId: row.approval_id === null ? null : String(row.approval_id),
        stopPending: !!row.stop_pending, lastCheck, resultStatus: row.result_status === null ? null : String(row.result_status),
        taskWorkflowScope: Number(row.task_rank) === 1 ? 'latest' : 'prior',
        buildDefinitionScope: String(row.definition_scope), definitionChanged: row.definition_scope !== 'current',
        reviewPolicy: 'ready_for_review still needs owner review. Saved checks or acceptance do not fulfill the current goal when definitionChanged is true or taskWorkflowScope is prior.',
      };
    }),
  };
}
