import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ExternalTestRunView, ProjectDetail, ProjectResult, Run, Worker } from '@amp/office-contracts';
import { assistedOutputDraft, collectResultOutputs, providerOutputDraft, ResultDeliveryMaterial, ResultMaterial, ResultOutputList, selectResultForReview } from './ResultsPage';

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

const applicationOrigin = 'https://office.example.com';
const interactiveHtml = '<!doctype html><html><body><button id="demo">Try the app</button><script>document.querySelector("button").onclick=()=>{document.querySelector("button").textContent="It works"}</script></body></html>';
function result(overrides: Partial<ProjectResult> = {}): ProjectResult {
  return { id: 'html-v1', projectId: 'office-a', title: 'Working website prototype', kind: 'code', status: 'ready_for_review', summary: '', content: interactiveHtml, url: null, workerId: worker.id, taskId: null, runId: null, fileId: null, createdAt, updatedAt: '2026-11-10T08:01:00Z', ...overrides };
}
function material(saved: ProjectResult) { return renderToStaticMarkup(createElement(ResultMaterial, { result: saved, applicationOrigin })); }

describe('interactive result previews', () => {
  it('keeps incomplete HTML as an explicitly unverified document rather than a runnable product', () => {
    const run = { ...provider, output: interactiveHtml, error: 'Output incomplete: the model reached its token limit.' };
    const detail = office({ runs: [run] });
    expect(providerOutputDraft(detail, run.id)).toMatchObject({ kind: 'document', status: 'draft', content: interactiveHtml, runId: run.id, summary: expect.stringContaining('Output incomplete:') });
    const view = outputList(detail);
    expect(view).toContain('Incomplete output');
    expect(view).toContain('Request a complete response');
    expect(view).not.toContain('result-status-accepted');
  });
  it.each([interactiveHtml, `\`\`\`html\n${interactiveHtml}\n\`\`\``, `Here is the complete app:\n\n\`\`\`html\n${interactiveHtml}\n\`\`\`\n\nTry the button and review it.`, '<svg xmlns="http://www.w3.org/2000/svg"><rect width="20" height="20"/></svg>'])('adopts a visual response as previewable code without altering its source or run evidence', output => {
    const detail = office({ runs: [{ ...provider, taskId: 'task-a', output }] });
    const draft = providerOutputDraft(detail, provider.id)!;
    expect(draft).toMatchObject({ kind: 'code', status: 'draft', content: output, runId: provider.id, workerId: worker.id, taskId: 'task-a' });
    expect(draft.content).toBe(output);
    expect(detail.runs[0]!.output).toBe(output);
    detail.externalTest!.runs = [{ ...assisted, output }];
    expect(assistedOutputDraft(detail, assisted.id)).toMatchObject({ kind: 'code', status: 'draft', content: output, runId: '' });
  });

  it('keeps ordinary documents and ambiguous mixed responses as documents without silently extracting code', () => {
    for (const output of [
      '# Delivery notes\n\nReview the report.',
      `\`\`\`html\n${interactiveHtml}\n\`\`\`\n\`\`\`js\nconst answer=42;\n\`\`\``,
      `Two pages:\n\`\`\`html\n${interactiveHtml}\n\`\`\`\n\`\`\`html\n${interactiveHtml}\n\`\`\``,
      `Separate files:\n\`\`\`html\n${interactiveHtml}\n\`\`\`\n\`\`\`js\nconst answer=42;\n\`\`\``,
      `Missing fence:\n\`\`\`html\n${interactiveHtml}`,
      `Incomplete page:\n\`\`\`html\n<html><body>Still working\n\`\`\``,
      `Incomplete script:\n\`\`\`html\n<html><body><script>stillGenerating()\n</body></html>\n\`\`\``,
    ]) {
      const detail = office({ runs: [{ ...provider, output }] });
      expect(providerOutputDraft(detail, provider.id)).toMatchObject({ kind: 'document', status: 'draft', content: output, runId: provider.id });
    }
    expect(providerOutputDraft(office({ runs: [{ ...provider, projectId: 'office-b' }] }), provider.id)).toBeNull();
    expect(providerOutputDraft(office({ runs: [{ ...provider, status: 'running' }] }), provider.id)).toBeNull();
  });

  it('loads scoped saved state before mounting an untrusted HTML preview', () => {
    const html = material(result());
    expect(html).toContain('Interactive preview');
    expect(html).toContain('Opening saved preview data');
    expect(html).not.toContain('<iframe');
    expect(html).not.toMatch(/srcdoc=/i);
    // ResultPreview's browser/route tests verify the opaque mounted frame after hydration.
    expect(html).not.toContain('allow-same-origin');
    expect(html).not.toContain('allow-top-navigation');
    expect(html).not.toContain('allow-popups');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('document.querySelector');
    expect(html).not.toContain('<pre class="result-content');
    expect(html).toContain('Saving data is not a product test or approval.');
  });

  it('offers clearly labeled Preview and Code controls with Preview selected initially', () => {
    const html = material(result());
    expect(html).toContain('aria-label="Deliverable view"');
    const active = html.match(/<button[^>]*aria-pressed="true"[^>]*>[\s\S]*?<\/button>/)?.[0];
    const inactive = html.match(/<button[^>]*aria-pressed="false"[^>]*>[\s\S]*?<\/button>/)?.[0];
    expect(active).toContain('Preview');
    expect(inactive).toContain('Code');
  });

  it('renders a complete fenced HTML file without showing the Markdown fence as app content', () => {
    const html = material(result({ content: `\`\`\`html\n${interactiveHtml}\n\`\`\`` }));
    expect(html).toContain('Opening saved preview data');
    expect(html).not.toContain('```');
  });

  it('opens one complete prose-wrapped app in Preview while retaining its exact saved source', () => {
    const source = `Delivery explanation:\n\n\`\`\`html\n${interactiveHtml}\n\`\`\`\n\nPlease test the button before accepting.`;
    const saved = result({ content: source });
    const view = material(saved);
    expect(view).toContain('Interactive preview');
    expect(view).toContain('Opening saved preview data');
    expect(view).toContain('aria-label="Deliverable view"');
    expect(view).not.toContain('Delivery explanation');
    expect(view).not.toContain('Please test the button');
    expect(view).not.toContain('<script>');
    expect(saved.content).toBe(source);
    expect(selectResultForReview([result({ id: 'newer-report', kind: 'report', updatedAt: '2026-11-12T08:00:00Z' }), saved], null, applicationOrigin)).toBe(saved);
  });

  it('keeps non-HTML code readable without executing it', () => {
    const html = material(result({ content: 'export function sum(a, b) { return a + b; }' }));
    expect(html).toContain('result-content-code');
    expect(html).toContain('export function sum(a, b)');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('aria-label="Deliverable view"');
  });

  it.each(['document', 'report'] as const)('keeps a %s as escaped readable content even if its text contains HTML', kind => {
    const html = material(result({ kind }));
    expect(html).toContain(`result-content-${kind}`);
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<iframe');
  });

  it('preserves the external website opening action and embedded preview', () => {
    const html = material(result({ kind: 'website', url: 'https://product.example.com/app', content: '' }));
    expect(html).toContain('src="https://product.example.com/app"');
    expect(html).toContain('Open full website');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('renders report headings and lists as readable text while preserving safe HTML escaping', () => {
    const html = material(result({ kind: 'report', content: '# Review results\n\n- Checkout works\n- Keep testing\n\n<script>unsafe()</script>' }));
    expect(html).toContain('<h1>Review results</h1>');
    expect(html).toContain('<li>Checkout works</li>');
    expect(html).toContain('&lt;script&gt;unsafe()&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<iframe');
  });

  it('shows a complete static SVG as an image preview, with source available behind Code', () => {
    const html = material(result({ title: 'Delivery diagram', content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="violet"/></svg>' }));
    expect(html).toContain('Image preview');
    expect(html).toContain('<img');
    expect(html).toContain('data:image/svg+xml');
    expect(html).toContain('alt="Delivery diagram"');
    expect(html).toContain('aria-label="Deliverable view"');
    expect(html).not.toContain('<iframe');
  });

  it('does not execute or preview an active SVG document', () => {
    const html = material(result({ content: '<svg xmlns="http://www.w3.org/2000/svg"><script>unsafe()</script></svg>' }));
    expect(html).toContain('result-content-code');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<iframe');
  });

  it('opens script delivery status with collapsed source instead of another expanded code pane', () => {
    const script = result({ title: 'Check service health.sh', content: '#!/usr/bin/env bash\nprintf "ready\\n"', taskId: 'task-a' });
    const html = renderToStaticMarkup(createElement(ResultDeliveryMaterial, { result: script, detail: office(), applicationOrigin }));
    expect(html).toContain('Script delivery');
    expect(html).toContain('Execution not verified');
    expect(html).toContain('Not configured · machine runner required');
    expect(html).toContain('<details class="script-delivery-source">');
    expect(html).toContain('Copy');
    expect(html).toContain('Download');
    expect(html).not.toContain('result-content-code');
    expect(html).not.toContain('<iframe');
  });
});

describe('default result selection', () => {
  it('opens a current accepted replacement while preserving explicit historical inspection', () => {
    const previous = result({ id: 'v1', updatedAt: '2026-11-12T12:00:00Z', status: 'changes_requested', replacementResultId: 'v2', supersededByResultId: 'v2' });
    const current = result({ id: 'v2', updatedAt: '2026-11-11T12:00:00Z', status: 'accepted', supersedesResultId: 'v1' });
    expect(selectResultForReview([previous, current], null, applicationOrigin)?.id).toBe('v2');
    expect(selectResultForReview([previous, current], 'v1', applicationOrigin)?.id).toBe('v1');
  });
  const oldWebsite = result({ id: 'html-v1', title: 'Website v1', updatedAt: '2026-11-10T08:01:00Z' });
  const newWebsite = result({ id: 'html-v2', title: 'Website v2', updatedAt: '2026-11-10T08:05:00Z' });
  const managerReport = result({ id: 'manager-report', kind: 'report', title: 'Manager report', content: 'The current review is ready.', updatedAt: '2026-11-10T08:10:00Z' });

  it('opens the newest runnable HTML result instead of a newer manager report on first entry', () => {
    const results = [managerReport, oldWebsite, newWebsite];
    expect(selectResultForReview(results, null, applicationOrigin)?.id).toBe('html-v2');
    expect(results.map(saved => saved.id)).toEqual(['manager-report', 'html-v1', 'html-v2']);
  });

  it('keeps an explicitly selected report stable when a newer app arrives during refresh', () => {
    expect(selectResultForReview([managerReport, oldWebsite], managerReport.id, applicationOrigin)).toBe(managerReport);
    const newest = result({ id: 'html-v3', updatedAt: '2026-11-10T08:30:00Z' });
    expect(selectResultForReview([newest, newWebsite, managerReport], managerReport.id, applicationOrigin)).toBe(managerReport);
  });

  it('prefers a more recent valid external website while ignoring a recursive dashboard URL', () => {
    const live = result({ id: 'live-website', kind: 'website', content: '', url: 'https://product.example.com', updatedAt: '2026-11-10T08:20:00Z' });
    const dashboard = result({ id: 'dashboard', kind: 'website', content: '', url: applicationOrigin, updatedAt: '2026-11-10T08:40:00Z' });
    expect(selectResultForReview([dashboard, newWebsite, live], null, applicationOrigin)).toBe(live);
  });

  it('falls back to the latest readable result when no runnable website exists', () => {
    const older = result({ id: 'source-only', content: 'const answer = 42;', updatedAt: '2026-11-10T08:01:00Z' });
    expect(selectResultForReview([older, managerReport], null, applicationOrigin)).toBe(managerReport);
    expect(selectResultForReview([], null, applicationOrigin)).toBeNull();
  });

  it('can open a newer safe SVG deliverable instead of an older website, without changing an explicit report selection', () => {
    const graphic = result({ id: 'diagram', content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><rect width="20" height="20"/></svg>', updatedAt: '2026-11-10T08:20:00Z' });
    expect(selectResultForReview([managerReport, oldWebsite, graphic], null, applicationOrigin)).toBe(graphic);
    expect(selectResultForReview([managerReport, oldWebsite, graphic], managerReport.id, applicationOrigin)).toBe(managerReport);
  });
});
