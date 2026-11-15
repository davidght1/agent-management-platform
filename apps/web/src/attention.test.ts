import { describe, expect, it } from 'vitest';
import type { ProjectDetail, Run, Worker } from '@amp/office-contracts';
import { OUTPUT_EMPTY_WARNING, OUTPUT_SIZE_WARNING, OUTPUT_TOKEN_LIMIT_WARNING } from '@amp/office-contracts';
import { officeAlerts } from './attention';

const worker: Worker = { id: 'worker-a', projectId: 'project-a', name: 'Log analyst', role: 'Analysis', jobTitle: '', department: '', reportingManagerId: null, workspace: '', instructions: '', connectionId: null, provider: null, runtime: 'chat', model: '', color: '#80a080', avatar: 0, isManager: false, status: 'idle', currentTask: null, createdAt: '2026-11-10T08:00:00Z' };
const run: Run = { id: 'run-a', projectId: 'project-a', workerId: worker.id, taskId: null, status: 'failed', provider: 'openai', runtime: 'chat', model: 'selected-model', providerSessionId: null, output: '', error: 'The provider could not complete the request.', createdAt: '2026-11-10T08:00:00Z', finishedAt: '2026-11-10T08:01:00Z' };
function office(overrides: Partial<ProjectDetail> = {}): ProjectDetail {
  return { project: { id: 'project-a', name: 'Logs', description: '', goal: '', theme: 'sage', categories: [], repositoryUrl: null, archived: false, createdAt: worker.createdAt, updatedAt: worker.createdAt, workerCount: 1, departmentCount: 0, runningCount: 0, pendingApprovalCount: 0 }, workers: [worker], tasks: [], approvals: [], runs: [], activity: [], memory: { content: '', updatedAt: null }, files: [], ...overrides };
}
describe('office system attention', () => {
  it('shows a recorded pending approval with the assigned worker and reason', () => {
    const alerts = officeAlerts(office({ approvals: [{ id: 'approval-a', projectId: 'project-a', taskId: 'task-a', workerId: worker.id, title: 'Inspect server logs', description: 'Review the proposed analysis before it starts.', status: 'pending', createdAt: worker.createdAt, decidedAt: null }] }));
    expect(alerts).toEqual([{ key: 'approval:approval-a', kind: 'approval', workerId: worker.id, workerName: worker.name, title: 'Inspect server logs', detail: 'Review the proposed analysis before it starts.' }]);
  });
  it('does not treat an old failed run as a current problem after a later completed run', () => {
    expect(officeAlerts(office({ runs: [run, { ...run, id: 'run-b', status: 'completed', error: null, createdAt: '2026-11-10T09:00:00Z' }] }))).toEqual([]);
  });
  it('keeps a newly failed run visible even when its worker is paused', () => {
    const alerts = officeAlerts(office({ workers: [{ ...worker, status: 'paused' }], runs: [run] }));
    expect(alerts[0]).toMatchObject({ key: 'run:run-a:failed', workerName: 'Log analyst', detail: run.error });
  });
  it('distinguishes provider-native action from an office task approval', () => {
    const alerts = officeAlerts(office({ workers: [{ ...worker, status: 'waiting_approval' }], runs: [{ ...run, status: 'running', finishedAt: null, error: 'Continue this step in your provider session.' }] }));
    expect(alerts).toEqual([{ key: 'run:run-a:provider-action', kind: 'provider_action', workerId: worker.id, workerName: worker.name, title: 'Provider action required', detail: 'Continue this step in your provider session.' }]);
    expect(alerts.some(alert => alert.kind === 'approval')).toBe(false);
  });
  it('does not expose notices or run errors from another project', () => {
    const alerts = officeAlerts(office({ runs: [{ ...run, projectId: 'project-b', error: 'FOREIGN ERROR' }], approvals: [{ id: 'foreign-approval', projectId: 'project-b', taskId: 'task-b', workerId: worker.id, title: 'FOREIGN TITLE', description: 'FOREIGN CONTEXT', status: 'pending', createdAt: worker.createdAt, decidedAt: null }] }));
    expect(alerts).toEqual([]);
  });
  it.each([OUTPUT_EMPTY_WARNING, OUTPUT_SIZE_WARNING, OUTPUT_TOKEN_LIMIT_WARNING])('surfaces an incomplete latest completed response without treating it as a failed run: %s', error => {
    const alerts = officeAlerts(office({ runs: [{ ...run, status: 'completed', error }] }));
    expect(alerts).toEqual([{ key: 'run:run-a:incomplete', kind: 'error', workerId: worker.id, workerName: worker.name, title: 'Response incomplete', detail: error }]);
  });
  it('keeps an incomplete response visible while its worker is paused', () => {
    const alerts = officeAlerts(office({ workers: [{ ...worker, status: 'paused' }], runs: [{ ...run, status: 'completed', error: OUTPUT_EMPTY_WARNING }] }));
    expect(alerts[0]).toMatchObject({ title: 'Response incomplete', detail: OUTPUT_EMPTY_WARNING });
  });
  it('clears historical incomplete attention when the worker starts or completes a newer run', () => {
    const incomplete: Run = { ...run, status: 'completed', error: OUTPUT_SIZE_WARNING };
    for (const status of ['running', 'completed'] as const) {
      expect(officeAlerts(office({ runs: [incomplete, { ...run, id: 'new-run', status, error: null, createdAt: '2026-11-10T09:00:00Z' }] }))).toEqual([]);
    }
  });
  it('ignores foreign incomplete replies and ordinary completed diagnostics', () => {
    expect(officeAlerts(office({ runs: [{ ...run, projectId: 'project-b', status: 'completed', error: OUTPUT_SIZE_WARNING }, { ...run, status: 'completed', error: 'An informational runtime note.' }] }))).toEqual([]);
  });
});
