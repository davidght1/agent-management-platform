import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Approval, Run, Task, Worker } from '@amp/office-contracts';
import { ApprovalCard, TaskDialog, approvalProposal } from './TaskBoard';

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
