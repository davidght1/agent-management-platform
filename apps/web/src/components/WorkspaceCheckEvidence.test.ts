import { createHash } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DesktopJobInfo, DesktopWorkspaceEvidence, ProjectDetail, ProjectResult, Run } from '@amp/office-contracts';
import { linkedWorkspaceChecks, WorkspaceCheckEvidenceView } from './WorkspaceCheckEvidence';

const content = '<!doctype html><html><head><title>Board</title></head><body><h1>Tasks</h1></body></html>';
const sha256 = createHash('sha256').update(content).digest('hex');
const date = '2026-11-16T12:00:00Z';
const result: ProjectResult = { id: 'result-a', projectId: 'office-a', title: 'Task board', kind: 'code', status: 'ready_for_review', summary: '', content, url: null, workerId: 'worker-a', taskId: 'task-a', runId: 'run-a', fileId: null, createdAt: date, updatedAt: date };
const evidence: DesktopWorkspaceEvidence = { id: 'check-a', tool: 'check_html', kind: 'html-static', path: 'index.html', sourceSha256: sha256, status: 'passed', summary: 'The exact saved HTML passed static format and syntax checks.', checks: [{ name: 'Complete single HTML document', passed: true, message: 'Browser behavior was not tested.' }], createdAt: date };
const job: DesktopJobInfo = { id: 'desktop_job-a', provider: 'ollama', projectId: result.projectId, workerId: result.workerId!, workDirectory: '/private/worker-a', observations: [], workspaceTools: true, artifacts: [{ path: 'index.html', content, sha256 }], toolEvidence: [evidence] };
const run: Run = { id: 'run-a', projectId: result.projectId, workerId: result.workerId!, taskId: result.taskId, status: 'completed', provider: 'ollama', runtime: 'ollama', model: 'local-model:3b', providerSessionId: job.id, output: 'Build response completed.', error: null, createdAt: date, finishedAt: date, desktopJob: job };
const detail: ProjectDetail = { project: { id: result.projectId, name: 'Office A', description: '', goal: '', theme: 'sage', categories: [], repositoryUrl: null, archived: false, createdAt: date, updatedAt: date, workerCount: 1, departmentCount: 1, runningCount: 0, pendingApprovalCount: 0 }, workers: [], tasks: [], approvals: [], runs: [run], activity: [], files: [], memory: { content: '', updatedAt: null } };
const match = (saved: ProjectResult = result, observed: ProjectDetail = detail, hash = sha256) => linkedWorkspaceChecks(saved, observed, hash);
const withRun = (patch: Partial<Run>) => ({ ...detail, runs: [{ ...run, ...patch }] });
const withJob = (patch: Partial<DesktopJobInfo>) => withRun({ desktopJob: { ...job, ...patch } });

describe('workspace check source attribution', () => {
  it('links a real check only to exact source content, hash, run, native job and task', () => {
    expect(match()).toEqual({ runId: 'run-a', jobId: job.id, sourceSha256: sha256, evidence: [evidence] });
  });
  it('does not borrow the latest worker run when no exact run was saved', () => {
    expect(match({ ...result, runId: null })).toBeNull();
    expect(match({ ...result, runId: 'unrelated-run' })).toBeNull();
    expect(match({ ...result, workerId: null })).toBeNull();
  });
  it('rejects cross-office, cross-worker, cross-task and mismatched native session evidence', () => {
    expect(match(result, { ...detail, project: { ...detail.project, id: 'other-office' } })).toBeNull();
    for (const patch of [{ projectId: 'other-office' }, { workerId: 'other-worker' }, { taskId: 'other-task' }, { providerSessionId: 'different-native-session' }]) expect(match(result, withRun(patch))).toBeNull();
    for (const patch of [{ projectId: 'other-office' }, { workerId: 'other-worker' }, { id: 'different-job' }, { workspaceTools: false }, { provider: 'codex' as const }]) expect(match(result, withJob(patch))).toBeNull();
  });
  it('rejects provider/API routes even if someone attaches the same metadata', () => {
    expect(match(result, withRun({ runtime: 'chat' }))).toBeNull();
    expect(match(result, withRun({ provider: 'openai' }))).toBeNull();
    expect(match(result, withRun({ executionSource: 'desktop-codex' }))).toBeNull();
    expect(match(result, withRun({ executionSource: 'provider-api' }))).toBeNull();
  });
  it('invalidates edited source including whitespace changes and false artifact hash claims', () => {
    expect(match({ ...result, content: `${content}\n` })).toBeNull();
    expect(match(result, withJob({ artifacts: [{ path: 'index.html', content: `${content}\n`, sha256 }] }))).toBeNull();
    const wrong = 'a'.repeat(64);
    expect(match(result, withJob({ artifacts: [{ path: 'index.html', content, sha256: wrong }] }))).toBeNull();
    expect(match(result, detail, wrong)).toBeNull();
    expect(match(result, detail, '')).toBeNull();
  });
  it('rejects unrelated paths, stale hashes, permission denials and prose-only check claims', () => {
    for (const patch of [{ path: 'other.html' }, { sourceSha256: 'b'.repeat(64) }, { tool: 'read_file' }, { kind: 'file-write' as const }, { status: 'denied' as const }, { checks: [] }]) expect(match(result, withJob({ toolEvidence: [{ ...evidence, ...patch }] }))).toBeNull();
  });
});

describe('workspace check evidence presentation', () => {
  it('labels static evidence conservatively while showing exact run and source provenance', () => {
    const html = renderToStaticMarkup(createElement(WorkspaceCheckEvidenceView, { linked: match()! }));
    expect(html).toContain('Static checks only');
    expect(html).toContain('Browser behavior was not tested.');
    expect(html).toContain('Product behavior beyond those checks and owner acceptance remain separate.');
    expect(html).toContain('run-a'); expect(html).toContain(job.id); expect(html).toContain(sha256);
    expect(html).not.toContain('Product verified'); expect(html).not.toContain('Product accepted');
  });
  it('shows failed individual checks even if the top level falsely claims a pass', () => {
    const linked = match(result, withJob({ toolEvidence: [{ ...evidence, kind: 'html-browser', checks: [{ name: 'Task is added', passed: false, message: 'The list did not change.' }] }] }))!;
    const html = renderToStaticMarkup(createElement(WorkspaceCheckEvidenceView, { linked }));
    expect(html).toContain('Needs attention · Static and declared browser checks');
    expect(html).toContain('Failed · Task is added'); expect(html).toContain('The list did not change.');
    expect(html).not.toContain('Passed · Static and declared browser checks');
  });
  it('escapes check messages and paths instead of treating them as rendered HTML or links', () => {
    const hostile = '<img src=x onerror=bad()>';
    const linked = match()!;
    const html = renderToStaticMarkup(createElement(WorkspaceCheckEvidenceView, { linked: { ...linked, evidence: [{ ...evidence, path: hostile, summary: '<script>bad()</script>', checks: [{ name: hostile, passed: false, message: '<svg onload=bad()>' }] }] } }));
    expect(html).toContain('&lt;img src=x onerror=bad()&gt;'); expect(html).toContain('&lt;script&gt;bad()&lt;/script&gt;');
    expect(html).toContain('&lt;svg onload=bad()&gt;'); expect(html).not.toContain('<img'); expect(html).not.toContain('<script>');
  });
});
