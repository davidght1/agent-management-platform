import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Approval, Connection, ExternalTestRunView, Task, Worker } from '@amp/office-contracts';
import { AgentEditor } from './AgentEditor';
import { TaskDialog } from './TaskBoard';
import { WorkerDrawer, type WorkerDrawerProps } from './WorkerDrawer';

const worker: Worker = { id: 'worker-a', projectId: 'office-a', name: 'Test analyst', role: 'Log analysis', jobTitle: '', department: 'Operations', reportingManagerId: null, workspace: '', instructions: 'Review the project logs.', connectionId: null, provider: null, runtime: 'chat', model: 'ChatGPT (assisted test)', color: '#7c5cdb', avatar: 0, isManager: false, status: 'idle', currentTask: null, createdAt: '2026-11-10T08:00:00Z' };
const task: Task = { id: 'task-a', projectId: 'office-a', workerId: worker.id, title: 'Inspect logs', description: 'Find the root cause.', status: 'queued', requiresApproval: true, createdAt: worker.createdAt, updatedAt: worker.createdAt };
const record: ExternalTestRunView = { id: 'test-run-a', projectId: worker.projectId, workerId: worker.id, taskId: task.id, approvalId: null, executionSource: 'chatgpt_assisted_test', modelId: null, status: 'completed', output: 'Recorded assisted-test reply.', error: null, resultId: null, createdAt: worker.createdAt, finishedAt: '2026-11-10T08:01:00Z', leaseExpiresAt: '2040-11-10T08:05:00Z' };
const connection: Connection = { id: 'connection-a', name: 'OpenAI account', provider: 'openai', status: 'connected', models: ['provider-model'], createdAt: worker.createdAt };
const noop = () => {};
const mutate = async () => true;
const drawerProps: WorkerDrawerProps = { projectId: worker.projectId, worker, workers: [worker], connections: [], tasks: [task], runs: [], approvals: [], mutate, busy: false, onClose: noop, onConnect: noop, onOpenTasks: noop, onAssign: noop, onEdit: noop, onFocus: noop, onOpenWorker: noop, onApprovals: noop, onOpenTask: noop };
const renderDrawer = (overrides: Partial<WorkerDrawerProps> = {}) => renderToStaticMarkup(createElement(WorkerDrawer, { ...drawerProps, ...overrides }));

function renderTask(externalTestMode: boolean, status: Task['status'] = 'queued') {
  return renderToStaticMarkup(createElement(TaskDialog, { projectId: worker.projectId, task: { ...task, status }, workers: [{ ...worker, connectionId: connection.id, provider: 'openai', model: 'provider-model' }], externalTestMode, mutate, busy: false, onClose: noop, onApprovals: noop, stale: false, onReload: noop }));
}

describe('assisted-test execution controls', () => {
  it('never enables a direct provider Run for a lab, even with connection metadata', () => {
    const html = renderTask(true);
    expect(html).toContain('external-test-run-button" disabled=""');
    expect(html).toContain('Run from connected ChatGPT chat');
    expect(html).not.toContain('Provider usage charges may apply.');
  });
  it('keeps real owner approval review available in a lab', () => {
    const html = renderTask(true, 'needs_approval');
    expect(html).toContain('class="button button-soft"><svg');
    expect(html).toContain('Review approval</button>');
  });
  it('preserves ordinary Run for an available provider-connected worker', () => {
    const html = renderTask(false);
    expect(html).toContain('class="button button-soft"><svg');
    expect(html).toContain('Run task</button>');
    expect(html).toContain('Provider usage charges may apply.');
  });
  it('disables website sends and hides provider setup in assisted-test chat', () => {
    const html = renderDrawer({ externalTestMode: true, initialTab: 'chat' });
    expect(html.match(/<textarea[^>]*>/)?.[0]).toContain('disabled=""');
    expect(html).toContain('This office does not run a provider in the background.');
    expect(html).not.toContain('Connect a model to start a conversation');
    expect(html).not.toContain('Give Test analyst a model.');
  });
  it('preserves ordinary chat input for a provider-connected worker', () => {
    const html = renderDrawer({ worker: { ...worker, connectionId: connection.id, provider: 'openai', model: 'provider-model' }, connections: [connection], initialTab: 'chat' });
    expect(html.match(/<textarea[^>]*>/)?.[0]).not.toContain('disabled=""');
    expect(html).not.toContain('Website chat sends are disabled');
  });
});

describe('assisted-test source and real records', () => {
  it('shows the real scoped reply record and states the exact model is unverified', () => {
    const html = renderDrawer({ externalTestMode: true, externalTestRuns: [record, { ...record, id: 'foreign', workerId: 'another-worker', output: 'FOREIGN WORKER OUTPUT' }] });
    expect(html).toContain('Recorded assisted-test reply.');
    expect(html).toContain('Source: ChatGPT-assisted test');
    expect(html).toContain('Exact model ID is not verified.');
    expect(html).not.toContain('FOREIGN WORKER OUTPUT');
    expect(html).not.toContain('Connect a model provider');
  });
  it('keeps pending owner approval ahead of an older completed test in current activity', () => {
    const approval: Approval = { id: 'approval-a', projectId: worker.projectId, workerId: worker.id, taskId: task.id, title: 'Owner decision first', description: 'Review this task.', status: 'pending', createdAt: worker.createdAt, decidedAt: null };
    const html = renderDrawer({ externalTestMode: true, externalTestRuns: [record], approvals: [approval] });
    expect(html).toContain('Owner decision first — awaiting your approval');
    expect(html).not.toContain('<p>Assisted-test reply saved</p>');
    expect(html).toContain('Awaiting your approval');
  });
  it('shows immutable source fields instead of provider configuration in the lab editor', () => {
    const html = renderToStaticMarkup(createElement(AgentEditor, { projectId: worker.projectId, worker, workers: [worker], connections: [connection], runs: [], externalTestMode: true, mutate, busy: false, onClose: noop, onConnect: noop, initialTab: 'model' }));
    expect(html).toContain('ChatGPT (assisted test)');
    expect(html).toContain('Exact model ID');
    expect(html).toContain('value="Not verified"');
    expect(html).not.toContain('Provider connection');
    expect(html).not.toContain('Connect provider</button>');
  });
  it('locks lab profile edits while a real test claim is active', () => {
    const html = renderToStaticMarkup(createElement(AgentEditor, { projectId: worker.projectId, worker, workers: [worker], connections: [], runs: [], externalTestMode: true, externalTestRuns: [{ ...record, status: 'working', finishedAt: null }], mutate, busy: false, onClose: noop, onConnect: noop }));
    expect(html).toContain('<fieldset class="agent-editor-body" disabled="">');
    expect(html).toContain('active assisted-test claim');
    expect(html).toContain('class="button button-primary" disabled="">Save changes</button>');
  });
});
