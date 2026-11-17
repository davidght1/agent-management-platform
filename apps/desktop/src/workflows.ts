import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export type DesktopWorkflowStatus = 'idle' | 'running' | 'waiting_approval' | 'blocked' | 'interrupted' | 'ready_for_review' | 'failed' | 'cancelled';
export interface DesktopWorkflowCheck {
  passed: boolean;
  scope: string;
  detail: string;
  sourceHash?: string;
  artifact?: string;
}
export interface DesktopWorkflow {
  id: string;
  projectId: string;
  workerId: string;
  taskId: string;
  goal: string;
  status: DesktopWorkflowStatus;
  phase: 'idle' | 'dispatching' | 'generating' | 'verifying' | 'stopped';
  attempt: number;
  maxAttempts: number;
  maxDurationMinutes: number;
  runId: string | null;
  approvalId: string | null;
  detail: string;
  checks: Array<DesktopWorkflowCheck & { runId: string; attempt: number; checkedAt: string }>;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  deadlineAt: string | null;
  /** No further work may start while stopping an earlier run is unconfirmed. */
  stopPending: boolean;
  revision: number;
}
export interface DesktopWorkflowScope { projectId: string; workerId: string; taskId: string; }
export interface DesktopWorkflowOptions {
  sqlite: DatabaseSync;
  ownerId: string;
  /** Must verify current ownership, project/task/worker membership and execution definition. */
  validateScope(scope: DesktopWorkflowScope): Promise<{ definitionHash: string; taskDefinitionRevision?: number; projectDefinitionRevision?: number }>;
  dispatch(input: DesktopWorkflowScope & { workflowId: string; requestId: string; prompt: string }): Promise<{ runId: string } | { approvalId: string }>;
  poll(runId: string): Promise<{ status: 'running' | 'completed' | 'failed' | 'cancelled'; output?: string; error?: string }>;
  /** Return actual observed checks only. Model statements are not verification evidence. */
  verify(input: { projectId: string; workerId: string; runId: string }): Promise<DesktopWorkflowCheck>;
  /** Resolve only when this exact run has been confirmed stopped or terminal. */
  cancel(runId: string): Promise<void>;
  now?: () => number;
}
export interface NewDesktopWorkflow extends DesktopWorkflowScope { goal: string; maxAttempts?: number; maxDurationMinutes?: number; }
export class DesktopWorkflowError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 409) { super(message); this.name = 'DesktopWorkflowError'; }
}

interface StoredWorkflow extends DesktopWorkflow { definitionHash: string; taskDefinitionRevision: number | null; projectDefinitionRevision: number | null; requestId: string | null; }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hash = /^[a-f0-9]{64}$/i;
const terminal = new Set<DesktopWorkflowStatus>(['ready_for_review', 'failed', 'cancelled']);
const text = (value: unknown, limit: number) => typeof value === 'string' ? value.slice(0, limit) : '';
const safeDetail = (value: string) => value.replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]').replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED]').replace(/\bAIza[A-Za-z0-9_-]{20,}/g, '[REDACTED]').slice(0, 3_000);
const scopeOf = ({ projectId, workerId, taskId }: DesktopWorkflow): DesktopWorkflowScope => ({ projectId, workerId, taskId });
const view = (workflow: StoredWorkflow): DesktopWorkflow => {
  const result: Partial<StoredWorkflow> = structuredClone(workflow);
  delete result.definitionHash; delete result.taskDefinitionRevision; delete result.projectDefinitionRevision; delete result.requestId;
  return result as DesktopWorkflow;
};

/** Desktop-owned scheduling state. It does not grant task or native tool permissions. */
export function createDesktopWorkflows(options: DesktopWorkflowOptions) {
  const { sqlite, ownerId } = options;
  if (!ownerId || ownerId.length > 255) throw new DesktopWorkflowError('workflow_owner_required', 'A local owner is required.', 400);
  const now = options.now ?? Date.now;
  const stamp = () => new Date(now()).toISOString();
  let pending: Promise<unknown> = Promise.resolve();
  const cancellations = new Set<Promise<unknown>>();
  let disposed = false;
  const exclusive = <T>(operation: () => Promise<T>): Promise<T> => {
    if (disposed) return Promise.reject(new DesktopWorkflowError('workflow_stopped', 'The workflow service is shutting down.', 503));
    const result = pending.then(operation, operation);
    pending = result.then(() => undefined, () => undefined);
    return result;
  };
  sqlite.exec(`CREATE TABLE IF NOT EXISTS desktop_workflows (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, project_id TEXT NOT NULL,
    worker_id TEXT NOT NULL, task_id TEXT NOT NULL, goal TEXT NOT NULL,
    definition_hash TEXT NOT NULL, task_definition_revision INTEGER, project_definition_revision INTEGER, status TEXT NOT NULL, phase TEXT NOT NULL,
    attempt INTEGER NOT NULL, max_attempts INTEGER NOT NULL, max_duration_minutes INTEGER NOT NULL,
    run_id TEXT, approval_id TEXT, request_id TEXT, detail TEXT NOT NULL,
    checks_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    started_at TEXT, deadline_at TEXT, stop_pending INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0
  ); CREATE INDEX IF NOT EXISTS desktop_workflows_owner_project ON desktop_workflows(owner_id,project_id,created_at);
  CREATE UNIQUE INDEX IF NOT EXISTS desktop_workflows_active_task ON desktop_workflows(owner_id,project_id,task_id)
    WHERE status IN ('idle','running','waiting_approval','interrupted');`);
  if (!sqlite.prepare('PRAGMA table_info(desktop_workflows)').all().some(row => row.name === 'stop_pending')) sqlite.exec('ALTER TABLE desktop_workflows ADD COLUMN stop_pending INTEGER NOT NULL DEFAULT 0');
  if (!sqlite.prepare('PRAGMA table_info(desktop_workflows)').all().some(row => row.name === 'task_definition_revision')) sqlite.exec('ALTER TABLE desktop_workflows ADD COLUMN task_definition_revision INTEGER');
  if (!sqlite.prepare('PRAGMA table_info(desktop_workflows)').all().some(row => row.name === 'project_definition_revision')) sqlite.exec('ALTER TABLE desktop_workflows ADD COLUMN project_definition_revision INTEGER');
  // An old process may have dispatched before recording its run ID. Never retry
  // that ambiguous dispatch, or a previously running/verification step, on startup.
  sqlite.prepare(`UPDATE desktop_workflows SET status='interrupted',phase='stopped',detail=?,updated_at=?,revision=revision+1 WHERE owner_id=? AND status='running'`).run('The app stopped during this workflow. Review its exact saved run before continuing; no work was restarted.', stamp(), ownerId);

  function decode(row: Record<string, unknown>): StoredWorkflow {
    return {
      id: String(row.id), projectId: String(row.project_id), workerId: String(row.worker_id), taskId: String(row.task_id), goal: String(row.goal),
      definitionHash: String(row.definition_hash), taskDefinitionRevision: row.task_definition_revision === null ? null : Number(row.task_definition_revision), projectDefinitionRevision: row.project_definition_revision === null ? null : Number(row.project_definition_revision), status: row.status as DesktopWorkflowStatus, phase: row.phase as DesktopWorkflow['phase'],
      attempt: Number(row.attempt), maxAttempts: Number(row.max_attempts), maxDurationMinutes: Number(row.max_duration_minutes),
      runId: row.run_id === null ? null : String(row.run_id), approvalId: row.approval_id === null ? null : String(row.approval_id), requestId: row.request_id === null ? null : String(row.request_id),
      detail: String(row.detail), checks: JSON.parse(String(row.checks_json)) as DesktopWorkflow['checks'],
      createdAt: String(row.created_at), updatedAt: String(row.updated_at), startedAt: row.started_at === null ? null : String(row.started_at), deadlineAt: row.deadline_at === null ? null : String(row.deadline_at), stopPending: Number(row.stop_pending) === 1, revision: Number(row.revision),
    };
  }
  function read(projectId: string, id: string) {
    if (!uuid.test(projectId) || !uuid.test(id)) throw new DesktopWorkflowError('workflow_not_found', 'Workflow not found in this office.', 404);
    const row = sqlite.prepare('SELECT * FROM desktop_workflows WHERE id=? AND project_id=? AND owner_id=?').get(id, projectId, ownerId);
    if (!row) throw new DesktopWorkflowError('workflow_not_found', 'Workflow not found in this office.', 404);
    return decode(row);
  }
  function save(before: StoredWorkflow, patch: Partial<StoredWorkflow>) {
    const next = { ...before, ...patch, updatedAt: new Date(Math.max(now(), Date.parse(before.updatedAt) + 1)).toISOString(), revision: before.revision + 1 };
    const result = sqlite.prepare(`UPDATE desktop_workflows SET status=?,phase=?,attempt=?,run_id=?,approval_id=?,request_id=?,detail=?,checks_json=?,updated_at=?,started_at=?,deadline_at=?,stop_pending=?,revision=? WHERE id=? AND project_id=? AND owner_id=? AND revision=?`).run(next.status, next.phase, next.attempt, next.runId, next.approvalId, next.requestId, next.detail, JSON.stringify(next.checks), next.updatedAt, next.startedAt, next.deadlineAt, Number(next.stopPending), next.revision, before.id, before.projectId, ownerId, before.revision);
    if (Number(result.changes) !== 1) throw new DesktopWorkflowError('workflow_changed', 'This workflow changed. Refresh before continuing.');
    return next;
  }
  async function validate(workflow: StoredWorkflow) {
    const current = await options.validateScope(scopeOf(workflow));
    const revision = current.taskDefinitionRevision ?? null;
    const projectRevision = current.projectDefinitionRevision ?? null;
    const revisionsChanged = revision !== workflow.taskDefinitionRevision || projectRevision !== workflow.projectDefinitionRevision
      || [revision, projectRevision].some(value => value !== null && (!Number.isSafeInteger(value) || value < 0));
    if (!hash.test(current.definitionHash) || current.definitionHash !== workflow.definitionHash || revisionsChanged) {
      if (!terminal.has(workflow.status)) save(workflow, { status: 'blocked', phase: 'stopped', stopPending: workflow.stopPending || workflow.phase === 'dispatching' || workflow.phase === 'generating' && workflow.runId !== null, detail: 'The task or worker execution settings changed. Create a new workflow after reviewing the updated task.' });
      throw new DesktopWorkflowError('workflow_definition_changed', 'The task or worker execution settings changed. Create a new workflow after reviewing the updated task.');
    }
  }
  async function stopRun(workflow: StoredWorkflow) {
    if (workflow.runId && (workflow.phase === 'generating' || workflow.status === 'interrupted' || workflow.stopPending)) await options.cancel(workflow.runId);
  }
  async function reconcileStop(workflow: StoredWorkflow) {
    if (!workflow.stopPending || !workflow.runId) return workflow;
    try {
      await options.cancel(workflow.runId);
      const latest = read(workflow.projectId, workflow.id);
      return latest.stopPending && latest.runId === workflow.runId ? save(latest, { stopPending: false }) : latest;
    } catch { return read(workflow.projectId, workflow.id); }
  }
  async function enforceDeadline(workflow: StoredWorkflow) {
    if (!workflow.deadlineAt || Date.parse(workflow.deadlineAt) > now() || terminal.has(workflow.status)) return workflow;
    const stopped = save(workflow, { status: 'failed', phase: 'stopped', stopPending: workflow.phase === 'generating' || workflow.phase === 'dispatching', detail: 'The workflow time budget was reached. No further repair attempts will start.' });
    try { await stopRun(workflow); }
    catch { return save(stopped, { stopPending: true, detail: 'The workflow time budget was reached. Its run could not be confirmed stopped; review the active run before starting more work.' }); }
    return stopped.stopPending && stopped.runId ? save(stopped, { stopPending: false }) : stopped;
  }
  function promptFor(workflow: StoredWorkflow) {
    const previous = workflow.checks.at(-1);
    const repair = previous && !previous.passed ? `\n\nObserved verification failure from run ${previous.runId} (${previous.scope}):\n${previous.detail}\nRepair that observed failure in the worker workspace, preserve the requested behavior, and explain the change. Do not claim unperformed checks passed.` : '';
    return `Delivery workflow ${workflow.id}, attempt ${workflow.attempt} of ${workflow.maxAttempts}.\nOwner goal:\n${workflow.goal}${repair}\n\nWork only within this office and worker's authorized workspace. Follow all task and native-tool approval requirements. A response alone is not a verified product. Preserve the usable artifact so the workflow can check it and the owner can review it.`;
  }
  async function dispatch(before: StoredWorkflow, sameAttempt = false) {
    if (disposed) return read(before.projectId, before.id);
    if (before.stopPending) return before;
    await validate(before);
    const budgeted = await enforceDeadline(before);
    if (budgeted.status === 'failed') return budgeted;
    if (!sameAttempt && before.attempt >= before.maxAttempts) return save(before, { status: 'failed', phase: 'stopped', detail: 'The repair attempt budget was reached. Review the preserved checks and output before creating another workflow.' });
    const startedAt = before.startedAt ?? stamp();
    const occupied = sqlite.prepare(`SELECT count(*) AS count FROM desktop_workflows WHERE owner_id=? AND id<>? AND ((status='running' AND phase<>'idle') OR stop_pending=1)`).get(ownerId, before.id);
    const workerBusy = sqlite.prepare(`SELECT id FROM desktop_workflows WHERE owner_id=? AND id<>? AND project_id=? AND worker_id=? AND (stop_pending=1 OR status IN ('waiting_approval','interrupted') OR (status='running' AND phase<>'idle')) LIMIT 1`).get(ownerId, before.id, before.projectId, before.workerId);
    if (Number(occupied?.count ?? 0) >= 4 || workerBusy) return save(before, { status: 'running', phase: 'idle', startedAt, deadlineAt: before.deadlineAt ?? new Date(Date.parse(startedAt) + before.maxDurationMinutes * 60_000).toISOString(), detail: workerBusy ? 'Queued until this worker has no other active workflow. No attempt has been submitted.' : 'Queued until fewer than four workflows are active. No attempt has been submitted.' });
    const reserved = save(before, {
      status: 'running', phase: 'dispatching', attempt: sameAttempt ? before.attempt : before.attempt + 1,
      startedAt, deadlineAt: before.deadlineAt ?? new Date(Date.parse(startedAt) + before.maxDurationMinutes * 60_000).toISOString(),
      runId: null, approvalId: null, requestId: `workflow:${before.id}:${randomUUID()}`, detail: 'Submitting this workflow attempt through the selected worker and its existing approval checks.',
    });
    try {
      const outcome = await options.dispatch({ ...scopeOf(reserved), workflowId: reserved.id, requestId: reserved.requestId!, prompt: promptFor(reserved) });
      const current = read(reserved.projectId, reserved.id);
      if (current.revision !== reserved.revision) {
        if ('runId' in outcome && uuid.test(outcome.runId)) return reconcileStop(save(current, { runId: outcome.runId, stopPending: true, detail: 'This workflow was stopped during submission. Stopping its late-confirmed exact run; no further work will start.' }));
        if ('approvalId' in outcome && uuid.test(outcome.approvalId)) return save(current, { approvalId: outcome.approvalId, stopPending: false });
        return current;
      }
      if ('runId' in outcome && uuid.test(outcome.runId)) return enforceDeadline(save(reserved, { phase: 'generating', runId: outcome.runId, detail: 'The worker is running. Verification has not yet completed.' }));
      if ('approvalId' in outcome && uuid.test(outcome.approvalId)) return save(reserved, { status: 'waiting_approval', phase: 'stopped', approvalId: outcome.approvalId, detail: 'The worker needs task approval. Review the recorded proposal, then explicitly continue this workflow.' });
      return save(reserved, { status: 'interrupted', phase: 'stopped', detail: 'Submission returned no verifiable run or approval identifier. No automatic retry will occur.' });
    } catch {
      const current = read(reserved.projectId, reserved.id);
      if (current.revision !== reserved.revision) return current;
      return save(current, { status: 'interrupted', phase: 'stopped', detail: 'Submission could not be confirmed. Review the worker runs before starting new work; this workflow will not repeat an ambiguous submission.' });
    }
  }
  async function observe(before: StoredWorkflow) {
    const timed = await enforceDeadline(before);
    if (timed.status === 'failed') return timed;
    try { await validate(timed); }
    catch {
      const current = read(timed.projectId, timed.id);
      if (terminal.has(current.status)) return current;
      try { await stopRun(timed); }
      catch { return save(read(timed.projectId, timed.id), { status: 'blocked', phase: 'stopped', stopPending: true, detail: 'The task or worker became unavailable. Its old run could not be confirmed stopped; no further work will start.' }); }
      let latest = read(timed.projectId, timed.id);
      if (latest.stopPending && latest.runId) latest = save(latest, { stopPending: false });
      if (terminal.has(latest.status)) return latest;
      if (latest.status !== 'blocked') return save(latest, { status: 'blocked', phase: 'stopped', detail: 'This office, task or worker is no longer available to this owner. No further work will start.' });
      return latest;
    }
    const afterValidation = read(timed.projectId, timed.id);
    if (afterValidation.revision !== timed.revision) return afterValidation;
    if (timed.phase === 'idle') return dispatch(timed, timed.approvalId !== null);
    if (!timed.runId) return save(timed, { status: 'interrupted', phase: 'stopped', detail: 'The exact run identifier is unavailable. Review worker history; this workflow will not dispatch another request.' });
    let observed: Awaited<ReturnType<DesktopWorkflowOptions['poll']>>;
    try { observed = await options.poll(timed.runId); }
    catch { const latest = read(timed.projectId, timed.id); return latest.revision === timed.revision ? save(timed, { detail: 'The saved run status could not be refreshed. No replacement run was started.' }) : latest; }
    const afterPoll = read(timed.projectId, timed.id);
    if (afterPoll.revision !== timed.revision) return afterPoll;
    if (observed.status === 'running') return timed;
    if (observed.status === 'failed' || observed.status === 'cancelled') return save(timed, { status: 'blocked', phase: 'stopped', detail: observed.status === 'cancelled' ? 'The worker run was cancelled. Review it before explicitly continuing.' : 'The worker run failed. Review its recorded error before explicitly continuing. No automatic provider retry was started.' });
    if (observed.status !== 'completed') return save(timed, { status: 'blocked', phase: 'stopped', detail: 'The saved run returned an unknown outcome. Review it before continuing.' });
    const verifying = save(timed, { status: 'running', phase: 'verifying', detail: 'The response completed. Checking the exact saved workspace artifact; product acceptance remains with the owner.' });
    let check: DesktopWorkflowCheck;
    try {
      check = await options.verify({ projectId: verifying.projectId, workerId: verifying.workerId, runId: verifying.runId! });
      if (typeof check.passed !== 'boolean' || !text(check.scope, 160).trim() || !text(check.detail, 3_000).trim() || check.sourceHash !== undefined && !hash.test(check.sourceHash)) throw new Error('Invalid check.');
    } catch { const latest = read(verifying.projectId, verifying.id); return latest.revision === verifying.revision ? save(verifying, { status: 'blocked', phase: 'stopped', detail: 'Verification could not produce recorded observations. No success or repair was assumed.' }) : latest; }
    const afterVerification = read(verifying.projectId, verifying.id);
    if (afterVerification.revision !== verifying.revision) return afterVerification;
    // Verification performs asynchronous I/O. Recheck the exact task/worker
    // definition after it returns; a passing old-source check must never close
    // a task that the owner edited while those observations were being read.
    try { await validate(verifying); }
    catch {
      const latest = read(verifying.projectId, verifying.id);
      if (terminal.has(latest.status) || latest.status === 'blocked') return latest;
      return save(latest, { status: 'blocked', phase: 'stopped', detail: 'The task or worker became unavailable during verification. Review the current definition before starting new work.' });
    }
    const afterDefinitionCheck = read(verifying.projectId, verifying.id);
    if (afterDefinitionCheck.revision !== verifying.revision) return afterDefinitionCheck;
    const recorded = { passed: check.passed, scope: text(check.scope, 160), detail: safeDetail(check.detail), ...(check.sourceHash ? { sourceHash: check.sourceHash } : {}), ...(check.artifact ? { artifact: text(check.artifact, 1_000) } : {}), runId: verifying.runId!, attempt: verifying.attempt, checkedAt: stamp() };
    const existing = verifying.checks.find(item => item.runId === recorded.runId && item.attempt === recorded.attempt);
    if (existing && (existing.passed !== recorded.passed || existing.scope !== recorded.scope || existing.detail !== recorded.detail || existing.sourceHash !== recorded.sourceHash || existing.artifact !== recorded.artifact)) return save(verifying, { status: 'blocked', phase: 'stopped', detail: 'Verification observations changed for the same saved run. Preserve the earlier evidence and review the artifact before starting a new workflow.' });
    // A crash after recording a check but before marking ready/repairing can
    // replay this exact run's observation. Keep its original evidence once.
    const checked = existing ? verifying : save(verifying, { checks: [...verifying.checks, recorded].slice(-5), detail: recorded.detail });
    const budgeted = await enforceDeadline(checked);
    if (budgeted.status === 'failed') return budgeted;
    if (recorded.passed) return save(checked, { status: 'ready_for_review', phase: 'stopped', detail: `Recorded check passed (${recorded.scope}). Review the artifact and the scope of these checks; the product has not been accepted automatically.` });
    return dispatch(checked);
  }

  return {
    /** A trusted host can enable tools only for this exact reserved active request. */
    ownsRequest(projectId: string, workerId: string, taskId: string, requestId: string) {
      if (![projectId, workerId, taskId].every(value => uuid.test(value)) || typeof requestId !== 'string' || requestId.length > 128) return false;
      return !!sqlite.prepare(`SELECT id FROM desktop_workflows WHERE owner_id=? AND project_id=? AND worker_id=? AND task_id=? AND request_id=? AND status='running' AND phase IN ('dispatching','generating') LIMIT 1`).get(ownerId, projectId, workerId, taskId, requestId);
    },
    create(input: NewDesktopWorkflow) { return exclusive(async () => {
      if (![input.projectId, input.workerId, input.taskId].every(value => typeof value === 'string' && uuid.test(value)) || typeof input.goal !== 'string' || !input.goal.trim() || Buffer.byteLength(input.goal) > 32_000 || !Number.isInteger(input.maxAttempts ?? 3) || (input.maxAttempts ?? 3) < 1 || (input.maxAttempts ?? 3) > 5 || !Number.isInteger(input.maxDurationMinutes ?? 15) || (input.maxDurationMinutes ?? 15) < 1 || (input.maxDurationMinutes ?? 15) > 30) throw new DesktopWorkflowError('invalid_workflow', 'Choose a scoped task, a goal, one to five attempts and one to thirty minutes.', 400);
      const { definitionHash, taskDefinitionRevision, projectDefinitionRevision } = await options.validateScope(input);
      if (!hash.test(definitionHash) || [taskDefinitionRevision, projectDefinitionRevision].some(revision => revision !== undefined && (!Number.isSafeInteger(revision) || revision < 0))) throw new DesktopWorkflowError('invalid_workflow_definition', 'The current task execution definition could not be recorded.');
      const id = randomUUID(), createdAt = stamp();
      try {
        sqlite.prepare(`INSERT INTO desktop_workflows(id,owner_id,project_id,worker_id,task_id,goal,definition_hash,task_definition_revision,project_definition_revision,status,phase,attempt,max_attempts,max_duration_minutes,detail,checks_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,'idle','idle',0,?,?,?,'[]',?,?)`).run(id, ownerId, input.projectId, input.workerId, input.taskId, input.goal.trim(), definitionHash, taskDefinitionRevision ?? null, projectDefinitionRevision ?? null, input.maxAttempts ?? 3, input.maxDurationMinutes ?? 15, 'Ready to start with the selected worker. No run has started.', createdAt, createdAt);
      } catch { throw new DesktopWorkflowError('workflow_active', 'An unfinished workflow already owns this task. Review or cancel it before creating another.'); }
      return view(read(input.projectId, id));
    }); },
    async get(projectId: string, id: string) { return view(read(projectId, id)); },
    async list(projectId: string) {
      if (!uuid.test(projectId)) throw new DesktopWorkflowError('workflow_not_found', 'Office not found.', 404);
      return sqlite.prepare('SELECT * FROM desktop_workflows WHERE project_id=? AND owner_id=? ORDER BY created_at DESC,rowid DESC LIMIT 200').all(projectId, ownerId).map(row => view(decode(row)));
    },
    start(projectId: string, id: string) { return exclusive(async () => {
      const workflow = read(projectId, id);
      if (workflow.status !== 'idle') return view(workflow);
      return view(await dispatch(workflow));
    }); },
    continue(projectId: string, id: string) { return exclusive(async () => {
      const workflow = read(projectId, id);
      if (workflow.stopPending) return view(await reconcileStop(workflow));
      if (workflow.status === 'running' || terminal.has(workflow.status)) return view(workflow);
      if (workflow.status === 'idle') return view(await dispatch(workflow));
      await validate(workflow);
      if (workflow.status === 'interrupted') {
        if (!workflow.runId) throw new DesktopWorkflowError('workflow_submission_unconfirmed', 'This submission has no exact saved run. Review worker history and cancel this workflow before creating another.');
        const resumed = save(workflow, { status: 'running', phase: 'generating', detail: 'Refreshing the exact saved run after explicit owner continuation. No replacement run was started.' });
        return view(await observe(resumed));
      }
      return view(await dispatch(workflow, workflow.status === 'waiting_approval'));
    }); },
    cancel(projectId: string, id: string) {
      if (disposed) return Promise.reject(new DesktopWorkflowError('workflow_stopped', 'The workflow service is shutting down.', 503));
      // Cancellation must be able to win while dispatch, polling or verification
      // awaits I/O. Their later writes compare revisions and cannot revive work.
      const operation = (async () => {
        const workflow = read(projectId, id);
        if (terminal.has(workflow.status)) return view(await reconcileStop(workflow));
        const cancelled = save(workflow, { status: 'cancelled', phase: 'stopped', stopPending: workflow.stopPending || workflow.phase === 'dispatching' || workflow.phase === 'generating' || workflow.status === 'interrupted' && workflow.runId !== null, detail: 'Workflow cancelled. No more verification or repair attempts will start.' });
        if (!cancelled.stopPending) return view(cancelled);
        const reconciled = await reconcileStop(cancelled);
        if (reconciled.stopPending) return view(save(reconciled, { detail: 'Workflow cancelled. Its saved run could not be confirmed stopped; review the active run before starting more work.' }));
        return view(reconciled);
      })();
      cancellations.add(operation); void operation.then(() => cancellations.delete(operation), () => cancellations.delete(operation));
      return operation;
    },
    tick() { return exclusive(async () => {
      // Future approvals need no polling. Leaving them at the head of this
      // bounded batch can otherwise starve completed runs until their deadline.
      const rows = sqlite.prepare(`SELECT * FROM desktop_workflows WHERE owner_id=? AND (status='running' OR stop_pending=1 OR (status='waiting_approval' AND deadline_at<=?)) ORDER BY updated_at,rowid LIMIT 20`).all(ownerId, stamp());
      const workflows: DesktopWorkflow[] = [];
      for (const row of rows) {
        const current = decode(row);
        try { workflows.push(view(current.stopPending ? await reconcileStop(current) : current.status === 'running' ? await observe(current) : await enforceDeadline(current))); }
        catch {
          const latest = read(current.projectId, current.id);
          workflows.push(view(terminal.has(latest.status) ? latest : save(latest, { status: 'blocked', phase: 'stopped', detail: 'The workflow could not safely advance. Review its exact task, worker and saved run before continuing.' })));
        }
      }
      return workflows;
    }); },
    async dispose() {
      if (disposed) { await pending; await Promise.allSettled([...cancellations]); return; }
      disposed = true;
      sqlite.prepare(`UPDATE desktop_workflows SET status='interrupted',phase='stopped',detail=?,updated_at=?,revision=revision+1 WHERE owner_id=? AND status='running'`).run('The workflow service stopped. No further attempts will start; review the exact saved run after restarting.', stamp(), ownerId);
      await pending;
      await Promise.allSettled([...cancellations]);
    },
  };
}

export type DesktopWorkflows = ReturnType<typeof createDesktopWorkflows>;
