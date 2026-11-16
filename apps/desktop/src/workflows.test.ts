import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDesktopWorkflows, DesktopWorkflowError, type DesktopWorkflowCheck, type DesktopWorkflowOptions, type DesktopWorkflowScope } from './workflows.js';

const databases: DatabaseSync[] = [];
afterEach(() => { for (const database of databases.splice(0)) database.close(); });
const definition = 'a'.repeat(64);
const passedCheck: DesktopWorkflowCheck = { passed: true, scope: 'fixture HTML syntax only', detail: 'Controlled verification fixture: syntax accepted. Browser behavior has not been tested.', sourceHash: 'b'.repeat(64), artifact: 'index.html' };

function fixture(overrides: Partial<DesktopWorkflowOptions> = {}) {
  const sqlite = overrides.sqlite ?? new DatabaseSync(':memory:');
  if (!overrides.sqlite) databases.push(sqlite);
  const scope = { projectId: randomUUID(), workerId: randomUUID(), taskId: randomUUID() };
  const scopes = new Map<string, DesktopWorkflowScope>([[scope.taskId, scope]]);
  const state = { time: Date.parse('2026-11-16T12:00:00.000Z'), definition, outcome: 'run' as 'run' | 'approval', check: passedCheck, allowed: true, runStatus: 'running' as 'running' | 'completed' | 'failed' | 'cancelled' };
  const validateScope = vi.fn(async (input: DesktopWorkflowScope) => {
    const owned = scopes.get(input.taskId);
    if (!state.allowed || !owned || owned.projectId !== input.projectId || owned.workerId !== input.workerId) throw new DesktopWorkflowError('not_found', 'Scoped task not found.', 404);
    return { definitionHash: state.definition };
  });
  const dispatch = vi.fn(async (input: Parameters<DesktopWorkflowOptions['dispatch']>[0]) => { void input; return state.outcome === 'approval' ? { approvalId: randomUUID() } : { runId: randomUUID() }; });
  const poll = vi.fn(async (runId: string) => { void runId; return { status: state.runStatus, output: 'Controlled response fixture, not a real model.' }; });
  const verify = vi.fn(async (input: Parameters<DesktopWorkflowOptions['verify']>[0]) => { void input; return state.check; });
  const cancel = vi.fn(async (runId: string) => { void runId; });
  const options: DesktopWorkflowOptions = { sqlite, ownerId: 'owner-a', validateScope, dispatch, poll, verify, cancel, now: () => state.time, ...overrides };
  const workflows = createDesktopWorkflows(options);
  const create = (extra: Partial<Parameters<typeof workflows.create>[0]> = {}) => workflows.create({ ...scope, goal: 'Create a usable task board and check the saved artifact.', ...extra });
  return { sqlite, scope, scopes, state, options, workflows, create, validateScope, dispatch, poll, verify, cancel };
}

describe('durable bounded desktop delivery workflows', () => {
  it('creates without starting work and keeps internal hashes and request capabilities private', async () => {
    const f = fixture(), workflow = await f.create();
    expect(workflow).toMatchObject({ status: 'idle', attempt: 0, runId: null, checks: [], maxAttempts: 3, maxDurationMinutes: 15 });
    expect(workflow).not.toHaveProperty('definitionHash'); expect(workflow).not.toHaveProperty('requestId');
    expect(f.dispatch).not.toHaveBeenCalled(); expect(await f.workflows.list(f.scope.projectId)).toEqual([workflow]);
  });

  it('persists the reserved request before dispatch and recognizes only the exact live tool capability', async () => {
    const f = fixture();
    f.dispatch.mockImplementationOnce(async input => {
      const saved = f.sqlite.prepare('SELECT status,phase,attempt,request_id FROM desktop_workflows WHERE id=?').get(input.workflowId);
      expect(saved).toMatchObject({ status: 'running', phase: 'dispatching', attempt: 1, request_id: input.requestId });
      expect(f.workflows.ownsRequest(input.projectId, input.workerId, input.taskId, input.requestId)).toBe(true);
      expect(f.workflows.ownsRequest(randomUUID(), input.workerId, input.taskId, input.requestId)).toBe(false);
      expect(f.workflows.ownsRequest(input.projectId, randomUUID(), input.taskId, input.requestId)).toBe(false);
      return { runId: randomUUID() };
    });
    const created = await f.create(), running = await f.workflows.start(f.scope.projectId, created.id);
    expect(running).toMatchObject({ status: 'running', phase: 'generating', attempt: 1 });
    const request = f.dispatch.mock.calls[0]![0];
    expect(f.workflows.ownsRequest(f.scope.projectId, f.scope.workerId, f.scope.taskId, request.requestId)).toBe(true);
    await f.workflows.cancel(f.scope.projectId, created.id);
    expect(f.workflows.ownsRequest(f.scope.projectId, f.scope.workerId, f.scope.taskId, request.requestId)).toBe(false);
  });

  it('serializes duplicate starts and ticks without dispatching or verifying twice', async () => {
    const f = fixture(), created = await f.create();
    await Promise.all([f.workflows.start(f.scope.projectId, created.id), f.workflows.start(f.scope.projectId, created.id)]);
    expect(f.dispatch).toHaveBeenCalledTimes(1);
    f.state.runStatus = 'completed';
    await Promise.all([f.workflows.tick(), f.workflows.tick()]);
    expect(f.verify).toHaveBeenCalledTimes(1);
    const ready = await f.workflows.get(f.scope.projectId, created.id);
    expect(ready.status).toBe('ready_for_review'); expect(ready.status).not.toBe('accepted');
    expect(ready.checks[0]).toMatchObject({ ...passedCheck, runId: ready.runId, attempt: 1 });
  });

  it('automatically repairs only an actual failed check and preserves exact evidence for both attempts', async () => {
    const f = fixture(), created = await f.create();
    const first = await f.workflows.start(f.scope.projectId, created.id);
    f.state.runStatus = 'completed'; f.state.check = { passed: false, scope: 'fixture HTML syntax', detail: 'Observed missing closing script tag.', sourceHash: 'c'.repeat(64) };
    await f.workflows.tick();
    const second = await f.workflows.get(f.scope.projectId, created.id);
    expect(second).toMatchObject({ status: 'running', attempt: 2, checks: [expect.objectContaining({ passed: false, runId: first.runId })] });
    expect(second.runId).not.toBe(first.runId);
    expect(f.dispatch.mock.calls[1]![0].prompt).toContain('Observed missing closing script tag.');
    expect(f.dispatch.mock.calls[1]![0].requestId).not.toBe(f.dispatch.mock.calls[0]![0].requestId);
    f.state.check = passedCheck;
    await f.workflows.tick();
    const finished = await f.workflows.get(f.scope.projectId, created.id);
    expect(finished.status).toBe('ready_for_review'); expect(finished.checks).toHaveLength(2);
    expect(finished.checks.map(check => check.runId)).toEqual([first.runId, second.runId]);
  });

  it('stops at the attempt budget without inventing a successful product', async () => {
    const f = fixture(), created = await f.create({ maxAttempts: 1 });
    await f.workflows.start(f.scope.projectId, created.id);
    f.state.runStatus = 'completed'; f.state.check = { passed: false, scope: 'fixture syntax', detail: 'Observed syntax failure.' };
    await f.workflows.tick(); await f.workflows.tick();
    expect(await f.workflows.get(f.scope.projectId, created.id)).toMatchObject({ status: 'failed', attempt: 1, checks: [expect.objectContaining({ passed: false })] });
    expect(f.dispatch).toHaveBeenCalledTimes(1);
  });

  it('preserves an approval and requires explicit continuation with a fresh request but the same attempt', async () => {
    const f = fixture(), created = await f.create({ maxAttempts: 1 });
    f.state.outcome = 'approval';
    const waiting = await f.workflows.start(f.scope.projectId, created.id);
    await f.workflows.tick(); await f.workflows.start(f.scope.projectId, created.id);
    expect(waiting.status).toBe('waiting_approval'); expect(waiting.approvalId).toBeTruthy();
    expect(f.dispatch).toHaveBeenCalledTimes(1); expect(f.poll).not.toHaveBeenCalled();
    f.state.outcome = 'run';
    const resumed = await f.workflows.continue(f.scope.projectId, created.id);
    expect(resumed).toMatchObject({ status: 'running', attempt: 1, approvalId: null });
    expect(f.dispatch.mock.calls[1]![0].requestId).not.toBe(f.dispatch.mock.calls[0]![0].requestId);
  });

  it.each(['failed', 'cancelled'] as const)('blocks a %s provider outcome without automatic retries', async status => {
    const f = fixture(), created = await f.create();
    await f.workflows.start(f.scope.projectId, created.id); f.state.runStatus = status;
    await f.workflows.tick(); await f.workflows.tick();
    expect(await f.workflows.get(f.scope.projectId, created.id)).toMatchObject({ status: 'blocked', attempt: 1 });
    expect(f.dispatch).toHaveBeenCalledTimes(1); expect(f.verify).not.toHaveBeenCalled();
    f.state.runStatus = 'running';
    expect(await f.workflows.continue(f.scope.projectId, created.id)).toMatchObject({ status: 'running', attempt: 2 });
  });

  it('does not treat a failed status refresh as failure or permission to retry', async () => {
    const f = fixture(), created = await f.create(); await f.workflows.start(f.scope.projectId, created.id);
    f.poll.mockRejectedValueOnce(new Error('Sensitive upstream failure sk-secretsecretsecret'));
    await f.workflows.tick();
    const current = await f.workflows.get(f.scope.projectId, created.id);
    expect(current.status).toBe('running'); expect(current.detail).not.toContain('secret'); expect(f.dispatch).toHaveBeenCalledTimes(1);
  });

  it('blocks missing or invalid verification observations instead of treating them as repair evidence', async () => {
    const f = fixture(), created = await f.create(); await f.workflows.start(f.scope.projectId, created.id); f.state.runStatus = 'completed';
    f.state.check = { passed: false, scope: 'fixture syntax', detail: '', sourceHash: 'invalid' };
    await f.workflows.tick();
    expect(await f.workflows.get(f.scope.projectId, created.id)).toMatchObject({ status: 'blocked', checks: [] });
    expect(f.dispatch).toHaveBeenCalledTimes(1);
  });

  it('invalidates changed task/worker definitions and stops the old run', async () => {
    const f = fixture(), created = await f.create(), running = await f.workflows.start(f.scope.projectId, created.id);
    f.state.definition = 'd'.repeat(64);
    await f.workflows.tick();
    expect(await f.workflows.get(f.scope.projectId, created.id)).toMatchObject({ status: 'blocked' });
    expect(f.cancel).toHaveBeenCalledWith(running.runId);
    await expect(f.workflows.continue(f.scope.projectId, created.id)).rejects.toMatchObject({ code: 'workflow_definition_changed' });
    expect(f.dispatch).toHaveBeenCalledTimes(1);
  });

  it('validates current owner/project/worker/task membership before creation and execution', async () => {
    const f = fixture();
    await expect(f.create({ projectId: randomUUID() })).rejects.toMatchObject({ code: 'not_found' });
    const created = await f.create(); f.state.allowed = false;
    await expect(f.workflows.start(f.scope.projectId, created.id)).rejects.toMatchObject({ code: 'not_found' });
    expect(f.dispatch).not.toHaveBeenCalled();
  });

  it('hides workflows from another owner or project, including request capabilities', async () => {
    const f = fixture(), created = await f.create(), running = await f.workflows.start(f.scope.projectId, created.id);
    const foreign = createDesktopWorkflows({ ...f.options, ownerId: 'owner-b' });
    expect(await foreign.list(f.scope.projectId)).toEqual([]);
    await expect(foreign.get(f.scope.projectId, created.id)).rejects.toMatchObject({ status: 404 });
    await expect(f.workflows.get(randomUUID(), created.id)).rejects.toMatchObject({ status: 404 });
    expect(foreign.ownsRequest(f.scope.projectId, f.scope.workerId, f.scope.taskId, f.dispatch.mock.calls[0]![0].requestId)).toBe(false);
    expect((await f.workflows.get(f.scope.projectId, created.id)).status).toBe(running.status);
  });

  it('marks prior running work interrupted on restart and never restarts it on tick', async () => {
    const f = fixture(), created = await f.create(), started = await f.workflows.start(f.scope.projectId, created.id);
    const restarted = createDesktopWorkflows(f.options);
    const interrupted = await restarted.get(f.scope.projectId, created.id);
    expect(interrupted).toMatchObject({ status: 'interrupted', runId: started.runId });
    await restarted.tick(); expect(f.poll).not.toHaveBeenCalled(); expect(f.dispatch).toHaveBeenCalledTimes(1);
    f.state.runStatus = 'completed';
    expect(await restarted.continue(f.scope.projectId, created.id)).toMatchObject({ status: 'ready_for_review', runId: started.runId });
    expect(f.dispatch).toHaveBeenCalledTimes(1);
  });

  it('never repeats an ambiguous dispatch, including after restart or explicit continue', async () => {
    const f = fixture(), created = await f.create();
    f.dispatch.mockRejectedValueOnce(new Error('Lost acknowledgement after possible provider start.'));
    expect(await f.workflows.start(f.scope.projectId, created.id)).toMatchObject({ status: 'interrupted', runId: null, attempt: 1 });
    const restarted = createDesktopWorkflows(f.options); await restarted.tick();
    await expect(restarted.continue(f.scope.projectId, created.id)).rejects.toMatchObject({ code: 'workflow_submission_unconfirmed' });
    expect(f.dispatch).toHaveBeenCalledTimes(1);
  });

  it('recovers a crash during verification as interrupted without silently rerunning a check', async () => {
    const f = fixture(), created = await f.create(); await f.workflows.start(f.scope.projectId, created.id);
    f.sqlite.prepare("UPDATE desktop_workflows SET phase='verifying' WHERE id=?").run(created.id);
    const restarted = createDesktopWorkflows(f.options); await restarted.tick();
    expect(await restarted.get(f.scope.projectId, created.id)).toMatchObject({ status: 'interrupted' });
    expect(f.verify).not.toHaveBeenCalled();
  });

  it('cancels the exact saved run and prevents further checks or repairs', async () => {
    const f = fixture(), created = await f.create(), running = await f.workflows.start(f.scope.projectId, created.id);
    expect(await f.workflows.cancel(f.scope.projectId, created.id)).toMatchObject({ status: 'cancelled' });
    await f.workflows.tick(); await f.workflows.continue(f.scope.projectId, created.id); await f.workflows.cancel(f.scope.projectId, created.id);
    expect(f.cancel).toHaveBeenCalledExactlyOnceWith(running.runId); expect(f.verify).not.toHaveBeenCalled(); expect(f.dispatch).toHaveBeenCalledTimes(1);
  });

  it('reports an unconfirmed cancellation while still preventing replacement work', async () => {
    const f = fixture(), created = await f.create(); await f.workflows.start(f.scope.projectId, created.id);
    f.cancel.mockRejectedValueOnce(new Error('Secret cancellation failure.'));
    const cancelled = await f.workflows.cancel(f.scope.projectId, created.id);
    expect(cancelled.status).toBe('cancelled'); expect(cancelled.detail).toContain('could not be confirmed stopped'); expect(cancelled.detail).not.toContain('Secret');
    await f.workflows.tick(); expect(f.dispatch).toHaveBeenCalledTimes(1);
  });

  it('enforces elapsed time including owner approval waiting and cancels only known runs', async () => {
    const f = fixture(), created = await f.create({ maxDurationMinutes: 1 }), running = await f.workflows.start(f.scope.projectId, created.id);
    f.state.time += 60_000; await f.workflows.tick();
    expect(await f.workflows.get(f.scope.projectId, created.id)).toMatchObject({ status: 'failed' }); expect(f.cancel).toHaveBeenCalledWith(running.runId);
    const anotherScope = { ...f.scope, taskId: randomUUID() }; f.scopes.set(anotherScope.taskId, anotherScope);
    const waiting = await f.create({ ...anotherScope, maxDurationMinutes: 1 }); f.state.outcome = 'approval'; await f.workflows.start(f.scope.projectId, waiting.id);
    f.state.time += 60_000; await f.workflows.tick();
    expect(await f.workflows.get(f.scope.projectId, waiting.id)).toMatchObject({ status: 'failed' }); expect(f.cancel).toHaveBeenCalledTimes(1);
  });

  it('queues above four active workflows and begins the exact queued workflow when a slot frees', async () => {
    const f = fixture(); const created = [];
    for (let index = 0; index < 5; index++) {
      const scope = { projectId: f.scope.projectId, workerId: randomUUID(), taskId: randomUUID() }; f.scopes.set(scope.taskId, scope);
      const workflow = await f.create(scope); created.push(await f.workflows.start(scope.projectId, workflow.id));
    }
    expect(f.dispatch).toHaveBeenCalledTimes(4); expect(created[4]).toMatchObject({ status: 'running', phase: 'idle', attempt: 0 });
    await f.workflows.cancel(f.scope.projectId, created[0]!.id); await f.workflows.tick();
    expect(f.dispatch).toHaveBeenCalledTimes(5);
    expect(await f.workflows.get(f.scope.projectId, created[4]!.id)).toMatchObject({ status: 'running', phase: 'generating', attempt: 1 });
  });

  it('queues a second task for the same worker until the first workflow releases the worker', async () => {
    const f = fixture(), first = await f.create(); await f.workflows.start(f.scope.projectId, first.id);
    const secondScope = { ...f.scope, taskId: randomUUID() }; f.scopes.set(secondScope.taskId, secondScope);
    const second = await f.create(secondScope);
    expect(await f.workflows.start(f.scope.projectId, second.id)).toMatchObject({ phase: 'idle', attempt: 0 });
    await f.workflows.tick(); expect(f.dispatch).toHaveBeenCalledTimes(1);
    await f.workflows.cancel(f.scope.projectId, first.id); await f.workflows.tick(); expect(f.dispatch).toHaveBeenCalledTimes(2);
  });

  it('rejects duplicate unfinished workflows for a task, malformed scopes and out-of-range budgets', async () => {
    const f = fixture(); await f.create();
    await expect(f.create()).rejects.toMatchObject({ code: 'workflow_active' });
    for (const input of [{ projectId: '../escape' }, { goal: '' }, { maxAttempts: 0 }, { maxAttempts: 6 }, { maxAttempts: 1.5 }, { maxDurationMinutes: 0 }, { maxDurationMinutes: 31 }]) await expect(f.create(input)).rejects.toMatchObject({ code: 'invalid_workflow' });
    expect(f.dispatch).not.toHaveBeenCalled();
  });

  it('redacts recognizable secrets in shared verification details and repair prompts', async () => {
    const f = fixture(), created = await f.create(); await f.workflows.start(f.scope.projectId, created.id); f.state.runStatus = 'completed';
    f.state.check = { passed: false, scope: 'fixture log check', detail: 'Observed log Bearer secret-value and sk-secretsecretsecret' };
    await f.workflows.tick();
    const workflow = await f.workflows.get(f.scope.projectId, created.id);
    expect(workflow.checks[0]!.detail).not.toContain('secret-value'); expect(workflow.checks[0]!.detail).not.toContain('sk-secret');
    expect(f.dispatch.mock.calls[1]![0].prompt).not.toContain('secret-value');
  });

  it('allows cancellation after a worker is paused, edited or no longer executable', async () => {
    const f = fixture(), created = await f.create(), started = await f.workflows.start(f.scope.projectId, created.id);
    f.state.allowed = false; f.state.definition = 'e'.repeat(64);
    const cancelled = await f.workflows.cancel(f.scope.projectId, created.id);
    expect(cancelled).toMatchObject({ status: 'cancelled', stopPending: false });
    expect(f.cancel).toHaveBeenCalledExactlyOnceWith(started.runId);
  });

  it('cancels during unresolved dispatch and stops its late-confirmed run without reviving work', async () => {
    const f = fixture(), created = await f.create(), runId = randomUUID();
    let release: (value: { runId: string }) => void = () => {};
    const waiting = new Promise<{ runId: string }>(resolve => { release = resolve; });
    f.dispatch.mockImplementationOnce(async () => waiting);
    const starting = f.workflows.start(f.scope.projectId, created.id);
    await vi.waitFor(() => expect(f.dispatch).toHaveBeenCalledTimes(1));
    expect(await f.workflows.cancel(f.scope.projectId, created.id)).toMatchObject({ status: 'cancelled', stopPending: true });
    release({ runId });
    expect(await starting).toMatchObject({ status: 'cancelled', runId, stopPending: false });
    await f.workflows.tick();
    expect(f.cancel).toHaveBeenCalledExactlyOnceWith(runId); expect(f.verify).not.toHaveBeenCalled(); expect(f.dispatch).toHaveBeenCalledTimes(1);
    expect(f.workflows.ownsRequest(f.scope.projectId, f.scope.workerId, f.scope.taskId, f.dispatch.mock.calls[0]![0].requestId)).toBe(false);
  });

  it('does not revive cancellation when a late dispatch returns an approval instead of a run', async () => {
    const f = fixture(), created = await f.create(), approvalId = randomUUID();
    let release: (value: { approvalId: string }) => void = () => {};
    const waiting = new Promise<{ approvalId: string }>(resolve => { release = resolve; });
    f.dispatch.mockImplementationOnce(async () => waiting);
    const starting = f.workflows.start(f.scope.projectId, created.id);
    await vi.waitFor(() => expect(f.dispatch).toHaveBeenCalledTimes(1));
    await f.workflows.cancel(f.scope.projectId, created.id); release({ approvalId });
    expect(await starting).toMatchObject({ status: 'cancelled', approvalId, stopPending: false });
    expect(f.cancel).not.toHaveBeenCalled();
  });

  it('ignores a completed poll that arrives after cancellation', async () => {
    const f = fixture(), created = await f.create(); await f.workflows.start(f.scope.projectId, created.id);
    let release: (value: { status: 'completed'; output: string }) => void = () => {};
    const waiting = new Promise<{ status: 'completed'; output: string }>(resolve => { release = resolve; });
    f.poll.mockImplementationOnce(async () => waiting);
    const ticking = f.workflows.tick(); await vi.waitFor(() => expect(f.poll).toHaveBeenCalledTimes(1));
    await f.workflows.cancel(f.scope.projectId, created.id); release({ status: 'completed', output: 'Late fixture response.' }); await ticking;
    expect(await f.workflows.get(f.scope.projectId, created.id)).toMatchObject({ status: 'cancelled', checks: [] });
    expect(f.verify).not.toHaveBeenCalled();
  });

  it('ignores passing verification that arrives after cancellation', async () => {
    const f = fixture(), created = await f.create(); await f.workflows.start(f.scope.projectId, created.id); f.state.runStatus = 'completed';
    let release: (value: DesktopWorkflowCheck) => void = () => {};
    const waiting = new Promise<DesktopWorkflowCheck>(resolve => { release = resolve; });
    f.verify.mockImplementationOnce(async () => waiting);
    const ticking = f.workflows.tick(); await vi.waitFor(() => expect(f.verify).toHaveBeenCalledTimes(1));
    await f.workflows.cancel(f.scope.projectId, created.id); release(passedCheck); await ticking;
    expect(await f.workflows.get(f.scope.projectId, created.id)).toMatchObject({ status: 'cancelled', checks: [] });
    expect(f.dispatch).toHaveBeenCalledTimes(1);
  });

  it('tracks unconfirmed stopped work even when blocked and retries stopping without generating work', async () => {
    const f = fixture(), created = await f.create(); await f.workflows.start(f.scope.projectId, created.id);
    f.state.definition = 'f'.repeat(64); f.cancel.mockRejectedValueOnce(new Error('Cancellation fixture not confirmed.'));
    await f.workflows.tick();
    expect(await f.workflows.get(f.scope.projectId, created.id)).toMatchObject({ status: 'blocked', stopPending: true });
    await f.workflows.tick();
    expect(await f.workflows.get(f.scope.projectId, created.id)).toMatchObject({ status: 'blocked', stopPending: false });
    expect(f.cancel).toHaveBeenCalledTimes(2); expect(f.dispatch).toHaveBeenCalledTimes(1);
  });

  it('enforces a deadline reached while dispatch is awaiting its exact run', async () => {
    const f = fixture(), created = await f.create({ maxDurationMinutes: 1 });
    f.dispatch.mockImplementationOnce(async () => { f.state.time += 60_000; return { runId: randomUUID() }; });
    const stopped = await f.workflows.start(f.scope.projectId, created.id);
    expect(stopped).toMatchObject({ status: 'failed', stopPending: false }); expect(f.cancel).toHaveBeenCalledWith(stopped.runId);
    await f.workflows.tick(); expect(f.dispatch).toHaveBeenCalledTimes(1);
  });

  it('cannot become ready when passing verification completes after the deadline', async () => {
    const f = fixture(), created = await f.create({ maxDurationMinutes: 1 }); await f.workflows.start(f.scope.projectId, created.id); f.state.runStatus = 'completed';
    f.verify.mockImplementationOnce(async () => { f.state.time += 60_000; return passedCheck; });
    await f.workflows.tick();
    expect(await f.workflows.get(f.scope.projectId, created.id)).toMatchObject({ status: 'failed', checks: [expect.objectContaining({ passed: true })] });
    expect(f.dispatch).toHaveBeenCalledTimes(1);
  });

  it('quiesces in-flight ticks before dispose resolves and prevents late database access or new work', async () => {
    const f = fixture(), created = await f.create(); await f.workflows.start(f.scope.projectId, created.id); f.state.runStatus = 'completed';
    let release: (value: DesktopWorkflowCheck) => void = () => {};
    const waiting = new Promise<DesktopWorkflowCheck>(resolve => { release = resolve; });
    f.verify.mockImplementationOnce(async () => waiting);
    const ticking = f.workflows.tick(); await vi.waitFor(() => expect(f.verify).toHaveBeenCalledTimes(1));
    let disposed = false; const disposing = f.workflows.dispose().then(() => { disposed = true; });
    await Promise.resolve(); expect(disposed).toBe(false);
    release(passedCheck); await disposing; await ticking;
    expect(await f.workflows.get(f.scope.projectId, created.id)).toMatchObject({ status: 'interrupted', checks: [] });
    await expect(f.workflows.tick()).rejects.toMatchObject({ code: 'workflow_stopped' });
    expect(f.dispatch).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('blocks a definition change during pending verification (check passed=%s)', async passed => {
    const f = fixture(), created = await f.create(); await f.workflows.start(f.scope.projectId, created.id); f.state.runStatus = 'completed';
    let release: (value: DesktopWorkflowCheck) => void = () => {};
    const waiting = new Promise<DesktopWorkflowCheck>(resolve => { release = resolve; });
    f.verify.mockImplementationOnce(async () => waiting);
    const ticking = f.workflows.tick(); await vi.waitFor(() => expect(f.verify).toHaveBeenCalledTimes(1));
    f.state.definition = 'f'.repeat(64); release({ ...passedCheck, passed }); await ticking;
    expect(await f.workflows.get(f.scope.projectId, created.id)).toMatchObject({ status: 'blocked', checks: [], stopPending: false });
    expect(f.dispatch).toHaveBeenCalledTimes(1); expect(f.cancel).not.toHaveBeenCalled();
  });

  it('blocks a worker that becomes unavailable during pending verification', async () => {
    const f = fixture(), created = await f.create(); await f.workflows.start(f.scope.projectId, created.id); f.state.runStatus = 'completed';
    f.verify.mockImplementationOnce(async () => { f.state.allowed = false; return passedCheck; });
    await f.workflows.tick();
    expect(await f.workflows.get(f.scope.projectId, created.id)).toMatchObject({ status: 'blocked', checks: [] });
    expect(f.dispatch).toHaveBeenCalledTimes(1);
  });

  it('reconciles an exact run after a crash without duplicating its already recorded source check', async () => {
    const f = fixture(), created = await f.create(), running = await f.workflows.start(f.scope.projectId, created.id); f.state.runStatus = 'completed';
    const recorded = { ...passedCheck, runId: running.runId, attempt: 1, checkedAt: new Date(f.state.time).toISOString() };
    f.sqlite.prepare("UPDATE desktop_workflows SET phase='verifying',checks_json=? WHERE id=?").run(JSON.stringify([recorded]), created.id);
    const restarted = createDesktopWorkflows(f.options);
    const ready = await restarted.continue(f.scope.projectId, created.id);
    expect(ready).toMatchObject({ status: 'ready_for_review', runId: running.runId, checks: [recorded] });
    expect(ready.checks).toHaveLength(1); expect(f.dispatch).toHaveBeenCalledTimes(1); expect(f.verify).toHaveBeenCalledTimes(1);
  });

  it('preserves original evidence and blocks if a replayed exact run reports a different checked source', async () => {
    const f = fixture(), created = await f.create(), running = await f.workflows.start(f.scope.projectId, created.id); f.state.runStatus = 'completed';
    const recorded = { ...passedCheck, runId: running.runId, attempt: 1, checkedAt: new Date(f.state.time).toISOString() };
    f.sqlite.prepare("UPDATE desktop_workflows SET phase='verifying',checks_json=? WHERE id=?").run(JSON.stringify([recorded]), created.id);
    const restarted = createDesktopWorkflows(f.options); f.state.check = { ...passedCheck, sourceHash: 'c'.repeat(64) };
    expect(await restarted.continue(f.scope.projectId, created.id)).toMatchObject({ status: 'blocked', checks: [recorded] });
    expect(f.dispatch).toHaveBeenCalledTimes(1);
  });
});
