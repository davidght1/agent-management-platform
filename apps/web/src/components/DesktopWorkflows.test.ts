import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Task, Worker } from '@amp/office-contracts';
import { availableWorkflowTasks, DesktopWorkflowsView, workflowUrl, type DesktopWorkflow, type DesktopWorkflowsViewProps } from './DesktopWorkflows';

const worker: Worker = { id: 'worker-a', projectId: 'office-a', name: 'Local builder', role: 'Developer', jobTitle: 'Developer', department: 'Engineering', reportingManagerId: null, workspace: 'A-01', instructions: '', connectionId: 'local-connection', provider: 'ollama', runtime: 'ollama', model: 'local-model:3b', color: '#7c5cdb', avatar: 0, isManager: false, status: 'idle', currentTask: null, createdAt: '2026-11-16T12:00:00Z' };
const task: Task = { id: 'task-a', projectId: 'office-a', workerId: worker.id, title: 'Build a task board', description: 'Add and complete tasks.', status: 'queued', requiresApproval: true, createdAt: worker.createdAt, updatedAt: worker.createdAt };
const workflow: DesktopWorkflow = { id: 'workflow-a', projectId: worker.projectId, workerId: worker.id, taskId: task.id, goal: task.title, status: 'running', phase: 'generating', attempt: 1, maxAttempts: 3, maxDurationMinutes: 10, runId: 'run-a', approvalId: null, detail: 'Waiting for a real local model response.', checks: [], createdAt: worker.createdAt, updatedAt: worker.createdAt, startedAt: worker.createdAt, deadlineAt: '2026-11-16T12:10:00Z', stopPending: false, revision: 1 };
const base: DesktopWorkflowsViewProps = { projectId: worker.projectId, workers: [worker], tasks: [task], workflows: [], draft: { taskId: task.id, maxAttempts: 3, maxDurationMinutes: 10 }, loading: false, busy: false, onDraft: () => {}, onCreate: () => {}, onAction: () => {}, onRefresh: () => {} };
const render = (overrides: Partial<DesktopWorkflowsViewProps> = {}) => renderToStaticMarkup(createElement(DesktopWorkflowsView, { ...base, ...overrides }));

function taskChoices(tasks: Task[] = [task], workers: Worker[] = [worker], workflows: DesktopWorkflow[] = []) { return availableWorkflowTasks(worker.projectId, tasks, workers, workflows).map(entry => entry.id); }

describe('build and verify task boundaries', () => {
  it('offers only this office’s assigned local tasks and preserves task approval requirements', () => {
    expect(taskChoices()).toEqual([task.id]);
    expect(task.requiresApproval).toBe(true);
    const other = { ...task, id: 'other-task', projectId: 'other-office' };
    const unassigned = { ...task, id: 'unassigned', workerId: null };
    expect(taskChoices([task, other, unassigned])).toEqual([task.id]);
    expect(taskChoices([task], [{ ...worker, projectId: 'other-office' }])).toEqual([]);
  });
  it.each<Partial<Worker>>([{ runtime: 'chat' }, { runtime: 'desktop-codex' }, { connectionId: null }, { status: 'paused' }])('does not offer an unavailable local work route %j', patch => {
    expect(taskChoices([task], [{ ...worker, ...patch }])).toEqual([]);
  });
  it('excludes running tasks and all unfinished workflows including interrupted and approval-waiting work', () => {
    expect(taskChoices([{ ...task, status: 'running' }])).toEqual([]);
    for (const status of ['idle', 'running', 'waiting_approval', 'blocked', 'interrupted'] as const) expect(taskChoices([task], [worker], [{ ...workflow, status }])).toEqual([]);
    for (const status of ['ready_for_review', 'failed', 'cancelled'] as const) expect(taskChoices([task], [worker], [{ ...workflow, status }])).toEqual([task.id]);
    expect(taskChoices([task], [worker], [{ ...workflow, projectId: 'other-office' }])).toEqual([task.id]);
  });
  it('keeps a terminal workflow with unconfirmed stopping occupied and provides reconciliation instead of a new run', () => {
    const stopping = { ...workflow, status: 'cancelled' as const, stopPending: true };
    expect(taskChoices([task], [worker], [stopping])).toEqual([]);
    const html = render({ workflows: [stopping] });
    expect(html).toContain('Stopping run — confirmation pending');
    expect(html).toContain('>Check stop status</button>');
    expect(html).toContain('New work for this task stays blocked');
    expect(html).not.toContain('>Continue</button>');
    expect(html).not.toContain('>Open results</a>');
  });
  it('does not issue model or approval actions just by rendering', () => {
    const onCreate = vi.fn(), onAction = vi.fn();
    const html = render({ onCreate, onAction, workflows: [workflow] });
    expect(html).toContain('No verification evidence recorded yet.');
    expect(html).toContain('Task approvals and each tool permission still need your decision.');
    expect(onCreate).not.toHaveBeenCalled();
    expect(onAction).not.toHaveBeenCalled();
    expect(html).not.toContain('Checks passed — review required');
  });
  it('retains operational attempt and time bounds and does not offer an unselected task start', () => {
    const html = render({ draft: { ...base.draft, taskId: '' } });
    expect(html).toMatch(/aria-label="Workflow attempt limit"[^>]*min="1"[^>]*max="5"[^>]*value="3"/);
    expect(html).toMatch(/aria-label="Workflow time limit in minutes"[^>]*min="1"[^>]*max="30"[^>]*value="10"/);
    expect(html).toContain('Waiting for permissions counts toward this workflow');
    expect(html).toMatch(/<button type="submit"[^>]*disabled=""[^>]*>[\s\S]*?Start build &amp; verify<\/button>/);
  });
});

describe('workflow evidence and owner controls', () => {
  it('keeps failed checks linked to their observed run and source instead of turning model completion into success', () => {
    const html = render({ workflows: [{ ...workflow, phase: 'verifying', checks: [{ passed: false, scope: 'Browser interaction', detail: 'Adding a task did not change the task list.', runId: 'observed-run', attempt: 1, sourceHash: 'sha256:exact-html', artifact: 'index.html', checkedAt: worker.createdAt }] }] });
    expect(html).toContain('Failed · Browser interaction');
    expect(html).toContain('Adding a task did not change the task list.');
    expect(html).toContain('observed-run');
    expect(html).toContain('sha256:exact-html');
    expect(html).toContain('index.html');
    expect(html).not.toContain('Checks passed — review required');
  });
  it('shows passed checks as limited evidence requiring owner review and provides the actual results route', () => {
    const html = render({ workflows: [{ ...workflow, status: 'ready_for_review', phase: 'stopped', detail: 'The configured browser check passed.', checks: [{ passed: true, scope: 'HTML and script syntax', detail: 'The saved standalone HTML parses; behavior was not tested.', runId: 'run-a', attempt: 1, checkedAt: worker.createdAt }] }] });
    expect(html).toContain('Checks passed — review required');
    expect(html).toContain('The checks below cover only their recorded scope.');
    expect(html).toContain('behavior was not tested.');
    expect(html).toContain('href="#/office/office-a/results"');
    expect(html).not.toContain('Cancel workflow');
    expect(html).not.toContain('>Continue<');
    expect(html).not.toContain('Product accepted');
  });
  it('makes approval waiting concrete without offering an approval decision or starting automatically', () => {
    const html = render({ workflows: [{ ...workflow, status: 'waiting_approval', detail: 'Review the task proposal.', approvalId: 'approval-a' }] });
    expect(html).toContain('Waiting for your approval');
    expect(html).toContain('Review the task proposal.');
    expect(html).toContain('After reviewing, choose Continue');
    expect(html).toContain('href="#/office/office-a/approvals"');
    expect(html).toContain('>Continue</button>');
    expect(html).toContain('Cancel workflow');
    expect(html).not.toContain('Approve task');
    expect(html).not.toContain('Allow once');
  });
  it('preserves interrupted work as requiring an explicit owner continuation', () => {
    const html = render({ workflows: [{ ...workflow, status: 'interrupted', phase: 'stopped', detail: 'The application closed before verification.' }] });
    expect(html).toContain('Review its saved state before continuing.');
    expect(html).toContain('The application closed before verification.');
    expect(html).toContain('>Continue</button>');
    expect(html).toContain('Cancel workflow');
    expect(html).not.toContain('Checks passed');
  });
  it('shows status failures and disables mutation controls until a successful refresh', () => {
    const html = render({ workflows: [{ ...workflow, status: 'blocked' }], error: 'The local workspace is unavailable.' });
    expect(html).toContain('role="alert"');
    expect(html).toContain('Showing the last observed status.');
    expect(html).toMatch(/<button class="button button-primary" type="button" disabled=""[^>]*>[\s\S]*?>Continue<\/button>/);
    expect(html).toMatch(/<button class="button button-ghost" type="button" disabled=""[^>]*>[\s\S]*?Cancel workflow<\/button>/);
    expect(html).toContain('Refresh workflows');
  });
  it('filters foreign office cards and escapes artifact paths, check details and errors as text', () => {
    const html = render({ workflows: [{ ...workflow, id: 'foreign', projectId: 'other-office', goal: 'PRIVATE OTHER OFFICE', detail: 'PRIVATE DETAIL' }, { ...workflow, detail: '<img src=x onerror=bad()>', checks: [{ passed: false, scope: '<script>bad()</script>', detail: '<svg onload=bad()>', artifact: 'javascript:bad()', runId: 'run-a', attempt: 1, checkedAt: worker.createdAt }] }] });
    expect(html).not.toContain('PRIVATE OTHER OFFICE');
    expect(html).not.toContain('PRIVATE DETAIL');
    expect(html).toContain('&lt;img src=x onerror=bad()&gt;');
    expect(html).toContain('&lt;script&gt;bad()&lt;/script&gt;');
    expect(html).toContain('&lt;svg onload=bad()&gt;');
    expect(html).toContain('<code>javascript:bad()</code>');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
  });
  it('keeps path components inside their actual desktop route', () => {
    expect(workflowUrl('office-a')).toBe('/api/desktop/projects/office-a/workflows');
    expect(workflowUrl('office/a', 'run/b', 'cancel')).toBe('/api/desktop/projects/office%2Fa/workflows/run%2Fb/cancel');
    expect(workflowUrl('office-a', 'workflow-a', 'continue')).toBe('/api/desktop/projects/office-a/workflows/workflow-a/continue');
  });
});
