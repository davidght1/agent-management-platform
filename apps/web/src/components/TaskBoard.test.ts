import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Approval, Run, Task, Worker } from '@amp/office-contracts';
import { ApprovalCard, TaskBoard, TaskDialog, approvalProposal, taskPresentation } from './TaskBoard';

const worker: Worker = { id: 'worker-a', projectId: 'office-a', name: 'Assigned analyst', role: 'Log analysis', jobTitle: '', department: 'Operations', reportingManagerId: null, workspace: '', instructions: '', connectionId: 'connection-a', provider: 'openai', runtime: 'chat', model: 'selected-model', color: '#7c5cdb', avatar: 0, isManager: false, status: 'idle', currentTask: null, createdAt: '2026-11-10T08:00:00Z' };
const task: Task = { id: 'task-a', projectId: 'office-a', workerId: null, title: 'Inspect logs', description: 'Find the root cause.', status: 'queued', requiresApproval: true, createdAt: worker.createdAt, updatedAt: worker.createdAt };
const approval: Approval = { id: 'approval-a', projectId: 'office-a', taskId: task.id, workerId: worker.id, title: task.title, description: `${task.description}\n\nWorker: Recorded analyst\nProvider: anthropic\nModel: recorded-model\nRuntime: claude-managed`, status: 'pending', createdAt: worker.createdAt, decidedAt: null };
const noop = () => {};
const base = { projectId: 'office-a', workers: [worker], mutate: async () => true, busy: false, onClose: noop, onApprovals: noop, stale: false, onReload: noop };
function selectedWorker(html: string) { return html.match(/<option value="([^"]*)" selected="">/)?.[1]; }
function dialog(overrides: Partial<Parameters<typeof TaskDialog>[0]> = {}) { return renderToStaticMarkup(createElement(TaskDialog, { ...base, ...overrides })); }

describe('task assignment and execution form', () => {
  it('preselects the agent chosen by Assign for a new task', () => {
    expect(selectedWorker(dialog({ initialWorkerId: worker.id }))).toBe(worker.id);
  });
  it('preserves a saved unassigned task instead of applying the current board filter', () => {
    expect(selectedWorker(dialog({ task, initialWorkerId: worker.id }))).toBe('');
  });
  it('does not assign a task to a worker from another office', () => {
    const foreign = { ...worker, id: 'foreign-worker', projectId: 'office-b', name: 'Foreign worker' };
    const html = dialog({ workers: [worker, foreign], initialWorkerId: foreign.id });
    expect(selectedWorker(html)).toBe('');
    expect(html).not.toContain('Foreign worker');
  });
  it('keeps running task fields read-only and disables Save', () => {
    const html = dialog({ task: { ...task, workerId: worker.id, status: 'running' } });
    expect(html).toContain('required="" disabled=""');
    expect(html).toContain('<select disabled="">');
    expect(html).toContain('<button class="button button-primary" disabled="">Save changes</button>');
  });
  it('does not enable an unchanged Save that would invalidate a pending proposal', () => {
    expect(dialog({ task: { ...task, status: 'needs_approval' } })).toContain('<button class="button button-primary" disabled="">Save changes</button>');
  });
  it('keeps a stale task visible and requires an explicit latest-version review before saving or running', () => {
    const html = dialog({ task: { ...task, workerId: worker.id }, stale: true });
    expect(html).toContain('value="Inspect logs"');
    expect(html).toContain('Your draft is still here and has not been saved.');
    expect(html).toContain('Loading it discards this draft.');
    expect(html).toContain('Load latest task');
    expect(html).toContain('<button class="button button-primary" disabled="">Save changes</button>');
    expect(html).toContain('<button type="button" class="button button-soft" disabled="">');
  });
  it('routes a waiting task to Review approval rather than another Run action', () => {
    const html = dialog({ task: { ...task, workerId: worker.id, status: 'needs_approval' } });
    expect(html).toContain('Review approval</button>');
    expect(html).not.toContain('Run task</button>');
  });
  it('does not enable Run for a paused assigned worker', () => {
    const html = dialog({ task: { ...task, workerId: worker.id }, workers: [{ ...worker, status: 'paused' }] });
    expect(html).toContain('<button type="button" class="button button-soft" disabled="">');
    expect(html).toContain('Resume this worker before starting new work.');
  });
  it('prevents oversized multilingual instructions before a request is sent', () => {
    const html = dialog({ task: { ...task, description: 'ש'.repeat(17000) } });
    expect(html).toContain('These instructions are too long.');
    expect(html).toContain('<button class="button button-primary" disabled="">Save changes</button>');
  });
  it('allows an approved queued task when the worker only has another office approval pending', () => {
    const html = dialog({ task: { ...task, workerId: worker.id }, workers: [{ ...worker, status: 'waiting_approval' }] });
    expect(html).toContain('<button type="button" class="button button-soft">');
    expect(html).toContain('Run task</button>');
  });
  it('blocks a provider-native waiting run from receiving another task', () => {
    const run: Run = { id: 'run-a', projectId: 'office-a', workerId: worker.id, taskId: null, status: 'running', provider: 'openai', runtime: 'chat', model: worker.model, providerSessionId: 'session-a', output: '', error: 'Provider action required.', createdAt: worker.createdAt, finishedAt: null };
    const html = dialog({ task: { ...task, workerId: worker.id }, workers: [{ ...worker, status: 'waiting_approval' }], runs: [run] });
    expect(html).toContain('<button type="button" class="button button-soft" disabled="">');
    expect(html).toContain('This worker already has an active run.');
  });
});

describe('approval proposal review', () => {
  it('renders recorded execution details instead of later worker settings', () => {
    const html = renderToStaticMarkup(createElement(ApprovalCard, { approval, worker, task, busy: false, stale: false, onDecide: noop, onRefresh: noop, onOpenTask: noop }));
    expect(html).toContain('Recorded analyst');
    expect(html).toContain('recorded-model');
    expect(html).toContain('Anthropic');
    expect(html).not.toContain('selected-model');
    expect(html).toContain('Waiting for you');
    expect(html).toContain('No provider run has started for this proposal.');
  });
  it('shows an approved queued task ready to run without claiming execution started', () => {
    const html = renderToStaticMarkup(createElement(ApprovalCard, { approval: { ...approval, status: 'approved' }, worker, task, busy: false, stale: false, onDecide: noop, onRefresh: noop, onOpenTask: noop }));
    expect(html).toContain('Approved · ready to run');
    expect(html).toContain('Open task to run');
    expect(html).not.toContain('Waiting for you');
  });
  it('preserves legacy proposal text when no recorded execution suffix is present', () => {
    expect(approvalProposal({ ...approval, description: 'Check a line that says Worker: example' })).toMatchObject({ reason: 'Check a line that says Worker: example', provider: '', model: '' });
  });
});


describe('build task presentation stays separate from response completion', () => {
  const build = (patch: Partial<NonNullable<Task['buildWorkflow']>> = {}): NonNullable<Task['buildWorkflow']> => ({ id: 'build-a', status: 'failed', attempt: 1, maxAttempts: 3, stopPending: false, definitionChanged: false, resultStatus: null, ...patch });
  const builtTask = (patch: Partial<NonNullable<Task['buildWorkflow']>> = {}): Task => ({ ...task, workerId: worker.id, status: 'done', buildWorkflow: build(patch) });
  const board = (items: Task[]) => renderToStaticMarkup(createElement(TaskBoard, { projectId: task.projectId, tasks: items, workers: [worker], mutate: async () => true, busy: false, onApprovals: noop }));
  const column = (html: string, key: string) => html.split(`class="kanban-column column-${key}"`)[1]?.split('class="kanban-column column-')[0] ?? '';

  it.each([
    ['failed', 'Build failed', 'red'],
    ['blocked', 'Build blocked', 'red'],
    ['interrupted', 'Build interrupted', 'amber'],
    ['cancelled', 'Build cancelled', 'neutral'],
  ] as const)('keeps a response-complete %s build in Review with a precise label', (status, label, tone) => {
    const saved = builtTask({ status });
    expect(taskPresentation(saved)).toEqual({ columnKey: 'review', label, tone });
    const html = board([saved]);
    expect(column(html, 'review')).toContain(task.title);
    expect(column(html, 'review')).toContain(label);
    expect(column(html, 'done')).not.toContain(task.title);
    expect(html).toContain('Failed builds and unconfirmed stops need attention even when the agent response is complete.');
    expect(html).not.toContain('>Needs approval<');
    expect(saved.status).toBe('done'); expect(saved.updatedAt).toBe(task.updatedAt);
  });

  it('shows an unconfirmed stop in Review even after an accepted result or a terminal workflow status', () => {
    const saved = builtTask({ status: 'ready_for_review', resultStatus: 'accepted', stopPending: true });
    expect(taskPresentation(saved)).toEqual({ columnKey: 'review', label: 'Stop not confirmed', tone: 'amber' });
    const html = board([saved]);
    expect(column(html, 'review')).toContain('Stop not confirmed');
    expect(column(html, 'done')).not.toContain(task.title);
  });

  it('places actual building in progress and an unstarted workflow in To do regardless of old response status', () => {
    expect(taskPresentation(builtTask({ status: 'running', resultStatus: 'accepted' }))).toEqual({ columnKey: 'running', label: 'Build in progress', tone: 'blue' });
    expect(taskPresentation(builtTask({ status: 'idle' }))).toEqual({ columnKey: 'queued', label: 'Build ready to start', tone: 'neutral' });
    expect(column(board([builtTask({ status: 'running' })]), 'running')).toContain(task.title);
    expect(column(board([builtTask({ status: 'idle' })]), 'queued')).toContain(task.title);
  });

  it('uses approval language only when the build actually waits for approval', () => {
    const saved = builtTask({ status: 'waiting_approval' });
    expect(taskPresentation(saved)).toEqual({ columnKey: 'review', label: 'Build needs approval', tone: 'amber' });
    expect(column(board([saved]), 'review')).toContain('Build needs approval');
    expect(board([builtTask({ status: 'blocked' })])).not.toContain('>Build needs approval<');
  });

  it.each([
    [null, 'Checks passed · result missing'],
    ['draft', 'Draft result · review needed'],
    ['ready_for_review', 'Checks passed · review result'],
    ['changes_requested', 'Changes requested'],
  ] as const)('keeps a checked build with %s result in Review until owner acceptance', (resultStatus, label) => {
    const saved = builtTask({ status: 'ready_for_review', resultStatus });
    expect(taskPresentation(saved)).toMatchObject({ columnKey: 'review', label, tone: 'amber' });
    const html = board([saved]);
    expect(column(html, 'review')).toContain(label);
    expect(column(html, 'done')).not.toContain(task.title);
    expect(html).toContain('Build tasks stay in Review until their exact result is accepted in Results.');
  });

  it('keeps an edited accepted task goal in Review without changing its historical acceptance or response version', () => {
    const saved = { ...builtTask({ status: 'ready_for_review', resultStatus: 'accepted', definitionChanged: true }), title: 'Inspect newly added log sources', description: 'The owner expanded the requested work.' };
    expect(taskPresentation(saved)).toEqual({ columnKey: 'review', label: 'Task changed · rebuild needed', tone: 'amber' });
    const html = board([saved]);
    expect(column(html, 'review')).toContain(saved.title);
    expect(column(html, 'review')).toContain('Task changed · rebuild needed');
    expect(column(html, 'done')).not.toContain(saved.title);
    expect(saved.buildWorkflow?.resultStatus).toBe('accepted');
    expect(saved.status).toBe('done'); expect(saved.updatedAt).toBe(task.updatedAt);
  });

  it('does not display a previous accepted build as Done after its task is reassigned', () => {
    const saved = { ...builtTask({ status: 'ready_for_review', resultStatus: 'accepted', definitionChanged: true }), workerId: 'different-assigned-worker' };
    const html = board([saved]);
    expect(column(html, 'review')).toContain(task.title);
    expect(column(html, 'review')).toContain('Task changed · rebuild needed');
    expect(column(html, 'done')).not.toContain(task.title);
    expect(html).not.toContain('>Accepted<');
    expect(saved.workerId).toBe('different-assigned-worker');
    expect(saved.buildWorkflow?.resultStatus).toBe('accepted');
  });

  it('places only a ready build with its exact accepted result in Done', () => {
    const saved = builtTask({ status: 'ready_for_review', resultStatus: 'accepted' });
    expect(taskPresentation(saved)).toEqual({ columnKey: 'done', label: 'Accepted', tone: 'green' });
    const html = board([saved]);
    expect(column(html, 'done')).toContain(task.title);
    expect(column(html, 'done')).toContain('>Accepted<');
    expect(column(html, 'review')).not.toContain(task.title);
    expect(taskPresentation(builtTask({ status: 'failed', resultStatus: 'accepted' }))).toMatchObject({ columnKey: 'review', label: 'Build failed' });
  });

  it('keeps ordinary and hosted task placement and labels unchanged', () => {
    for (const [status, columnKey, label] of [
      ['queued', 'queued', 'Queued'], ['running', 'running', 'In progress'], ['needs_approval', 'review', 'Needs approval'], ['failed', 'review', 'Needs attention'], ['done', 'done', 'Done'],
    ] as const) expect(taskPresentation({ ...task, status })).toMatchObject({ columnKey, label });
    const html = board([{ ...task, status: 'done' }]);
    expect(column(html, 'done')).toContain(task.title);
    expect(column(html, 'done')).toContain('>Done<');
    expect(html).toContain('Done records that the agent delivered a response.');
    expect(html).not.toContain('Build tasks stay in Review');
  });

  it('shows build status in the editor while preserving its loaded response status and version', () => {
    const saved = Object.freeze(builtTask());
    const html = dialog({ task: saved });
    expect(html).toContain('Build workflow: Build failed.');
    expect(html).toContain('The response task status below is separate from build checks and result acceptance.');
    expect(html).toContain('<option value="done" selected="">Done</option>');
    expect(saved.status).toBe('done'); expect(saved.updatedAt).toBe(task.updatedAt);
  });

  it('does not place a task or worker from another office into this board', () => {
    const html = board([{ ...builtTask(), id: 'foreign-task', projectId: 'other-office', title: 'PRIVATE OTHER TASK' }, builtTask()]);
    expect(html).not.toContain('PRIVATE OTHER TASK');
    expect(column(html, 'review')).toContain(task.title);
  });
});
