import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Approval, Run, Worker } from '@amp/office-contracts';
import { WorkerDrawer, type WorkerDrawerProps } from './WorkerDrawer';

const worker: Worker = { id: 'worker-a', projectId: 'office-a', name: 'Builder', role: 'Frontend engineer', jobTitle: '', department: 'Engineering', reportingManagerId: null, workspace: 'A-01', instructions: '', connectionId: null, provider: 'openai', runtime: 'codex', model: 'selected-model', color: '#6031dc', avatar: 0, isManager: false, status: 'waiting_approval', currentTask: null, createdAt: '2026-11-10T08:00:00Z' };
const approval: Approval = { id: 'approval-a', projectId: worker.projectId, workerId: worker.id, taskId: 'task-a', title: 'Build accessible counter', description: 'Review the exact counter implementation proposal.', status: 'pending', createdAt: worker.createdAt, decidedAt: null };
const noop = () => {};
const base: WorkerDrawerProps = { projectId: worker.projectId, worker, workers: [worker], connections: [], tasks: [], runs: [], approvals: [], mutate: async () => true, busy: false, onClose: noop, onConnect: noop, onOpenTasks: noop, onAssign: noop, onEdit: noop, onFocus: noop, onOpenWorker: noop, onApprovals: noop, onOpenTask: noop };
const render = (props: Partial<WorkerDrawerProps>) => renderToStaticMarkup(createElement(WorkerDrawer, { ...base, ...props }));

describe('agent waiting and decision details', () => {
  it('identifies the exact local proposal and owner review action without foreign office data', () => {
    const html = render({ approvals: [approval, { ...approval, id: 'foreign', projectId: 'office-b', title: 'FOREIGN PROPOSAL' }] });
    expect(html).toContain('Build accessible counter');
    expect(html).toContain('Review the exact counter implementation proposal.');
    expect(html).toContain('Awaiting your approval');
    expect(html).toContain('Review proposal');
    expect(html).not.toContain('FOREIGN PROPOSAL');
    expect(html).not.toContain('No task in focus');
  });
  it('distinguishes external provider action and displays the actual session reference', () => {
    const run: Run = { id: 'run-a', projectId: worker.projectId, workerId: worker.id, taskId: null, provider: 'openai', runtime: 'codex', model: worker.model, status: 'running', providerSessionId: 'session-fixture-reference', output: '', error: 'Review the provider permission request.', createdAt: worker.createdAt, finishedAt: null };
    const html = render({ runs: [run] });
    expect(html).toContain('Waiting at provider');
    expect(html).toContain('Review the provider permission request.');
    expect(html).toContain('session-fixture-reference');
    expect(html).toContain('Provider session reference');
    expect(html).not.toContain('Waiting for your decision in this office');
  });
  it('does not retain a waiting notice after the recorded proposal is decided', () => {
    const html = render({ worker: { ...worker, status: 'idle' }, approvals: [{ ...approval, status: 'approved' }] });
    expect(html).not.toContain('Awaiting your approval');
    expect(html).not.toContain('Review proposal');
    expect(html).toContain('No task in focus');
  });
  it('shows a cancelled run diagnostic separately from failure or completion', () => {
    const run: Run = { id: 'cancelled-run', projectId: worker.projectId, workerId: worker.id, taskId: null, provider: 'ollama', runtime: 'ollama', model: 'local-fixture', status: 'cancelled', providerSessionId: 'local-cancelled-session', output: '', error: 'The local run stopped at its time limit.', createdAt: worker.createdAt, finishedAt: worker.createdAt };
    const html = render({ worker: { ...worker, status: 'idle' }, runs: [run] });
    expect(html).toContain('Run cancelled');
    expect(html).toContain('The local run stopped at its time limit.');
    expect(html).not.toContain('A run needs attention');
    expect(html).not.toContain('No task in focus');
    expect(html).not.toContain('Work completed');
  });
});
