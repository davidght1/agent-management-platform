import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ExternalTestRunView, ProjectDetail, ProjectResult, Run, Worker } from '@amp/office-contracts';
import { ReadableResult, ScriptDeliveryPanel, StaticSvgPreview, detectScriptResult, staticSvgDataUrl } from './ResultDelivery';

const createdAt = '2026-11-10T08:00:00Z';
const worker: Worker = { id: 'worker-a', projectId: 'office-a', name: 'Script engineer', role: 'Developer', jobTitle: '', department: 'Engineering', reportingManagerId: null, workspace: 'A-01', instructions: '', connectionId: null, provider: null, runtime: 'chat', model: 'configured-model', color: '#7c5cdb', avatar: 0, isManager: false, status: 'idle', currentTask: null, createdAt };
const provider: Run = { id: 'run-a', projectId: 'office-a', workerId: worker.id, taskId: 'task-a', status: 'completed', provider: 'openai', runtime: 'codex', model: 'recorded-model', providerSessionId: 'session-a', output: 'Saved actual worker response.', error: null, createdAt, finishedAt: createdAt };
const assisted: ExternalTestRunView = { id: 'external-a', projectId: 'office-a', workerId: worker.id, taskId: 'task-a', approvalId: null, executionSource: 'chatgpt_assisted_test', modelId: null, status: 'completed', output: 'Saved assisted response.', error: null, resultId: 'result-a', createdAt, finishedAt: createdAt, leaseExpiresAt: createdAt };
function result(overrides: Partial<ProjectResult> = {}): ProjectResult {
  return { id: 'result-a', projectId: 'office-a', title: 'Inventory script', kind: 'code', status: 'ready_for_review', summary: '', content: '#!/usr/bin/env python3\nprint("inventory")', url: null, workerId: worker.id, taskId: 'task-a', runId: null, fileId: null, createdAt, updatedAt: createdAt, ...overrides };
}
function office(overrides: Partial<ProjectDetail> = {}): ProjectDetail {
  return { project: { id: 'office-a', name: 'Test office', description: '', goal: '', theme: 'sage', categories: [], repositoryUrl: null, archived: false, createdAt, updatedAt: createdAt, workerCount: 1, departmentCount: 1, runningCount: 0, pendingApprovalCount: 0, isTestOffice: true }, workers: [worker], tasks: [{ id: 'task-a', projectId: 'office-a', workerId: worker.id, title: 'Review inventory script', description: '', status: 'done', requiresApproval: true, createdAt, updatedAt: createdAt }], files: [], memory: { content: '', updatedAt: null }, activity: [], approvals: [], runs: [], externalTest: { office: { projectId: 'office-a', executionSource: 'chatgpt_assisted_test', modelId: null, createdAt, closedAt: null }, runs: [] }, ...overrides };
}
const panel = (saved = result(), detail = office()) => renderToStaticMarkup(createElement(ScriptDeliveryPanel, { result: saved, detail }));

describe('readable saved deliverables', () => {
  it('renders report headings, lists, tables and code as readable semantic elements', () => {
    const html = renderToStaticMarkup(createElement(ReadableResult, { content: '# Delivery review\n\n**36 checks passed.**\n\n- Add tasks\n- Complete tasks\n\n1. Review\n2. Accept\n\n| Check | Outcome |\n| --- | --- |\n| Contrast | Passed |\n\n```sh\necho ready\n```' }));
    expect(html).toContain('<h1>Delivery review</h1>');
    expect(html).toContain('<strong>36 checks passed.</strong>');
    expect(html).toContain('<ul><li>Add tasks</li>');
    expect(html).toContain('<ol><li>Review</li>');
    expect(html).toContain('<th scope="col">Outcome</th>');
    expect(html).toContain('<td>Passed</td>');
    expect(html).toContain('<pre><code data-language="sh">echo ready</code></pre>');
  });

  it('escapes raw HTML and unsafe links while allowing ordinary HTTPS references', () => {
    const html = renderToStaticMarkup(createElement(ReadableResult, { content: '<script>bad()</script>\n\n[Bad](javascript:alert) [Credentials](https://user:pass@example.com/) [Docs](https://example.com/guide)' }));
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;bad()&lt;/script&gt;');
    expect(html).toContain('[Bad](javascript:alert)');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('href="https://user:pass');
    expect(html).toContain('href="https://example.com/guide"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('previews complete static SVG as a data image rather than executable HTML', () => {
    const source = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><defs><linearGradient id="paint"><stop stop-color="purple"/></linearGradient></defs><rect width="20" height="20" fill="url(\'#paint\')"/></svg>';
    expect(staticSvgDataUrl(source)).toBe(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`);
    expect(staticSvgDataUrl(`\`\`\`svg\n${source}\n\`\`\``)).toBe(staticSvgDataUrl(source));
    const html = renderToStaticMarkup(createElement(StaticSvgPreview, { content: source, title: 'Office diagram' }));
    expect(html).toContain('<img');
    expect(html).toContain('alt="Office diagram"');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('<iframe');
  });

  it.each([
    '<svg><script>bad()</script></svg>',
    '<svg onload="bad()"></svg>',
    '<svg><foreignObject><div>HTML</div></foreignObject></svg>',
    '<svg><animate attributeName="x"/></svg>',
    '<!DOCTYPE svg [<!ENTITY bad SYSTEM "file:///etc/passwd">]><svg>&bad;</svg>',
    '<svg><image href="https://example.com/image.png"/></svg>',
    '<svg><style>@import "https://example.com/style.css";</style></svg>',
    '<svg><rect fill="url(https://example.com/paint)"/></svg>',
    '<svg xml:base="https://example.com/"></svg>',
    'Some prose before <svg></svg>',
  ])('keeps active, external or mixed SVG source out of the image preview: %s', source => {
    expect(staticSvgDataUrl(source)).toBeNull();
  });
});

describe('script delivery evidence', () => {
  const localRun = (overrides: Partial<Run> = {}): Run => ({ ...provider, runtime: 'desktop-codex', executionSource: 'desktop-codex', desktopJob: { id: 'job-a', provider: 'codex', projectId: provider.projectId, workerId: provider.workerId, workDirectory: 'C:\\work\\office-a\\worker-a', processExitCode: 0, observations: ['Runtime finished generating a response.', '<script>observation stays text</script>'] }, ...overrides });
  it('recognizes explicit script fences, shebangs and linked script files without treating apps as scripts', () => {
    expect(detectScriptResult(result())).toBe('Python');
    expect(detectScriptResult(result({ content: '```powershell\nGet-Process\n```' }))).toBe('PowerShell');
    expect(detectScriptResult(result({ content: '#!/bin/bash\necho ready' }))).toBe('Bash');
    expect(detectScriptResult(result({ content: '#!/usr/bin/env -S node --test\nconsole.log("ready")' }))).toBe('Node.js');
    const detail = office({ files: [{ id: 'file-a', projectId: 'office-a', name: 'inventory.ps1', mimeType: 'text/plain', size: 12, createdAt }] });
    expect(detectScriptResult(result({ content: 'Get-Process', fileId: 'file-a' }), detail)).toBe('PowerShell');
    expect(detectScriptResult(result({ content: '```html\n<html><body>App</body></html>\n```', fileId: 'file-a' }), detail)).toBeNull();
    expect(detectScriptResult(result({ content: 'export default function App() {}', fileId: 'app-file' }), office({ files: [{ id: 'app-file', projectId: 'office-a', name: 'App.js', mimeType: 'text/javascript', size: 12, createdAt }] }))).toBeNull();
    expect(detectScriptResult(result({ content: '<!doctype html><html><body>App</body></html>' }))).toBeNull();
    expect(detectScriptResult(result({ kind: 'report' }))).toBeNull();
  });

  it('does not turn a completed task or provider reply into script execution success', () => {
    const html = panel(result({ runId: provider.id }), office({ runs: [provider] }));
    expect(html).toContain('Worker response complete');
    expect(html).toContain('Execution not verified');
    expect(html).toContain('No machine execution record or exit code is attached');
    expect(html).toContain('Provider coding sandbox · Codex');
    expect(html).toContain('Not configured · machine runner required');
    expect(html).toContain('Recorded provider response');
    expect(html).toContain('not machine stdout');
    expect(html).toContain('Saved actual worker response.');
    expect(html).not.toContain('Script succeeded');
    expect(html).not.toContain('Exit code 0');
    expect(html).not.toContain('A-01');
  });

  it('shows the exact local coding workspace and CLI exit without claiming script success', () => {
    const html = panel(result({ runId: provider.id }), office({ runs: [localRun()] }));
    expect(html).toContain('Local coding response · Codex');
    expect(html).toContain('Current computer');
    expect(html).toContain('C:\\work\\office-a\\worker-a');
    expect(html).toContain('CLI process exit code');
    expect(html).toContain('0 · not a script execution result');
    expect(html).toContain('Script execution not verified');
    expect(html).toContain('Recorded Codex observations');
    expect(html).toContain('&lt;script&gt;observation stays text&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('Script succeeded');
    expect(html).not.toContain('machine runner required');
  });

  it('shows native CLI failures as worker failures while script execution remains unverified', () => {
    const run = localRun();
    const html = panel(result({ runId: provider.id }), office({ runs: [{ ...run, provider: 'anthropic', runtime: 'desktop-claude', executionSource: 'desktop-claude', status: 'failed', error: 'Claude Code stopped before delivery.', desktopJob: { ...run.desktopJob!, provider: 'claude-code', processExitCode: 1 } }] }));
    expect(html).toContain('Worker task failed');
    expect(html).toContain('Local coding response · Claude Code');
    expect(html).toContain('1 · not a script execution result');
    expect(html).toContain('Claude Code stopped before delivery.');
    expect(html).toContain('Script execution not verified');
    expect(html).not.toContain('Script exit failed');
  });

  it('distinguishes a local model response from a script execution tool', () => {
    const run = localRun();
    const localJob = { ...run.desktopJob!, provider: 'ollama' as const };
    delete localJob.processExitCode;
    const html = panel(result({ runId: provider.id }), office({ runs: [{ ...run, provider: 'ollama', runtime: 'ollama', executionSource: 'ollama', desktopJob: localJob }] }));
    expect(html).toContain('Local model response · Ollama');
    expect(html).toContain('It does not execute scripts.');
    expect(html).toContain('Script execution not verified');
    expect(html).not.toContain('CLI process exit code');
  });

  it('does not borrow foreign native run metadata or mismatched job scope as script evidence', () => {
    const run = localRun();
    const foreign = panel(result({ runId: provider.id }), office({ runs: [{ ...run, projectId: 'office-b' }] }));
    expect(foreign).not.toContain('C:\\work\\office-a\\worker-a');
    expect(foreign).not.toContain('CLI process exit code');
    expect(foreign).not.toContain('Recorded Codex observations');
    const mismatched = panel(result({ runId: provider.id }), office({ runs: [{ ...run, desktopJob: { ...run.desktopJob!, workerId: 'worker-other', workDirectory: 'PRIVATE OTHER WORKER DIRECTORY' } }] }));
    expect(mismatched).toContain('workspace not recorded');
    expect(mismatched).not.toContain('PRIVATE OTHER WORKER DIRECTORY');
    expect(mismatched).not.toContain('CLI process exit code');
    expect(mismatched).toContain('Script execution not verified');
  });

  it('shows the exact pending task approval and ignores another task’s approval', () => {
    const detail = office();
    detail.approvals = [{ id: 'approval-other', projectId: 'office-a', taskId: 'other-task', workerId: worker.id, title: 'OTHER APPROVAL', description: '', status: 'pending', createdAt, decidedAt: null }, { id: 'approval-a', projectId: 'office-a', taskId: 'task-a', workerId: worker.id, title: 'Review concrete script proposal', description: '', status: 'pending', createdAt, decidedAt: null }];
    const html = panel(result(), detail);
    expect(html).toContain('Waiting for your approval');
    expect(html).toContain('Approval required for Review inventory script');
    expect(html).toContain('approval-a');
    expect(html).toContain('Review concrete script proposal');
    expect(html).not.toContain('OTHER APPROVAL');
    expect(html).toContain('Tasks → Approvals');
  });

  it('surfaces actual failure and recorded error without inventing a machine exit failure', () => {
    const html = panel(result({ runId: provider.id }), office({ runs: [{ ...provider, status: 'failed', error: '<failure>Provider request could not finish</failure>' }] }));
    expect(html).toContain('Worker task failed');
    expect(html).toContain('Execution not verified');
    expect(html).toContain('Recorded worker error');
    expect(html).toContain('&lt;failure&gt;Provider request could not finish&lt;/failure&gt;');
    expect(html).toContain('revise the task and test it again');
    expect(html).not.toContain('Script exit failed');
  });

  it('identifies the current assigned worker for a new approval while keeping response attribution', () => {
    const detail = office({ runs: [provider], workers: [worker, { ...worker, id: 'worker-next', name: 'Current assignee' }] });
    detail.tasks[0]!.workerId = 'worker-next'; detail.tasks[0]!.status = 'needs_approval';
    detail.approvals = [{ id: 'approval-current', projectId: 'office-a', taskId: 'task-a', workerId: 'worker-next', title: 'Current assigned work', description: '', status: 'pending', createdAt, decidedAt: null }];
    const html = panel(result({ runId: provider.id }), detail);
    expect(html).toContain('<dt>Worker</dt><dd>Current assignee</dd>');
    expect(html).toContain('Recorded provider response · Script engineer');
    expect(html).toContain('approval-current');
  });

  it('only exposes an assisted response explicitly adopted by this result', () => {
    const detail = office(); detail.externalTest!.runs = [{ ...assisted, id: 'another-result', resultId: 'other-result', output: 'OTHER PRIVATE RESPONSE' }, assisted];
    const html = panel(result(), detail);
    expect(html).toContain('Recorded assisted-test response');
    expect(html).toContain('Saved assisted response.');
    expect(html).not.toContain('OTHER PRIVATE RESPONSE');
  });

  it('excludes foreign office data and mismatched worker/task run references', () => {
    expect(panel(result(), office({ project: { ...office().project, id: 'office-b' } }))).toBe('');
    const html = panel(result({ runId: provider.id }), office({ runs: [{ ...provider, projectId: 'office-b', output: 'FOREIGN RESPONSE' }], workers: [{ ...worker, projectId: 'office-b', name: 'FOREIGN WORKER' }], approvals: [{ id: 'foreign-approval', projectId: 'office-b', taskId: 'task-a', workerId: worker.id, title: 'FOREIGN APPROVAL', description: '', status: 'pending', createdAt, decidedAt: null }] }));
    for (const secret of ['FOREIGN RESPONSE', 'FOREIGN WORKER', 'FOREIGN APPROVAL']) expect(html).not.toContain(secret);
    expect(panel(result({ runId: provider.id }), office({ runs: [{ ...provider, workerId: 'other-worker', output: 'WRONG WORKER RESPONSE' }] }))).not.toContain('WRONG WORKER RESPONSE');
    expect(panel(result({ runId: provider.id }), office({ runs: [{ ...provider, taskId: 'other-task', output: 'WRONG TASK RESPONSE' }] }))).not.toContain('WRONG TASK RESPONSE');
  });

  it('does not select an arbitrary latest worker response when the script has no linked run', () => {
    const html = panel(result(), office({ runs: [provider], tasks: [] }));
    expect(html).toContain('Not run');
    expect(html).toContain('No linked task');
    expect(html).not.toContain('Saved actual worker response.');
    expect(html).toContain('Script source');
  });
});
