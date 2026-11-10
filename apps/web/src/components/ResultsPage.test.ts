import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ExternalTestRunView, ProjectDetail, Run, Worker } from '@amp/office-contracts';
import { assistedOutputDraft, collectResultOutputs, ResultOutputList } from './ResultsPage';

const createdAt = '2026-11-10T08:00:00Z';
const worker: Worker = { id: 'worker-a', projectId: 'office-a', name: 'Test developer', role: 'Developer', jobTitle: '', department: 'Engineering', reportingManagerId: null, workspace: 'A-01', instructions: '', connectionId: null, provider: null, runtime: 'chat', model: 'configured-but-unverified-model', color: '#7c5cdb', avatar: 0, isManager: false, status: 'idle', currentTask: null, createdAt };
const assisted: ExternalTestRunView = { id: 'external-record-a', projectId: 'office-a', workerId: worker.id, taskId: 'task-a', approvalId: null, executionSource: 'chatgpt_assisted_test', modelId: null, status: 'completed', output: 'Actual saved assisted reply.', error: null, resultId: null, createdAt, finishedAt: '2026-11-10T08:01:00Z', leaseExpiresAt: '2026-11-10T08:10:00Z' };
const provider: Run = { id: 'provider-run-a', projectId: 'office-a', workerId: worker.id, taskId: null, status: 'completed', provider: 'openai', runtime: 'chat', model: 'recorded-provider-model', providerSessionId: 'session-a', output: 'Actual provider output.', error: null, createdAt, finishedAt: '2026-11-10T08:02:00Z' };
function office(overrides: Partial<ProjectDetail> = {}): ProjectDetail {
  return { project: { id: 'office-a', name: 'Test office', description: '', goal: '', theme: 'sage', categories: [], repositoryUrl: null, archived: false, createdAt, updatedAt: createdAt, workerCount: 1, departmentCount: 1, runningCount: 0, pendingApprovalCount: 0, isTestOffice: true }, workers: [worker], tasks: [{ id: 'task-a', projectId: 'office-a', workerId: worker.id, title: 'Build the reviewed page', description: '', status: 'done', requiresApproval: true, createdAt, updatedAt: createdAt }], files: [], memory: { content: '', updatedAt: null }, activity: [], approvals: [], runs: [], externalTest: { office: { projectId: 'office-a', executionSource: 'chatgpt_assisted_test', modelId: null, createdAt, closedAt: null }, runs: [assisted] }, ...overrides };
}
const noop = () => {};
function outputList(detail: ProjectDetail, busy = false) {
  return renderToStaticMarkup(createElement(ResultOutputList, { detail, results: [], busy, onOpenWorker: noop, onOpenTasks: noop, onOpenKnowledge: noop, onAdoptProvider: noop, onAdoptAssisted: noop, onOpenResult: noop }));
}

describe('assisted-test results', () => {
  it('shows an actual completed assisted reply without inventing a provider run or model', () => {
    const html = outputList(office());
    expect(html).toContain('Actual saved assisted reply.');
    expect(html).toContain('Build the reviewed page');
    expect(html).toContain('ChatGPT (assisted test)');
    expect(html).toContain('Exact model ID not verified');
    expect(html).toContain('data-execution-source="chatgpt_assisted_test"');
    expect(html).toContain('Save a copy as result');
    expect(html).not.toContain('configured-but-unverified-model');
    expect(collectResultOutputs(office())).toHaveLength(1);
    expect(office().runs).toEqual([]);
  });

  it('only includes own-office completed nonempty records belonging to an own-office worker', () => {
    const detail = office();
    detail.workers.push({ ...worker, id: 'foreign-worker', projectId: 'office-b' });
    detail.externalTest!.runs.push(
      { ...assisted, id: 'working', status: 'working', output: 'WORKING OUTPUT' },
      { ...assisted, id: 'failed', status: 'failed', output: 'FAILED OUTPUT' },
      { ...assisted, id: 'cancelled', status: 'cancelled', output: 'CANCELLED OUTPUT' },
      { ...assisted, id: 'expired', status: 'expired', output: 'EXPIRED OUTPUT' },
      { ...assisted, id: 'blank', output: ' \n ' },
      { ...assisted, id: 'foreign-project', projectId: 'office-b', output: 'FOREIGN PROJECT' },
      { ...assisted, id: 'foreign-worker-record', workerId: 'foreign-worker', output: 'FOREIGN WORKER' },
    );
    expect(collectResultOutputs(detail).map(output => output.run.id)).toEqual([assisted.id]);
    const html = outputList(detail);
    for (const absent of ['WORKING OUTPUT', 'FAILED OUTPUT', 'CANCELLED OUTPUT', 'EXPIRED OUTPUT', 'FOREIGN PROJECT', 'FOREIGN WORKER']) expect(html).not.toContain(absent);
  });

  it('does not attach assisted records to a normal or mismatched office', () => {
    const normal = office(); normal.project.isTestOffice = false;
    expect(collectResultOutputs(normal)).toEqual([]);
    const mismatched = office(); mismatched.externalTest!.office.projectId = 'office-b';
    expect(collectResultOutputs(mismatched)).toEqual([]);
    expect(assistedOutputDraft(mismatched, assisted.id)).toBeNull();
  });

  it('adopts an explicit copy with source-record attribution and no fake provider run reference', () => {
    const draft = assistedOutputDraft(office(), assisted.id)!;
    expect(draft).toMatchObject({ title: 'Build the reviewed page', kind: 'document', status: 'draft', content: assisted.output, workerId: worker.id, taskId: assisted.taskId, runId: '' });
    expect(draft.summary).toContain(assisted.id);
    expect(draft.summary).toContain('ChatGPT (assisted test)');
    expect(draft.summary).toContain('Exact model ID is not verified');
    expect(draft.summary).toContain('copy');
    expect(assistedOutputDraft(office(), 'provider-run-a')).toBeNull();
  });

  it('offers the linked saved result while retaining an explicit copy action', () => {
    const detail = office(); detail.externalTest!.runs = [{ ...assisted, resultId: 'saved-result-a' }];
    const html = outputList(detail);
    expect(html).toContain('Open saved result');
    expect(html).toContain('Save a copy as result');
    expect(outputList(office())).not.toContain('Open saved result');
  });

  it('keeps provider output attribution and normal adoption unchanged', () => {
    const detail = office({ runs: [provider] });
    const outputs = collectResultOutputs(detail);
    expect(outputs.map(output => output.source)).toEqual(['provider', 'chatgpt_assisted_test']);
    const html = outputList(detail);
    expect(html).toContain('recorded-provider-model');
    expect(html).toContain('Actual provider output.');
    expect(html).toContain('Save as result');
    expect(html).toContain('ChatGPT (assisted test)');
  });

  it('renders output as escaped text and disables adoption in an archived office', () => {
    const detail = office(); detail.project.archived = true; detail.externalTest!.runs = [{ ...assisted, output: '<script>unsafe()</script>' }];
    const html = outputList(detail);
    expect(html).toContain('&lt;script&gt;unsafe()&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('class="button button-primary" disabled=""');
    expect(html).toContain('Open conversation');
  });

  it('preserves full multilingual output so the existing result-editor byte limit can validate it', () => {
    const detail = office(); detail.externalTest!.runs = [{ ...assisted, output: 'ש'.repeat(40001) }];
    const draft = assistedOutputDraft(detail, assisted.id)!;
    expect(draft.content).toBe(detail.externalTest!.runs[0]!.output);
    expect(new TextEncoder().encode(draft.content).length).toBeGreaterThan(80000);
  });
});
