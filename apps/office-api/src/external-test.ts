import { z } from 'zod';
import type { ExternalTestRunView, TestOfficeInfo, Worker } from '@amp/office-contracts';
import { ApiFault } from './types.js';
import { approvalFromRow, identifier, OfficeStore, stamp, taskFromRow, type Row } from './store.js';
import { contextFor, prepareTaskApproval, proposalHash } from './runs.js';
import { managerSnapshot } from './manager.js';

export const EXECUTION_SOURCE = 'chatgpt_assisted_test' as const;
const MODEL_LABEL = 'ChatGPT-assisted test';
const id = z.string().uuid();
const requestId = z.string().min(1).max(128);
const bytes = (limit: number) => z.string().refine((value) => new TextEncoder().encode(value).length <= limit);
const projectInput = z.object({ projectId: id }).strict();
const workerInput = projectInput.extend({ workerId: id }).strict();
const taskInput = projectInput.extend({ taskId: id }).strict();
export const externalTestSchemas = {
  office_test_list: z.object({}).strict(),
  office_test_create: z.object({ name: z.string().trim().min(1).max(160), goal: bytes(32_000).optional(), requestId }).strict(),
  office_test_create_task: workerInput.extend({ title: z.string().trim().min(1).max(240), description: bytes(32_000).optional(), requiresApproval: z.boolean().default(true) }).strict(),
  office_test_get_status: projectInput,
  office_test_read_worker_context: workerInput,
  office_test_prepare_approval: taskInput,
  office_test_claim_task: taskInput.extend({ requestId }).strict(),
  office_test_submit_reply: projectInput.extend({ runId: id, leaseToken: z.string().uuid(), status: z.enum(['completed', 'failed']), content: bytes(80_000).refine((value) => value.trim().length > 0) }).strict(),
  office_test_save_result: projectInput.extend({ runId: id, title: z.string().trim().min(1).max(160), kind: z.enum(['code', 'document', 'report', 'other']) }).strict(),
  office_test_finish: projectInput,
};
export type ExternalTestToolName = keyof typeof externalTestSchemas;
export const externalTestDescriptions: Record<ExternalTestToolName, string> = {
  office_test_list: 'List only your assisted-test office metadata. This read-only call verifies authenticated access without creating or changing any office.',
  office_test_create: 'Create a separate test-only office with Manager, Builder and Tester. No provider keys or paid inference are used. Reuse requestId to retry safely.',
  office_test_create_task: 'Create a task only in an owned assisted-test office. Tasks require the human owner’s approval by default; explicitly false is for authorized test work without external costs.',
  office_test_get_status: 'Read owned test-office statuses, task/approval IDs and result metadata. Other workers’ private conversations and reply bodies are excluded.',
  office_test_read_worker_context: 'Read only the selected test worker’s conversation plus explicitly shared project context and safe Manager status summaries.',
  office_test_prepare_approval: 'Prepare or reuse a concrete test-task proposal for the human owner to approve in the website. This tool cannot approve or execute it.',
  office_test_claim_task: 'Claim an eligible test task for ten minutes and receive its isolated worker context. Required approvals must already be granted by the human owner. A retry rotates the lease token.',
  office_test_submit_reply: 'Submit the current assistant’s actual completed/failed test reply with its lease token. Exact model identity is unverified. No provider execution is represented.',
  office_test_save_result: 'Explicitly adopt a completed assisted-test reply as a project result for human review. No URLs are fetched and no real website deployment is claimed.',
  office_test_finish: 'Close an owned test session when no test run is active. Its office and history remain stored; it cannot be converted to a normal office.',
};
const digest = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), (byte) => byte.toString(16).padStart(2, '0')).join('');
const nullable = (value: unknown) => value == null ? null : String(value);
function runView(row: Row): ExternalTestRunView {
  return { id: String(row.id), projectId: String(row.project_id), workerId: String(row.worker_id), taskId: nullable(row.task_id), approvalId: nullable(row.approval_id), executionSource: EXECUTION_SOURCE, modelId: null, status: String(row.status) as ExternalTestRunView['status'], output: String(row.output ?? ''), error: nullable(row.error), resultId: nullable(row.result_id), createdAt: String(row.created_at), finishedAt: nullable(row.finished_at), leaseExpiresAt: String(row.lease_expires_at) };
}
export async function readExternalTestOffice(store: OfficeStore, projectId: string) {
  return store.first('SELECT t.* FROM external_test_offices t JOIN projects p ON p.id=t.project_id AND p.owner_id=t.owner_id WHERE t.project_id=? AND t.owner_id=?', [projectId, store.ownerId]);
}
async function testOffice(store: OfficeStore, projectId: string, writable = false) {
  const marker = await readExternalTestOffice(store, projectId);
  if (!marker) throw new ApiFault(404, 'test_office_not_found', 'This tool can access only your separate assisted-test offices.');
  const project = await store.project(projectId);
  if (writable && (marker.closed_at !== null || project.archived)) throw new ApiFault(409, 'test_office_closed', 'This test office is closed. Create a separate test session to continue.');
  return { marker, project };
}
function reconcileWorker(store: OfficeStore, projectId: string, workerId: string) {
  return store.statement(`UPDATE workers SET status=CASE WHEN status='paused' THEN 'paused' WHEN EXISTS(SELECT 1 FROM external_test_runs r WHERE r.project_id=workers.project_id AND r.worker_id=workers.id AND r.status='working') THEN 'working' WHEN EXISTS(SELECT 1 FROM approvals a WHERE a.project_id=workers.project_id AND a.worker_id=workers.id AND a.status='pending') THEN 'waiting_approval' WHEN (SELECT r.status FROM external_test_runs r WHERE r.project_id=workers.project_id AND r.worker_id=workers.id ORDER BY r.created_at DESC,r.rowid DESC LIMIT 1) IN ('failed','expired') THEN 'error' ELSE 'idle' END,current_task=CASE WHEN EXISTS(SELECT 1 FROM external_test_runs r WHERE r.project_id=workers.project_id AND r.worker_id=workers.id AND r.status='working') THEN current_task ELSE NULL END WHERE project_id=? AND id=? AND EXISTS(SELECT 1 FROM external_test_offices t JOIN projects p ON p.id=t.project_id AND p.owner_id=t.owner_id WHERE t.project_id=workers.project_id AND t.owner_id=?)`, [projectId, workerId, store.ownerId]);
}
export async function synchronizeExternalTestOffice(store: OfficeStore, projectId: string) {
  if (!await readExternalTestOffice(store, projectId)) return;
  const now = stamp();
  const expired = await store.all(`SELECT r.id,r.task_id,r.worker_id FROM external_test_runs r JOIN external_test_offices o ON o.project_id=r.project_id JOIN projects p ON p.id=o.project_id AND p.owner_id=o.owner_id WHERE r.project_id=? AND o.owner_id=? AND r.status='working' AND r.lease_expires_at<=?`, [projectId, store.ownerId, now]);
  if (expired.length === 0) return;
  const statements: D1PreparedStatement[] = [store.statement(`UPDATE external_test_runs SET status='expired',finished_at=?,error=? WHERE project_id=? AND status='working' AND lease_expires_at<=? AND EXISTS(SELECT 1 FROM external_test_offices o JOIN projects p ON p.id=o.project_id AND p.owner_id=o.owner_id WHERE o.project_id=external_test_runs.project_id AND o.owner_id=?)`, [now, 'The assisted-test lease expired before a reply was submitted. No completion is claimed.', projectId, now, store.ownerId])];
  for (const run of expired) {
    statements.push(store.statement(`UPDATE tasks SET status='failed',updated_at=? WHERE project_id=? AND id=? AND status='running' AND EXISTS(SELECT 1 FROM external_test_runs r WHERE r.id=? AND r.project_id=tasks.project_id AND r.task_id=tasks.id AND r.status='expired') AND NOT EXISTS(SELECT 1 FROM external_test_runs active WHERE active.project_id=tasks.project_id AND active.task_id=tasks.id AND active.status='working') AND EXISTS(SELECT 1 FROM projects p WHERE p.id=tasks.project_id AND p.owner_id=?)`, [now, projectId, run.task_id, run.id, store.ownerId]), reconcileWorker(store, projectId, String(run.worker_id)));
  }
  await store.db.batch(statements);
}
export async function externalTestSummary(store: OfficeStore, projectId: string): Promise<{ office: TestOfficeInfo; runs: ExternalTestRunView[] } | null> {
  const marker = await readExternalTestOffice(store, projectId);
  if (!marker) return null;
  const rows = await store.all(`SELECT r.* FROM external_test_runs r JOIN external_test_offices o ON o.project_id=r.project_id JOIN projects p ON p.id=o.project_id AND p.owner_id=o.owner_id WHERE r.project_id=? AND o.owner_id=? ORDER BY CASE WHEN r.status='working' THEN 0 ELSE 1 END,r.created_at DESC,r.id DESC LIMIT 100`, [projectId, store.ownerId]);
  return { office: { projectId, executionSource: EXECUTION_SOURCE, modelId: null, createdAt: String(marker.created_at), closedAt: nullable(marker.closed_at) }, runs: rows.map(runView) };
}
async function testRun(store: OfficeStore, projectId: string, runId: string) {
  const row = await store.first(`SELECT r.* FROM external_test_runs r JOIN external_test_offices o ON o.project_id=r.project_id JOIN projects p ON p.id=o.project_id AND p.owner_id=o.owner_id WHERE r.id=? AND r.project_id=? AND o.owner_id=?`, [runId, projectId, store.ownerId]);
  if (!row) throw new ApiFault(404, 'test_run_not_found', 'Assisted-test run not found in this office.');
  return row;
}
async function isolatedContext(store: OfficeStore, projectId: string, worker: Worker, suppliedContext?: Awaited<ReturnType<typeof contextFor>>) {
  const project = await store.project(projectId), context = suppliedContext ?? await contextFor(store, projectId, worker);
  const summary = await managerSnapshot(store, projectId, project, await store.workers(projectId));
  return { executionSource: EXECUTION_SOURCE, model: MODEL_LABEL, modelId: null, modelIdVerified: false, worker: { id: worker.id, name: worker.name, role: worker.role, instructions: worker.instructions }, instructions: context.instructions, messages: context.messages, managerStatus: JSON.parse(summary) as Record<string, unknown>, constraints: 'Act only as this target worker in this test office. The reply is supplied by the current assistant; no separate provider model, API execution, deployment or browser test is implied. Submit only work actually performed. Other workers’ private chats are unavailable.' };
}
async function createOffice(store: OfficeStore, input: z.infer<typeof externalTestSchemas.office_test_create>) {
  const previous = await store.first('SELECT t.project_id FROM external_test_offices t JOIN projects p ON p.id=t.project_id AND p.owner_id=t.owner_id WHERE t.owner_id=? AND t.request_id=?', [store.ownerId, input.requestId]);
  if (previous) {
    const project = await store.project(String(previous.project_id));
    if (project.name !== input.name || project.goal !== (input.goal ?? '')) throw new ApiFault(409, 'request_conflict', 'This test-session request ID was already used with different office details.');
    return { project, workers: await store.workers(project.id), office: (await externalTestSummary(store, project.id))!.office };
  }
  const projectId = identifier(), now = stamp(), managerId = identifier();
  const roles = [{ id: managerId, name: 'Manager', role: 'Office manager', department: 'Executive' }, { id: identifier(), name: 'Builder', role: 'Implementation engineer', department: 'Engineering' }, { id: identifier(), name: 'Tester', role: 'Quality assurance', department: 'Quality Assurance' }];
  try {
    await store.db.batch([
      store.statement('INSERT INTO projects(id,owner_id,name,description,goal,theme,categories_json,archived,created_at,updated_at) VALUES(?,?,?,?,?,?,?,0,?,?)', [projectId, store.ownerId, input.name, 'Separate ChatGPT-assisted test office. No API-provider execution or exact model identity is claimed.', input.goal ?? '', 'sage', JSON.stringify(['Assisted test']), now, now]),
      store.statement(`INSERT INTO external_test_offices(project_id,owner_id,request_id,execution_source,created_at,closed_at) VALUES(?,?,?,?,?,NULL)`, [projectId, store.ownerId, input.requestId, EXECUTION_SOURCE, now]),
      ...roles.map((worker, index) => store.statement(`INSERT INTO workers(id,project_id,name,role,job_title,department,reporting_manager_id,workspace,instructions,connection_id,runtime,model,color,avatar,is_manager,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,NULL,'chat',?,?,?,?,'idle',?)`, [worker.id, projectId, worker.name, worker.role, worker.role, worker.department, index === 0 ? null : managerId, index === 0 ? 'CEO' : `A-0${index}`, `Work only as ${worker.name} in this separate assisted-test office. Report evidence, blockers and decisions honestly. Exact model identity is unverified. Never approve actions on behalf of the owner.`, MODEL_LABEL, ['#7c6ee7', '#32a58b', '#d89a42'][index]!, index, Number(index === 0), now])),
      store.statement(`INSERT INTO project_memory(project_id,content,updated_at) VALUES(?,'',?)`, [projectId, now]),
      store.activityStatement(projectId, null, 'test.office_created', 'Assisted-test office created', 'Source: current ChatGPT assistant. No provider connection or API execution is configured.'),
    ]);
  } catch {
    const duplicate = await store.first('SELECT project_id FROM external_test_offices WHERE owner_id=? AND request_id=?', [store.ownerId, input.requestId]);
    if (duplicate) return createOffice(store, input);
    throw new ApiFault(409, 'test_office_conflict', 'The test office could not be created. Retry with the same request ID.');
  }
  return { project: await store.project(projectId), workers: await store.workers(projectId), office: (await externalTestSummary(store, projectId))!.office };
}
async function prepareApproval(store: OfficeStore, projectId: string, taskId: string) {
  await testOffice(store, projectId, true); await synchronizeExternalTestOffice(store, projectId);
  const task = await store.task(projectId, taskId);
  if (!task.requiresApproval) throw new ApiFault(409, 'approval_not_required', 'This test task does not require approval.');
  if (!task.workerId) throw new ApiFault(409, 'worker_required', 'Assign a test worker first.');
  const active = await store.first(`SELECT r.id FROM external_test_runs r JOIN projects p ON p.id=r.project_id WHERE r.project_id=? AND p.owner_id=? AND (r.worker_id=? OR r.task_id=?) AND r.status='working'`, [projectId, store.ownerId, task.workerId, task.id]);
  if (active) throw new ApiFault(409, 'worker_busy', 'Wait for the claimed test task to finish or its lease to expire.');
  const worker = await store.worker(projectId, task.workerId), context = await contextFor(store, projectId, worker);
  let prepared = await prepareTaskApproval(store, projectId, task, worker, context);
  if (prepared.approved && await store.first('SELECT r.id FROM external_test_runs r JOIN projects p ON p.id=r.project_id WHERE r.project_id=? AND p.owner_id=? AND r.approval_id=?', [projectId, store.ownerId, prepared.approved.id])) prepared = await prepareTaskApproval(store, projectId, task, worker, context, true);
  const proposal = prepared.pending ?? prepared.approved;
  if (!proposal) throw new ApiFault(409, 'approval_changed', 'The test task changed. Refresh and prepare its proposal again.');
  return { approval: approvalFromRow(proposal), decisionRequiredFrom: 'human_owner_in_website', executionSource: EXECUTION_SOURCE };
}
async function claimTask(store: OfficeStore, input: z.infer<typeof externalTestSchemas.office_test_claim_task>) {
  await testOffice(store, input.projectId, true); await synchronizeExternalTestOffice(store, input.projectId);
  const task = await store.task(input.projectId, input.taskId);
  if (!task.workerId) throw new ApiFault(409, 'worker_required', 'Assign a test worker first.');
  const worker = await store.worker(input.projectId, task.workerId);
  const previous = await store.first(`SELECT r.* FROM external_test_runs r JOIN projects p ON p.id=r.project_id WHERE r.project_id=? AND r.worker_id=? AND r.request_id=? AND p.owner_id=?`, [input.projectId, worker.id, input.requestId, store.ownerId]);
  if (previous) {
    if (previous.task_id !== task.id) throw new ApiFault(409, 'request_conflict', 'This claim request ID was used for another task.');
    if (previous.status !== 'working') return { run: runView(previous), replay: true };
    const originalContext = await contextFor(store, input.projectId, worker);
    if (await proposalHash(task, worker, originalContext) !== previous.context_hash) throw new ApiFault(409, 'test_context_changed', 'Shared context changed after the claim. Continue only from the original supplied context, or let the lease expire and request a new task.');
    const leaseToken = identifier(), tokenHash = await digest(leaseToken);
    const rotated = await store.exec(`UPDATE external_test_runs SET lease_token_hash=? WHERE id=? AND project_id=? AND status='working' AND lease_expires_at>? AND EXISTS(SELECT 1 FROM projects p WHERE p.id=external_test_runs.project_id AND p.owner_id=?)`, [tokenHash, previous.id, input.projectId, stamp(), store.ownerId]);
    if (!rotated.meta.changes) throw new ApiFault(409, 'test_run_final', 'This test run finished or expired before its lease token could be renewed.');
    return { run: runView(await testRun(store, input.projectId, String(previous.id))), leaseToken, context: await isolatedContext(store, input.projectId, worker, originalContext), task, replay: true };
  }
  if (worker.status === 'paused') throw new ApiFault(409, 'worker_paused', 'The owner paused this test worker.');
  if (!['queued', 'needs_approval'].includes(task.status)) throw new ApiFault(409, 'task_not_queued', 'Only a queued test task can be claimed. Create another task or ask the owner to queue it again.');
  const context = await contextFor(store, input.projectId, worker), hash = await proposalHash(task, worker, context);
  let approval: Row | null = null;
  if (task.requiresApproval) {
    approval = await store.first(`SELECT a.* FROM approvals a JOIN projects p ON p.id=a.project_id WHERE a.project_id=? AND a.task_id=? AND a.worker_id=? AND p.owner_id=? AND a.status='approved' AND a.proposal_hash=? AND a.consumed_run_id IS NULL AND NOT EXISTS(SELECT 1 FROM external_test_runs consumed WHERE consumed.approval_id=a.id) AND NOT EXISTS(SELECT 1 FROM approvals newer WHERE newer.project_id=a.project_id AND newer.task_id=a.task_id AND (newer.created_at>a.created_at OR (newer.created_at=a.created_at AND newer.rowid>a.rowid))) LIMIT 1`, [input.projectId, task.id, worker.id, store.ownerId, hash]);
    if (!approval) throw new ApiFault(409, 'owner_approval_required', 'The human owner must approve the current test-task proposal in the website before it can be claimed.');
  }
  const runId = identifier(), now = stamp(), expires = new Date(Date.now() + 600_000).toISOString(), leaseToken = identifier();
  const tokenHash = await digest(leaseToken), prompt = `Task: ${task.title}\n\n${task.description}`;
  const approvalCheck = approval ? `AND EXISTS(SELECT 1 FROM approvals a WHERE a.id=? AND a.project_id=t.project_id AND a.task_id=t.id AND a.worker_id=w.id AND a.proposal_hash=? AND a.status='approved' AND a.consumed_run_id IS NULL AND NOT EXISTS(SELECT 1 FROM external_test_runs consumed WHERE consumed.approval_id=a.id) AND NOT EXISTS(SELECT 1 FROM approvals newer WHERE newer.project_id=a.project_id AND newer.task_id=a.task_id AND (newer.created_at>a.created_at OR (newer.created_at=a.created_at AND newer.rowid>a.rowid))))` : '';
  try {
    const result = await store.db.batch([
      store.statement(`INSERT INTO external_test_runs(id,project_id,worker_id,task_id,request_id,approval_id,context_hash,input_content,lease_token_hash,lease_expires_at,status,output,error,submission_hash,result_id,exact_model_id,created_at,finished_at) SELECT ?,t.project_id,w.id,t.id,?,?,?,?,?,?,'working','',NULL,NULL,NULL,NULL,?,NULL FROM tasks t JOIN workers w ON w.id=t.worker_id AND w.project_id=t.project_id JOIN external_test_offices o ON o.project_id=t.project_id JOIN projects p ON p.id=o.project_id AND p.owner_id=o.owner_id WHERE t.id=? AND t.project_id=? AND o.owner_id=? AND o.closed_at IS NULL AND p.archived=0 AND t.status IN ('queued','needs_approval') AND t.updated_at=? AND t.requires_approval=? AND w.status<>'paused' AND w.connection_id IS NULL AND w.model=? AND w.instructions=? AND w.role=? AND NOT EXISTS(SELECT 1 FROM external_test_runs active WHERE active.project_id=t.project_id AND (active.worker_id=w.id OR active.task_id=t.id) AND active.status='working') AND NOT EXISTS(SELECT 1 FROM runs normal WHERE normal.project_id=t.project_id AND (normal.worker_id=w.id OR normal.task_id=t.id) AND normal.status IN ('starting','running')) ${approvalCheck}`, [runId, input.requestId, approval?.id ?? null, hash, prompt, tokenHash, expires, now, task.id, input.projectId, store.ownerId, task.updatedAt, Number(task.requiresApproval), MODEL_LABEL, worker.instructions, worker.role, ...(approval ? [approval.id, hash] : [])]),
      store.statement(`UPDATE tasks SET status='running',updated_at=? WHERE id=? AND project_id=? AND EXISTS(SELECT 1 FROM external_test_runs r JOIN projects p ON p.id=r.project_id WHERE r.id=? AND r.task_id=tasks.id AND p.owner_id=?)`, [now, task.id, input.projectId, runId, store.ownerId]),
      store.statement(`UPDATE workers SET status='working',current_task=? WHERE id=? AND project_id=? AND EXISTS(SELECT 1 FROM external_test_runs r JOIN projects p ON p.id=r.project_id WHERE r.id=? AND r.worker_id=workers.id AND p.owner_id=?)`, [task.title.slice(0, 160), worker.id, input.projectId, runId, store.ownerId]),
      store.statement(`INSERT INTO activity(id,project_id,worker_id,kind,title,detail,created_at) SELECT ?,r.project_id,r.worker_id,'test.claimed','Assisted-test task claimed',?,? FROM external_test_runs r JOIN projects p ON p.id=r.project_id WHERE r.id=? AND p.owner_id=?`, [`${runId}:claimed`, 'Source: current ChatGPT assistant; ten-minute test lease. No API-provider inference was started.', now, runId, store.ownerId]),
    ]);
    if (!result[0]?.meta.changes) throw new ApiFault(409, 'test_claim_conflict', 'The worker, task or approval changed, or another test task is already active.');
  } catch (error) {
    if (error instanceof ApiFault) throw error;
    const duplicate = await store.first(`SELECT r.id FROM external_test_runs r JOIN projects p ON p.id=r.project_id WHERE r.project_id=? AND r.worker_id=? AND r.request_id=? AND r.task_id=? AND p.owner_id=?`, [input.projectId, worker.id, input.requestId, task.id, store.ownerId]);
    if (duplicate) return claimTask(store, input);
    throw new ApiFault(409, 'test_claim_conflict', 'This test task or approval is already claimed. Retry the original request ID.');
  }
  return { run: runView(await testRun(store, input.projectId, runId)), leaseToken, context: await isolatedContext(store, input.projectId, worker, context), task: { ...task, status: 'running' } };
}
async function submitReply(store: OfficeStore, input: z.infer<typeof externalTestSchemas.office_test_submit_reply>) {
  await testOffice(store, input.projectId, true); await synchronizeExternalTestOffice(store, input.projectId);
  const run = await testRun(store, input.projectId, input.runId), hash = await digest(input.leaseToken), submission = await digest(JSON.stringify({ status: input.status, content: input.content }));
  if (run.lease_token_hash !== hash) throw new ApiFault(403, 'lease_token_invalid', 'Use the latest claim token for this test run.');
  if (run.status !== 'working') {
    if (run.submission_hash === submission) return { run: runView(run), replay: true };
    throw new ApiFault(409, 'test_run_final', 'This test run is already finished or its lease expired.');
  }
  const now = stamp(), error = input.status === 'failed' ? 'The current assistant reported that this test task could not be completed. Review its worker conversation.' : null;
  const result = await store.db.batch([
    store.statement(`UPDATE external_test_runs SET status=?,output=?,error=?,submission_hash=?,finished_at=? WHERE id=? AND project_id=? AND status='working' AND lease_token_hash=? AND lease_expires_at>? AND EXISTS(SELECT 1 FROM external_test_offices o JOIN projects p ON p.id=o.project_id AND p.owner_id=o.owner_id WHERE o.project_id=external_test_runs.project_id AND o.owner_id=? AND o.closed_at IS NULL)`, [input.status, input.content, error, submission, now, input.runId, input.projectId, hash, now, store.ownerId]),
    store.statement(`INSERT OR IGNORE INTO messages(id,project_id,worker_id,role,content,run_id,created_at) SELECT ?,r.project_id,r.worker_id,'user',r.input_content,NULL,? FROM external_test_runs r JOIN projects p ON p.id=r.project_id WHERE r.id=? AND r.project_id=? AND p.owner_id=? AND r.submission_hash=?`, [`${input.runId}:request`, now, input.runId, input.projectId, store.ownerId, submission]),
    store.statement(`INSERT OR IGNORE INTO messages(id,project_id,worker_id,role,content,run_id,created_at) SELECT ?,r.project_id,r.worker_id,'assistant',r.output,NULL,? FROM external_test_runs r JOIN projects p ON p.id=r.project_id WHERE r.id=? AND r.project_id=? AND p.owner_id=? AND r.submission_hash=?`, [`${input.runId}:reply`, now, input.runId, input.projectId, store.ownerId, submission]),
    store.statement(`UPDATE tasks SET status=?,updated_at=? WHERE id=? AND project_id=? AND status='running' AND EXISTS(SELECT 1 FROM external_test_runs r WHERE r.id=? AND r.task_id=tasks.id AND r.project_id=tasks.project_id AND r.submission_hash=?) AND EXISTS(SELECT 1 FROM projects p WHERE p.id=tasks.project_id AND p.owner_id=?)`, [input.status === 'completed' ? 'done' : 'failed', now, run.task_id, input.projectId, input.runId, submission, store.ownerId]),
    reconcileWorker(store, input.projectId, String(run.worker_id)),
    store.statement(`INSERT OR IGNORE INTO activity(id,project_id,worker_id,kind,title,detail,created_at) SELECT ?,r.project_id,r.worker_id,?,?,?,? FROM external_test_runs r JOIN projects p ON p.id=r.project_id WHERE r.id=? AND r.project_id=? AND p.owner_id=? AND r.submission_hash=?`, [`${input.runId}:submitted`, `test.${input.status}`, input.status === 'completed' ? 'Assisted-test reply completed' : 'Assisted-test task needs attention', 'Source: current ChatGPT assistant. Reply saved in the worker conversation; exact model identity is unverified.', now, input.runId, input.projectId, store.ownerId, submission]),
  ]);
  const after = await testRun(store, input.projectId, input.runId);
  if (!result[0]?.meta.changes && after.submission_hash !== submission) throw new ApiFault(409, 'test_run_final', 'The test lease expired or another reply won. Refresh the test status.');
  return { run: runView(after) };
}
async function saveResult(store: OfficeStore, input: z.infer<typeof externalTestSchemas.office_test_save_result>) {
  await testOffice(store, input.projectId, true);
  const run = await testRun(store, input.projectId, input.runId);
  if (run.status !== 'completed') throw new ApiFault(409, 'test_result_not_ready', 'Only a completed assisted-test reply can be adopted as a result.');
  if (run.result_id) return { resultId: String(run.result_id), executionSource: EXECUTION_SOURCE, replay: true };
  const resultId = identifier(), now = stamp();
  await store.db.batch([
    store.statement(`INSERT INTO project_results(id,project_id,title,kind,status,summary,content,url,worker_id,task_id,run_id,file_id,created_at,updated_at) SELECT ?,r.project_id,?,?,'ready_for_review',?,r.output,NULL,r.worker_id,r.task_id,NULL,NULL,?,? FROM external_test_runs r JOIN external_test_offices o ON o.project_id=r.project_id JOIN projects p ON p.id=o.project_id AND p.owner_id=o.owner_id WHERE r.id=? AND r.project_id=? AND o.owner_id=? AND o.closed_at IS NULL AND p.archived=0 AND r.status='completed' AND r.result_id IS NULL`, [resultId, input.title, input.kind, 'Adopted from a current-ChatGPT assisted test. Exact model identity is unverified; no provider API run or deployment is claimed.', now, now, input.runId, input.projectId, store.ownerId]),
    store.statement(`UPDATE external_test_runs SET result_id=? WHERE id=? AND project_id=? AND result_id IS NULL AND EXISTS(SELECT 1 FROM project_results result JOIN projects p ON p.id=result.project_id WHERE result.id=? AND result.project_id=external_test_runs.project_id AND result.worker_id=external_test_runs.worker_id AND p.owner_id=?)`, [resultId, input.runId, input.projectId, resultId, store.ownerId]),
  ]);
  const saved = await testRun(store, input.projectId, input.runId);
  if (!saved.result_id) throw new ApiFault(409, 'test_result_conflict', 'This test result changed before it could be adopted. Refresh and retry.');
  return { resultId: String(saved.result_id), executionSource: EXECUTION_SOURCE };
}
export async function callExternalTestTool(store: OfficeStore, name: ExternalTestToolName, input: unknown): Promise<unknown> {
  const parsed = externalTestSchemas[name].safeParse(input);
  if (!parsed.success) throw new ApiFault(400, 'invalid_tool_arguments', 'Check the required fields, values and size limits for this test tool.');
  // Parse again with each concrete schema to retain exact input types.
  switch (name) {
    case 'office_test_list': return { offices: await store.all(`SELECT o.project_id AS projectId,p.name,o.execution_source AS executionSource,o.created_at AS createdAt,o.closed_at AS closedAt FROM external_test_offices o JOIN projects p ON p.id=o.project_id AND p.owner_id=o.owner_id WHERE o.owner_id=? ORDER BY o.created_at DESC,o.project_id LIMIT 100`, [store.ownerId]) };
    case 'office_test_create': return createOffice(store, externalTestSchemas.office_test_create.parse(parsed.data));
    case 'office_test_create_task': {
      const value = externalTestSchemas.office_test_create_task.parse(parsed.data); await testOffice(store, value.projectId, true); await store.worker(value.projectId, value.workerId);
      const taskId = identifier(), now = stamp();
      await store.db.batch([store.statement(`INSERT INTO tasks(id,project_id,worker_id,title,description,status,requires_approval,created_at,updated_at) SELECT ?,o.project_id,?,?,?,'queued',?,?,? FROM external_test_offices o JOIN projects p ON p.id=o.project_id AND p.owner_id=o.owner_id WHERE o.project_id=? AND o.owner_id=? AND o.closed_at IS NULL AND p.archived=0`, [taskId, value.workerId, value.title, value.description ?? '', Number(value.requiresApproval), now, now, value.projectId, store.ownerId]), store.activityStatement(value.projectId, value.workerId, 'test.task_created', 'Assisted-test task created', value.title)]);
      return { task: await store.task(value.projectId, taskId), executionSource: EXECUTION_SOURCE };
    }
    case 'office_test_get_status': {
      const value = externalTestSchemas.office_test_get_status.parse(parsed.data); await testOffice(store, value.projectId); await synchronizeExternalTestOffice(store, value.projectId);
      const [summary, workers, tasks, approvals, results] = await Promise.all([externalTestSummary(store, value.projectId), store.workers(value.projectId), store.actionableCollection('tasks', value.projectId, 30), store.actionableCollection('approvals', value.projectId, 30), store.all(`SELECT r.id,r.title,r.kind,r.status,r.worker_id,r.task_id FROM project_results r JOIN projects p ON p.id=r.project_id WHERE r.project_id=? AND p.owner_id=? ORDER BY r.updated_at DESC LIMIT 30`, [value.projectId, store.ownerId])]);
      return { office: summary!.office, workers: workers.map(({ id, name, role, status, currentTask }) => ({ id, name, role, status, currentTask })), tasks: tasks.map(taskFromRow), approvals: approvals.map(approvalFromRow), runs: summary!.runs.map((run) => ({ id: run.id, projectId: run.projectId, workerId: run.workerId, taskId: run.taskId, approvalId: run.approvalId, executionSource: run.executionSource, modelId: null, status: run.status, error: run.error, resultId: run.resultId, createdAt: run.createdAt, finishedAt: run.finishedAt, leaseExpiresAt: run.leaseExpiresAt })), results };
    }
    case 'office_test_read_worker_context': {
      const value = externalTestSchemas.office_test_read_worker_context.parse(parsed.data); await testOffice(store, value.projectId); return isolatedContext(store, value.projectId, await store.worker(value.projectId, value.workerId));
    }
    case 'office_test_prepare_approval': { const value = externalTestSchemas.office_test_prepare_approval.parse(parsed.data); return prepareApproval(store, value.projectId, value.taskId); }
    case 'office_test_claim_task': return claimTask(store, externalTestSchemas.office_test_claim_task.parse(parsed.data));
    case 'office_test_submit_reply': return submitReply(store, externalTestSchemas.office_test_submit_reply.parse(parsed.data));
    case 'office_test_save_result': return saveResult(store, externalTestSchemas.office_test_save_result.parse(parsed.data));
    case 'office_test_finish': {
      const value = externalTestSchemas.office_test_finish.parse(parsed.data); await testOffice(store, value.projectId); await synchronizeExternalTestOffice(store, value.projectId);
      const now = stamp();
      const result = await store.db.batch([
        store.statement(`UPDATE external_test_offices SET closed_at=COALESCE(closed_at,?) WHERE project_id=? AND owner_id=? AND NOT EXISTS(SELECT 1 FROM external_test_runs r WHERE r.project_id=external_test_offices.project_id AND r.status='working') AND EXISTS(SELECT 1 FROM projects p WHERE p.id=external_test_offices.project_id AND p.owner_id=?)`, [now, value.projectId, store.ownerId, store.ownerId]),
        store.statement(`UPDATE workers SET status='paused',current_task=NULL WHERE project_id=? AND EXISTS(SELECT 1 FROM external_test_offices o JOIN projects p ON p.id=o.project_id AND p.owner_id=o.owner_id WHERE o.project_id=workers.project_id AND o.owner_id=? AND o.closed_at IS NOT NULL)`, [value.projectId, store.ownerId]),
      ]);
      if (!result[0]?.meta.changes) throw new ApiFault(409, 'test_runs_active', 'Finish or let active test leases expire before closing the session.');
      return { office: (await externalTestSummary(store, value.projectId))!.office, status: 'closed' };
    }
  }
}
