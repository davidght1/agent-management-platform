import type { Approval, Run, Task, Worker } from '@amp/office-contracts';
import { beginRun, type ProviderDependencies } from './runs.js';
import { approvalFromRow, identifier, OfficeStore, runFromRow, stamp, type Row } from './store.js';
import { ApiFault, type OfficeEnv } from './types.js';

type TaskRunOutcome = { approval: Approval } | { run: Run };
interface TaskRunRequest { requestId: string; expectedUpdatedAt?: string | undefined; }
const changed = () => new ApiFault(409, 'task_changed', 'This task or its execution settings changed. Load the latest task before starting work.');

async function definitionHash(task: Task, worker: Worker) {
  // State transitions made by this submission are not a new task definition.
  const value = JSON.stringify({ taskId: task.id, title: task.title, description: task.description, requiresApproval: task.requiresApproval, workerId: worker.id, name: worker.name, role: worker.role, instructions: worker.instructions, connectionId: worker.connectionId, runtime: worker.runtime, model: worker.model });
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, '0')).join('');
}
async function receipt(store: OfficeStore, projectId: string, requestId: string) {
  return store.first(`SELECT q.* FROM task_run_requests q JOIN projects p ON p.id=q.project_id WHERE q.project_id=? AND q.request_id=? AND p.owner_id=?`, [projectId, requestId, store.ownerId]);
}
function assertSameRequest(row: Row, input: TaskRunRequest, task: Task, hash: string) {
  if (row.task_id !== task.id || (row.expected_updated_at ?? null) !== (input.expectedUpdatedAt ?? null)) throw new ApiFault(409, 'request_conflict', 'This request identifier was already used for a different task submission.');
  if (row.invalidated_at !== null || row.input_hash !== hash) throw changed();
}
async function bindOutcome(store: OfficeStore, projectId: string, input: TaskRunRequest, row: Row, outcome: { approval: Row } | { run: Run }) {
  const result = await store.exec(`UPDATE task_run_requests SET approval_id=?,run_id=? WHERE project_id=? AND request_id=? AND claim_id=? AND invalidated_at IS NULL AND approval_id IS NULL AND run_id IS NULL AND EXISTS(SELECT 1 FROM projects p WHERE p.id=task_run_requests.project_id AND p.owner_id=?)`, ['approval' in outcome ? outcome.approval.id : null, 'run' in outcome ? outcome.run.id : null, projectId, input.requestId, row.claim_id, store.ownerId]);
  if (!result.meta.changes) {
    const current = await receipt(store, projectId, input.requestId);
    if (!current || current.invalidated_at !== null || current.approval_id !== ('approval' in outcome ? outcome.approval.id : null) || current.run_id !== ('run' in outcome ? outcome.run.id : null)) throw changed();
  }
}
async function replay(store: OfficeStore, projectId: string, input: TaskRunRequest, task: Task, row: Row): Promise<TaskRunOutcome> {
  if (row.approval_id) {
    const approval = await store.first(`SELECT a.* FROM approvals a JOIN task_run_requests q ON q.project_id=a.project_id AND q.approval_id=a.id JOIN projects p ON p.id=q.project_id WHERE q.project_id=? AND q.request_id=? AND q.claim_id=? AND q.invalidated_at IS NULL AND p.owner_id=?`, [projectId, input.requestId, row.claim_id, store.ownerId]);
    if (!approval) throw changed();
    return { approval: approvalFromRow(approval) };
  }
  if (row.run_id) {
    const run = await store.first(`SELECT r.* FROM runs r JOIN task_run_requests q ON q.project_id=r.project_id AND q.run_id=r.id JOIN projects p ON p.id=q.project_id WHERE q.project_id=? AND q.request_id=? AND q.claim_id=? AND q.invalidated_at IS NULL AND p.owner_id=?`, [projectId, input.requestId, row.claim_id, store.ownerId]);
    if (!run) throw changed();
    return { run: runFromRow(run) };
  }
  // Recover only an exact durably-created run, never an arbitrary current proposal.
  const existing = await store.first(`SELECT r.* FROM runs r JOIN projects p ON p.id=r.project_id JOIN task_run_requests q ON q.project_id=r.project_id AND q.request_id=r.request_id AND q.claim_id=? AND q.invalidated_at IS NULL JOIN messages m ON m.run_id=r.id AND m.project_id=r.project_id AND m.role='user' WHERE r.project_id=? AND r.task_id=? AND r.worker_id=? AND r.request_id=? AND p.owner_id=? AND m.content=? LIMIT 1`, [row.claim_id, projectId, task.id, row.worker_id, input.requestId, store.ownerId, `Task: ${task.title}\n\n${task.description}`]);
  if (existing) {
    const outcome = { run: runFromRow(existing) }; await bindOutcome(store, projectId, input, row, outcome); return outcome;
  }
  throw new ApiFault(409, 'task_request_in_progress', 'This task submission has not finished recording. Refresh the task and review its existing approvals before making another submission. Retrying this request will not start additional work.');
}

/** A lost HTTP response cannot turn an approval request into a second submission. */
export async function runTaskRequest(store: OfficeStore, env: OfficeEnv, dependencies: ProviderDependencies, projectId: string, taskId: string, input: TaskRunRequest): Promise<TaskRunOutcome> {
  const task = await store.task(projectId, taskId), project = await store.project(projectId);
  if (project.isTestOffice) throw new ApiFault(409, 'external_test_office', 'This is a ChatGPT-assisted test office. Use its connected ChatGPT test connector; provider API runs are disabled here.');
  const prior = await receipt(store, projectId, input.requestId);
  if (prior && prior.task_id !== task.id) throw new ApiFault(409, 'request_conflict', 'This request identifier was already used for another task.');
  if (!task.workerId) { if (prior) throw changed(); throw new ApiFault(409, 'worker_required', 'Assign a worker to this task first.'); }
  const worker = await store.worker(projectId, task.workerId), hash = await definitionHash(task, worker);
  if (prior) { assertSameRequest(prior, input, task, hash); return replay(store, projectId, input, task, prior); }
  if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== task.updatedAt) throw changed();
  if (project.archived) throw new ApiFault(409, 'office_archived', 'Restore this office before starting work.');
  const claimId = identifier(), now = stamp();
  const claim = await store.exec(`INSERT OR IGNORE INTO task_run_requests(project_id,request_id,claim_id,task_id,worker_id,expected_updated_at,input_hash,created_at) SELECT p.id,?,?,?,?,?,?,? FROM projects p JOIN tasks t ON t.project_id=p.id JOIN workers w ON w.project_id=p.id AND w.id=t.worker_id WHERE p.id=? AND p.owner_id=? AND p.archived=0 AND t.id=? AND t.updated_at=? AND t.title=? AND t.description=? AND t.requires_approval=? AND w.id=? AND w.name=? AND w.role=? AND w.instructions=? AND w.connection_id IS ? AND w.runtime=? AND w.model=?`, [input.requestId, claimId, task.id, worker.id, input.expectedUpdatedAt ?? null, hash, now, projectId, store.ownerId, task.id, task.updatedAt, task.title, task.description, Number(task.requiresApproval), worker.id, worker.name, worker.role, worker.instructions, worker.connectionId, worker.runtime, worker.model]);
  const claimed = await receipt(store, projectId, input.requestId);
  if (!claimed) throw changed();
  assertSameRequest(claimed, input, task, hash);
  if (!claim.meta.changes || claimed.claim_id !== claimId) return replay(store, projectId, input, task, claimed);
  let result: Awaited<ReturnType<typeof beginRun>>;
  try { result = await beginRun(store, env, dependencies, projectId, worker, `Task: ${task.title}\n\n${task.description}`, input.requestId, task); }
  catch (error) {
    // Preflight failures have no outcome. Preserve any actual run if one was created.
    await store.exec(`DELETE FROM task_run_requests WHERE project_id=? AND request_id=? AND claim_id=? AND approval_id IS NULL AND run_id IS NULL AND NOT EXISTS(SELECT 1 FROM runs r WHERE r.project_id=task_run_requests.project_id AND r.worker_id=task_run_requests.worker_id AND r.task_id=task_run_requests.task_id AND r.request_id=task_run_requests.request_id) AND EXISTS(SELECT 1 FROM projects p WHERE p.id=task_run_requests.project_id AND p.owner_id=?)`, [projectId, input.requestId, claimId, store.ownerId]);
    throw error;
  }
  await bindOutcome(store, projectId, input, claimed, result);
  return 'approval' in result ? { approval: approvalFromRow(result.approval) } : result;
}
