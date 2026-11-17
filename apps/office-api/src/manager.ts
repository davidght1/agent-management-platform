import { isIncompleteOutputWarning, OUTPUT_INCOMPLETE_PREFIX, type Project, type Worker } from '@amp/office-contracts';
import { OfficeStore, taskFromRow } from './store.js';
import { resultLineage } from './result-lineage.js';

export interface ManagerRuntimeContext {
  desktopWorkflowCount: number;
  desktopBuildDefinitionSummary?: {
    latestTaskBuildCount: number;
    currentDefinitionCount: number;
    changedDefinitionCount: number;
    unknownDefinitionCount: number;
    unavailableDefinitionCount: number;
    definitionReviewRequiredCount: number;
    priorWorkflowCount: number;
    unconfirmedStopWorkflowCount: number;
    policy: string;
  };
  pendingLocalToolCount: number;
  desktopWorkflowsExcerptFirst12: Array<Record<string, unknown>>;
  pendingLocalToolsExcerptFirst12: Array<Record<string, unknown>>;
}

const excerpt = (value: unknown, limit: number) => String(value ?? '').slice(0, limit);
function safeErrorExcerpt(value: unknown) {
  // Provider errors are already normalized at ingestion. Redact recognizable
  // credential patterns again before sharing an error with the manager model.
  return excerpt(value, 2_000)
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/\bAIza[A-Za-z0-9_-]{20,}/g, '[REDACTED]')
    .slice(0, 800);
}

/** Shrink generated excerpts, never the owner's instructions or project goal. */
export function fitManagerSnapshot(serialized: string, maxChars: number) {
  if (serialized.length <= maxChars) return serialized;
  const snapshot = JSON.parse(serialized) as Record<string, unknown>;
  snapshot.contextBudgetLimited = true;
  const arrays = Object.keys(snapshot).filter((key) => key.includes('Excerpt') && Array.isArray(snapshot[key]));
  const attention = new Set(['pendingApprovalsExcerptFirst12', 'recentFailedRunsExcerptFirst8', 'activeRunAttentionExcerptFirst8', 'incompleteOutputRunsExcerptFirst8', 'workersNeedingAttentionExcerptFirst12', 'externalTestRunsExcerptFirst12', 'desktopWorkflowsExcerptFirst12', 'pendingLocalToolsExcerptFirst12']);
  const categories = Object.fromEntries([...attention].map((key) => [key, (snapshot[key] as unknown[] | undefined)?.length ?? 0]));
  const encode = () => JSON.stringify(snapshot);
  let result = encode();
  for (const preserveAttention of [true, false]) {
    while (result.length > maxChars) {
      const key = arrays.filter((key) => (snapshot[key] as unknown[]).length > (preserveAttention && attention.has(key) ? 1 : 0)).sort((a, b) => JSON.stringify(snapshot[b]).length - JSON.stringify(snapshot[a]).length)[0];
      if (!key) break;
      (snapshot[key] as unknown[]).pop(); result = encode();
    }
    if (result.length <= maxChars) return result;
  }
  const desktop = { desktopWorkflowCount: snapshot.desktopWorkflowCount, pendingLocalToolCount: snapshot.pendingLocalToolCount, desktopBuildDefinitionSummary: snapshot.desktopBuildDefinitionSummary };
  const compact = { contextBudgetLimited: true, workerCount: snapshot.workerCount, pendingApprovalCount: snapshot.pendingApprovalCount, workersNeedingAttentionCount: snapshot.workersNeedingAttentionCount, resultCounts: snapshot.resultCounts, currentResultCounts: snapshot.currentResultCounts, historicalResultCounts: snapshot.historicalResultCounts, resultReviewPolicy: snapshot.resultReviewPolicy, incompleteOutputCurrentWorkerCount: snapshot.incompleteOutputCurrentWorkerCount, outputIntegrityPolicy: snapshot.outputIntegrityPolicy, externalTest: snapshot.externalTest, attentionExcerptCategoriesAvailable: categories, ...desktop };
  const minimal = JSON.stringify(compact);
  if (minimal.length <= maxChars) return minimal;
  const countsOnly = JSON.stringify({ contextBudgetLimited: true, pendingApprovalCount: snapshot.pendingApprovalCount, workersNeedingAttentionCount: snapshot.workersNeedingAttentionCount, ...desktop });
  if (countsOnly.length <= maxChars) return countsOnly;
  const definitions = snapshot.desktopBuildDefinitionSummary as Record<string, unknown> | undefined;
  const essential = JSON.stringify({ contextBudgetLimited: true, pendingApprovalCount: snapshot.pendingApprovalCount, workersNeedingAttentionCount: snapshot.workersNeedingAttentionCount, pendingLocalToolCount: snapshot.pendingLocalToolCount,
    ...(definitions ? { desktopBuildDefinitionSummary: { definitionReviewRequiredCount: definitions.definitionReviewRequiredCount, unconfirmedStopWorkflowCount: definitions.unconfirmedStopWorkflowCount, policy: 'A definition-review count requires fresh build review. Artifact acceptance is separate from current goal fulfillment.' } } : {}) });
  if (essential.length <= maxChars) return essential;
  const smallest = JSON.stringify({ contextBudgetLimited: true, pendingApprovalCount: snapshot.pendingApprovalCount, workersNeedingAttentionCount: snapshot.workersNeedingAttentionCount });
  return smallest.length <= maxChars ? smallest : '';
}

/** Deliberately uses status summaries, never other workers' message histories. */
export async function managerSnapshot(store: OfficeStore, projectId: string, project: Project, workers: Worker[], runtimeContext?: ManagerRuntimeContext) {
  const lineage = resultLineage(store, projectId);
  const [taskRows, taskCounts, pending, failed, activeAttention, incomplete, results, resultCounts, feedback, externalRuns, externalCounts, readiness] = await Promise.all([
    store.collection('tasks', projectId, 20),
    store.all(`SELECT t.status,count(*) AS count FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.project_id=? AND p.owner_id=? GROUP BY t.status`, [projectId, store.ownerId]),
    store.all(`SELECT a.id,a.task_id,a.worker_id,a.title,a.description,t.title AS task_title,t.description AS task_description,w.name AS worker_name,w.role AS worker_role FROM approvals a JOIN projects p ON p.id=a.project_id JOIN tasks t ON t.project_id=a.project_id AND t.id=a.task_id LEFT JOIN workers w ON w.project_id=a.project_id AND w.id=a.worker_id WHERE a.project_id=? AND p.owner_id=? AND a.status='pending' ORDER BY a.created_at DESC,a.id DESC LIMIT 12`, [projectId, store.ownerId]),
    store.all(`SELECT r.id,r.worker_id,r.task_id,r.status,r.error,r.created_at,r.finished_at,w.name AS worker_name,t.title AS task_title,t.description AS task_description FROM runs r JOIN projects p ON p.id=r.project_id JOIN workers w ON w.project_id=r.project_id AND w.id=r.worker_id LEFT JOIN tasks t ON t.project_id=r.project_id AND t.id=r.task_id WHERE r.project_id=? AND p.owner_id=? AND r.status IN ('failed','cancelled') ORDER BY r.created_at DESC,r.id DESC LIMIT 8`, [projectId, store.ownerId]),
    store.all(`SELECT r.id,r.worker_id,r.task_id,r.status,r.error,w.name AS worker_name,t.title AS task_title FROM runs r JOIN projects p ON p.id=r.project_id JOIN workers w ON w.project_id=r.project_id AND w.id=r.worker_id LEFT JOIN tasks t ON t.project_id=r.project_id AND t.id=r.task_id WHERE r.project_id=? AND p.owner_id=? AND r.status IN ('starting','running') AND r.error IS NOT NULL AND length(trim(r.error))>0 ORDER BY COALESCE(r.last_polled_at,r.created_at) DESC,r.id DESC LIMIT 8`, [projectId, store.ownerId]),
    store.all(`SELECT r.id,r.worker_id,r.task_id,r.status,r.error,r.created_at,r.finished_at,w.name AS worker_name,t.title AS task_title,count(*) OVER() AS total_count,r.id=(SELECT newest.id FROM runs newest WHERE newest.project_id=r.project_id AND newest.worker_id=r.worker_id ORDER BY newest.created_at DESC,newest.rowid DESC LIMIT 1) AS is_latest_worker_run FROM runs r JOIN projects p ON p.id=r.project_id JOIN workers w ON w.project_id=r.project_id AND w.id=r.worker_id LEFT JOIN tasks t ON t.project_id=r.project_id AND t.id=r.task_id WHERE r.project_id=? AND p.owner_id=? AND r.status='completed' AND instr(r.error,?)=1 ORDER BY r.created_at DESC,r.rowid DESC LIMIT 8`, [projectId, store.ownerId, OUTPUT_INCOMPLETE_PREFIX]),
    store.all(`${lineage.sql} SELECT r.id,r.title,r.kind,r.status,r.worker_id,r.task_id,r.run_id,r.file_id,r.supersedes_result_id,lineage.replacement_result_id,lineage.superseded_by_result_id FROM project_results r JOIN projects p ON p.id=r.project_id LEFT JOIN result_lineage lineage ON lineage.id=r.id WHERE r.project_id=? AND p.owner_id=? ORDER BY r.updated_at DESC,r.id DESC LIMIT 12`, [...lineage.values, projectId, store.ownerId]),
    store.all(`${lineage.sql} SELECT r.status,count(*) AS count,sum(CASE WHEN lineage.superseded_by_result_id IS NULL THEN 1 ELSE 0 END) AS current_count,sum(CASE WHEN lineage.superseded_by_result_id IS NOT NULL THEN 1 ELSE 0 END) AS historical_count FROM project_results r JOIN projects p ON p.id=r.project_id LEFT JOIN result_lineage lineage ON lineage.id=r.id WHERE r.project_id=? AND p.owner_id=? GROUP BY r.status`, [...lineage.values, projectId, store.ownerId]),
    store.all(`${lineage.sql} SELECT f.id,f.result_id,f.content,r.title AS result_title,lineage.superseded_by_result_id FROM result_feedback f JOIN projects p ON p.id=f.project_id JOIN project_results r ON r.id=f.result_id AND r.project_id=f.project_id LEFT JOIN result_lineage lineage ON lineage.id=r.id WHERE f.project_id=? AND p.owner_id=? ORDER BY f.created_at DESC,f.id DESC LIMIT 8`, [...lineage.values, projectId, store.ownerId]),
    store.all(`SELECT r.id,r.worker_id,r.task_id,r.status,r.error,r.result_id,r.created_at,r.finished_at,w.name AS worker_name,t.title AS task_title FROM external_test_runs r JOIN external_test_offices e ON e.project_id=r.project_id JOIN projects p ON p.id=e.project_id AND p.owner_id=e.owner_id JOIN workers w ON w.id=r.worker_id AND w.project_id=r.project_id LEFT JOIN tasks t ON t.id=r.task_id AND t.project_id=r.project_id WHERE r.project_id=? AND p.owner_id=? ORDER BY CASE WHEN r.status='working' THEN 0 WHEN r.status IN ('failed','expired') THEN 1 ELSE 2 END,r.created_at DESC,r.id DESC LIMIT 12`, [projectId, store.ownerId]),
    store.all(`SELECT r.status,count(*) AS count FROM external_test_runs r JOIN external_test_offices e ON e.project_id=r.project_id JOIN projects p ON p.id=e.project_id AND p.owner_id=e.owner_id WHERE r.project_id=? AND p.owner_id=? GROUP BY r.status`, [projectId, store.ownerId]),
    store.all(`SELECT w.id AS worker_id,c.id AS connection_id,c.status AS connection_status,c.models_json,(SELECT r.status FROM runs r WHERE r.project_id=w.project_id AND r.worker_id=w.id ORDER BY r.created_at DESC,r.rowid DESC LIMIT 1) AS latest_run_status,(SELECT r.error FROM runs r WHERE r.project_id=w.project_id AND r.worker_id=w.id ORDER BY r.created_at DESC,r.rowid DESC LIMIT 1) AS latest_run_error FROM workers w JOIN projects p ON p.id=w.project_id LEFT JOIN provider_connections c ON c.id=w.connection_id AND c.owner_id=p.owner_id WHERE w.project_id=? AND p.owner_id=?`, [projectId, store.ownerId]),
  ]);
  const readinessByWorker = new Map(readiness.map(row => [String(row.worker_id), row]));
  function readinessReasons(worker: Worker) {
    const reasons: string[] = [], row = readinessByWorker.get(worker.id);
    if (row?.latest_run_status === 'cancelled') reasons.push('last_run_cancelled');
    if (row?.latest_run_status === 'completed' && isIncompleteOutputWarning(typeof row.latest_run_error === 'string' ? row.latest_run_error : null)) reasons.push('output_incomplete');
    if (project.isTestOffice) return reasons;
    if (!worker.connectionId || !worker.model.trim()) reasons.push('provider_or_model_not_configured');
    else if (!row?.connection_id || row.connection_status !== 'connected') reasons.push('connection_needs_attention');
    else if (['desktop-codex', 'desktop-claude', 'ollama'].includes(worker.runtime)) {
      // Native inventories are verified by the local host. API catalogs may be
      // incomplete and must not disqualify a custom API model identifier.
      try {
        const models: unknown = JSON.parse(String(row.models_json));
        if (!Array.isArray(models) || models.length === 0 || !models.every(model => typeof model === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,199}$/.test(model) && model.split('/').every(part => part !== '' && part !== '.' && part !== '..'))) reasons.push('native_model_inventory_unavailable');
        else if (!models.includes(worker.model)) reasons.push('model_not_in_native_inventory');
      } catch { reasons.push('native_model_inventory_unavailable'); }
    }
    return reasons;
  }
  const blocked = workers.filter((worker) => ['error', 'waiting_approval', 'paused'].includes(worker.status) || readinessReasons(worker).length > 0);
  const excerpts: Record<string, unknown[]> = {
    ...(runtimeContext ? { desktopWorkflowsExcerptFirst12: runtimeContext.desktopWorkflowsExcerptFirst12, pendingLocalToolsExcerptFirst12: runtimeContext.pendingLocalToolsExcerptFirst12 } : {}),
    rosterExcerptFirst20: workers.slice(0, 20).map(({ name, role, jobTitle, department, workspace, reportingManagerId, status, currentTask }) => ({ name: excerpt(name, 80), role: excerpt(role, 80), jobTitle: excerpt(jobTitle, 100), department: excerpt(department, 100), workspace: excerpt(workspace, 100), reportingManagerId, status, currentTask: currentTask === null ? null : excerpt(currentTask, 120) })),
    recentTasksExcerptFirst20: taskRows.map(taskFromRow).map(({ title, description, status, workerId }) => ({ title: excerpt(title, 180), description: excerpt(description, 160), status, workerId })),
    pendingApprovalsExcerptFirst12: pending.map((approval) => ({ approvalId: approval.id, taskId: approval.task_id, workerId: approval.worker_id, title: excerpt(approval.title, 180), description: excerpt(approval.description, 480), task: { title: excerpt(approval.task_title, 180), description: excerpt(approval.task_description, 160) }, worker: { name: excerpt(approval.worker_name, 80), role: excerpt(approval.worker_role, 80) } })),
    recentFailedRunsExcerptFirst8: failed.map((run) => ({ runId: run.id, workerId: run.worker_id, workerName: excerpt(run.worker_name, 80), taskId: run.task_id, task: run.task_id === null ? null : { title: excerpt(run.task_title, 180), description: excerpt(run.task_description, 160) }, status: run.status, error: safeErrorExcerpt(run.error), createdAt: run.created_at, finishedAt: run.finished_at })),
    activeRunAttentionExcerptFirst8: activeAttention.map((run) => ({ runId: run.id, workerId: run.worker_id, workerName: excerpt(run.worker_name, 80), task: run.task_id === null ? null : { id: run.task_id, title: excerpt(run.task_title, 180) }, status: run.status, error: safeErrorExcerpt(run.error) })),
    incompleteOutputRunsExcerptFirst8: incomplete.map(run => ({ runId: run.id, workerId: run.worker_id, workerName: excerpt(run.worker_name, 80), task: run.task_id === null ? null : { id: run.task_id, title: excerpt(run.task_title, 180) }, status: run.status, outputIncomplete: true, warning: safeErrorExcerpt(run.error), attentionScope: Number(run.is_latest_worker_run) ? 'current_attention' : 'historical_diagnostic', createdAt: run.created_at, finishedAt: run.finished_at })),
    resultsMetadataExcerptFirst12: results.map((result) => ({ resultId: result.id, title: excerpt(result.title, 180), kind: result.kind, status: result.status, reviewScope: result.superseded_by_result_id ? 'historical' : 'current', supersedesResultId: result.supersedes_result_id, replacementResultId: result.replacement_result_id, supersededByResultId: result.superseded_by_result_id, workerId: result.worker_id, taskId: result.task_id, runId: result.run_id, fileId: result.file_id })),
    sharedResultFeedbackExcerptFirst8: feedback.map((item) => ({ feedbackId: item.id, resultId: item.result_id, resultTitle: excerpt(item.result_title, 180), content: excerpt(item.content, 500), reviewScope: item.superseded_by_result_id ? 'historical' : 'current', supersededByResultId: item.superseded_by_result_id })),
    externalTestRunsExcerptFirst12: externalRuns.map(run => ({ runId: run.id, workerId: run.worker_id, workerName: excerpt(run.worker_name, 80), task: run.task_id === null ? null : { id: run.task_id, title: excerpt(run.task_title, 180) }, status: run.status, error: safeErrorExcerpt(run.error), resultId: run.result_id, executionSource: 'chatgpt_assisted_test', modelId: null, modelIdVerified: false, createdAt: run.created_at, finishedAt: run.finished_at })),
    workersNeedingAttentionExcerptFirst12: blocked.slice(0, 12).map((worker) => ({ workerId: worker.id, name: excerpt(worker.name, 80), role: excerpt(worker.role, 80), status: worker.status, currentTask: worker.currentTask === null ? null : excerpt(worker.currentTask, 120), reasons: [worker.status === 'waiting_approval' ? project.isTestOffice ? 'waiting_for_owner_test_task_approval' : 'waiting_for_approval_or_provider_action' : null, worker.status === 'error' ? project.isTestOffice ? 'assisted_test_failed_or_expired' : 'last_run_failed' : null, worker.status === 'paused' ? 'new_work_paused' : null, ...readinessReasons(worker)].filter((reason) => reason !== null) })),
  };
  const currentResultCounts = resultCounts.filter(row => Number(row.current_count) > 0).map(row => ({ status: row.status, count: row.current_count }));
  const snapshot = { ...(runtimeContext ? { desktopWorkflowCount: runtimeContext.desktopWorkflowCount, pendingLocalToolCount: runtimeContext.pendingLocalToolCount, ...(runtimeContext.desktopBuildDefinitionSummary ? { desktopBuildDefinitionSummary: runtimeContext.desktopBuildDefinitionSummary } : {}) } : {}), office: project.name, workerCount: project.workerCount, pendingApprovalCount: project.pendingApprovalCount, workersNeedingAttentionCount: blocked.length, taskCounts, resultCounts: currentResultCounts, currentResultCounts, allResultCounts: resultCounts.map(row => ({ status: row.status, count: row.count })), historicalResultCounts: resultCounts.filter(row => Number(row.historical_count) > 0).map(row => ({ status: row.status, count: row.historical_count })), resultReviewPolicy: 'resultCounts and currentResultCounts count current artifact lineage, not fulfillment of a revised task or project goal. For local builds, use desktopBuildDefinitionSummary and each workflow\'s buildDefinitionScope and taskWorkflowScope before reporting delivery. allResultCounts and historicalResultCounts are lineage history totals. A Result or feedback with reviewScope=historical has an explicitly linked accepted newer version; that field concerns replacement lineage only. Draft replacements do not close earlier requests. Titles and prose do not establish replacement relationships.', incompleteOutputHistoryCount: Number(incomplete[0]?.total_count ?? 0), incompleteOutputCurrentWorkerCount: workers.filter(worker => readinessReasons(worker).includes('output_incomplete')).length, outputIntegrityPolicy: 'Run completed/task done records response completion, not a verified usable product. outputIncomplete=true or output_incomplete means partial, missing or token-limited output that requires review/repair. Historical diagnostic warnings remain history; use the latest worker attention and current result reviews for current blockers.', externalTest: project.isTestOffice ? { executionSource: 'chatgpt_assisted_test', modelId: null, modelIdVerified: false, runCounts: externalCounts } : null, ...excerpts };
  let serialized = JSON.stringify(snapshot);
  // Keep the generated prompt within the provider's current-user-message budget,
  // including adversarial strings that expand when JSON-escaped. Preserve at
  // least one item from each nonempty attention category.
  while (serialized.length > 48_000) {
    const largest = Object.keys(excerpts).filter((key) => excerpts[key]!.length > 1).sort((a, b) => JSON.stringify(excerpts[b]).length - JSON.stringify(excerpts[a]).length)[0];
    if (!largest) break;
    excerpts[largest]!.pop();
    serialized = JSON.stringify(snapshot);
  }
  return serialized;
}
