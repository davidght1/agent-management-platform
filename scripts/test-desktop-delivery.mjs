import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { desktopQaPreviewState, focusDesktopQaPreview } from './desktop-qa-focus.mjs';

// A fresh local QA owner, real installed Ollama inference, and no manufactured HTML.
// Run serially with other inference suites; this script never downloads weights.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const model = process.env.AMP_DESKTOP_TEST_MODEL;
assert.ok(model, 'Set AMP_DESKTOP_TEST_MODEL to an actually installed local text model.');
const inferenceTimeoutMs = Number(process.env.AMP_DESKTOP_TEST_INFERENCE_TIMEOUT_MS ?? 300000);
assert.ok(Number.isInteger(inferenceTimeoutMs) && inferenceTimeoutMs > 0 && inferenceTimeoutMs <= 600000, 'Inference timeout must be a positive integer no greater than ten minutes.');
const output = process.env.AMP_DESKTOP_TEST_OUTPUT ? resolve(process.env.AMP_DESKTOP_TEST_OUTPUT) : await mkdtemp(join(tmpdir(), 'agent-office-delivery-'));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(output, 'profile-'));
const evidence = { mode: 'local-desktop-real-model-delivery', model, profile, inferenceTimeoutMs, manufacturedModelOutput: false, nativeProviderLoginTested: false, paidProviderInferenceTested: false, assertions: [], runs: [], previewInteractions: [], modelPullRequests: [], rendererErrors: [] };
const sha256 = content => createHash('sha256').update(content).digest('hex');
const check = (condition, description) => { assert.ok(condition, description); evidence.assertions.push(description); console.info(`PASS ${description}`); };
let application, page;
async function launch() {
  application = await _electron.launch({ executablePath: process.env.AMP_DESKTOP_TEST_EXECUTABLE ?? resolve(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron'), args: [...(process.platform === 'win32' ? ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion'] : []), ...(process.env.AMP_DESKTOP_TEST_SOFTWARE_GL === '1' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []), ...(process.env.AMP_DESKTOP_TEST_EXECUTABLE ? [] : [resolve(root, 'apps/desktop')])], env: { ...process.env, AMP_DESKTOP_DATA_DIR: profile }, timeout: 30000 });
  page = await application.firstWindow({ timeout: 30000 });
  await application.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window?.setSize(1280, 760); window?.show(); window?.focus(); window?.webContents.focus(); });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  page.on('pageerror', error => evidence.rendererErrors.push(error.message));
  page.on('request', request => { if (request.method() === 'POST' && /^\/api\/desktop\/models\/pull(?:-batch)?$/.test(new URL(request.url()).pathname)) evidence.modelPullRequests.push({ path: new URL(request.url()).pathname }); });
  await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor({ timeout: 30000 });
}
async function api(path, method = 'GET', body) {
  const response = await page.evaluate(async ({ path, method, body }) => { const response = await fetch(path, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) }); return { status: response.status, data: await response.json() }; }, { path, method, body });
  assert.ok(response.status >= 200 && response.status < 300, `${method} ${path}: ${JSON.stringify(response.data)}`);
  return response.data;
}
async function officeTab(id, tab) { await page.evaluate(({ id, tab }) => { location.hash = `/office/${id}/${tab}`; }, { id, tab }); }
async function editWorker(projectId, worker, connection, instructions) {
  await officeTab(projectId, 'agents');
  await page.locator('.agent-card').filter({ has: page.getByRole('button', { name: worker.name, exact: true }) }).getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'Instructions', exact: true }).click();
  await dialog.getByRole('textbox', { name: /^Instructions/ }).fill(instructions);
  await dialog.getByRole('tab', { name: 'AI model', exact: true }).click();
  await dialog.getByRole('combobox', { name: /^Provider connection/ }).selectOption(connection.id);
  await dialog.getByRole('listbox', { name: 'Available models for this agent', exact: true }).selectOption(model);
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
}
async function waitForRun(projectId, runId) {
  const end = Date.now() + inferenceTimeoutMs;
  while (Date.now() < end) {
    const { run } = await api(`/api/projects/${projectId}/runs/${runId}`);
    if (['completed', 'failed', 'cancelled'].includes(run.status)) { assert.equal(run.status, 'completed', run.error ?? 'The actual local response did not complete.'); return run; }
    await new Promise(done => setTimeout(done, 1000));
  }
  throw new Error(`Real local inference did not finish within ${Math.ceil(inferenceTimeoutMs / 1000)} seconds.`);
}
async function focusPreview(resultId) {
  return (await focusDesktopQaPreview(application, page, resultId)).frame;
}
async function clickCounter(product, buttonId, expected, description) {
  const attempt = { resultId: product.saved.id, buttonId, expected: String(expected) };
  try {
    const { frame, focus } = await focusDesktopQaPreview(application, page, product.saved.id, buttonId);
    attempt.focus = focus; attempt.before = await desktopQaPreviewState(page, product.saved.id);
    await product.frame.locator(`#${buttonId}`).click();
    await frame.waitForFunction(value => document.getElementById('count')?.textContent?.trim() === String(value), expected, { timeout: 5000 });
    const observed = (await product.frame.locator('#count').innerText()).trim();
    check(observed === String(expected), description);
    evidence.previewInteractions.push({ ...attempt, passed: true, observed, after: await desktopQaPreviewState(page, product.saved.id) });
  } catch (error) {
    evidence.previewInteractions.push({ ...attempt, passed: false, error: error.message, after: await desktopQaPreviewState(page, product.saved.id).catch(() => ({ unavailable: true })) });
    throw error;
  }
}
async function generateTask(projectId, worker, title, description) {
  await officeTab(projectId, 'tasks');
  await page.getByRole('button', { name: 'New task', exact: true }).last().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Task title', { exact: true }).fill(title);
  await dialog.getByRole('textbox', { name: /^Instructions/ }).fill(description);
  await dialog.getByRole('combobox', { name: /^Assigned worker/ }).selectOption(worker.id);
  await dialog.getByRole('button', { name: 'Create task', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  let detail = await api(`/api/projects/${projectId}`);
  const task = detail.tasks.find(item => item.title === title);
  assert.ok(task, 'The actual generation task was created.');
  const originalRuns = new Set(detail.runs.map(run => run.id));
  await page.getByText(title, { exact: true }).first().click();
  await page.getByRole('button', { name: 'Run task', exact: true }).click();
  await page.getByRole('button', { name: 'Approve task', exact: true }).waitFor();
  detail = await api(`/api/projects/${projectId}`);
  const approval = detail.approvals.find(item => item.taskId === task.id && item.status === 'pending');
  check(!!approval && !detail.runs.some(run => !originalRuns.has(run.id)), `${title}: the concrete approval blocks real model inference until the isolated QA owner decides`);
  // This decision is only for the freshly created QA profile's own task.
  await page.getByRole('button', { name: 'Approve task', exact: true }).click();
  await page.getByRole('button', { name: 'Open task to run', exact: true }).click();
  await page.getByRole('button', { name: 'Run task', exact: true }).click();
  detail = await api(`/api/projects/${projectId}`);
  const started = detail.runs.find(run => run.taskId === task.id && !originalRuns.has(run.id));
  assert.ok(started, 'The approved task created its own run.');
  const run = await waitForRun(projectId, started.id);
  check(run.runtime === 'ollama' && run.model === model && run.provider === 'ollama' && !!run.output.trim(), `${title}: the configured installed local model returns an actual recorded response`);
  check(!run.output.includes('Explicit software-test HTML fixture'), `${title}: generated content is not the previous hand-written UI fixture`);
  evidence.runs.push({ purpose: title, id: run.id, taskId: task.id, approvalId: approval.id, model: run.model, runtime: run.runtime, status: run.status, providerSessionId: run.providerSessionId, sha256: sha256(run.output) });
  await writeFile(join(output, `${evidence.runs.length}-actual-model-response.txt`), run.output);
  return { run, task };
}
async function adoptRun(projectId, generated, title) {
  await officeTab(projectId, 'results');
  await page.getByRole('button', { name: /^Agent outputs/ }).click();
  const card = page.locator('.run-output-card').filter({ has: page.getByRole('heading', { name: generated.task.title, exact: true }) });
  await card.getByRole('button', { name: 'Save as result', exact: true }).click();
  const dialog = page.getByRole('dialog');
  check(await dialog.getByRole('combobox', { name: 'Kind', exact: true }).inputValue() === 'code', `${title}: adopting actual HTML automatically selects the previewable Code kind`);
  check(await dialog.getByRole('textbox', { name: /^Content \/ source/ }).inputValue() === generated.run.output, `${title}: the adoption form preserves the exact model response without replacing or editing HTML`);
  await dialog.getByRole('textbox', { name: 'Title', exact: true }).fill(title);
  await dialog.getByRole('combobox', { name: 'Review status', exact: true }).selectOption('ready_for_review');
  await dialog.getByRole('button', { name: 'Save result', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  const saved = (await api(`/api/projects/${projectId}/results`)).results.find(result => result.title === title);
  check(saved?.runId === generated.run.id && saved.taskId === generated.task.id && saved.workerId === generated.run.workerId && saved.content === generated.run.output, `${title}: the saved product keeps the exact run, task, worker and original output`);
  const frame = page.frameLocator(`iframe[title="${title} interactive preview"]`);
  await frame.locator('#count').waitFor();
  await focusPreview(saved.id);
  check(await page.getByRole('button', { name: 'Preview', exact: true }).getAttribute('aria-pressed') === 'true', `${title}: the AI-generated product opens as the interactive preview rather than code`);
  return { saved, frame };
}
async function saveFeedback(projectId, saved, content, decision) {
  await page.getByLabel(`Feedback on ${saved.title}`, { exact: true }).fill(content);
  await page.getByLabel('Feedback decision', { exact: true }).selectOption(decision);
  await page.getByRole('button', { name: decision === 'accepted' ? 'Save & accept' : 'Save & request changes', exact: true }).click();
  await page.locator('.result-feedback-list').getByText(content, { exact: true }).waitFor();
  const data = await api(`/api/projects/${projectId}/results`);
  const updated = data.results.find(result => result.id === saved.id);
  check(updated?.status === decision && data.feedback.some(item => item.resultId === saved.id && item.content === content), `${saved.title}: the real feedback and ${decision} decision are saved together`);
  return updated;
}
try {
  await launch();
  check((await api('/api/session')).desktop === true, 'The delivery scenario uses a fresh authenticated local desktop session');
  await page.getByRole('button', { name: 'Create New Organization', exact: true }).click();
  await page.getByLabel('Organization name', { exact: true }).fill('REAL AI DELIVERY QA');
  await page.getByRole('dialog').getByRole('button', { name: 'Create organization', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  const project = (await api('/api/projects')).projects.find(project => project.name === 'REAL AI DELIVERY QA');
  assert.ok(project, 'The isolated delivery office exists.'); evidence.projectId = project.id;
  let detail = await api(`/api/projects/${project.id}`);
  const manager = detail.workers.find(worker => worker.isManager); assert.ok(manager);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'AI Integration', exact: true }).click();
  const native = await api('/api/desktop/status');
  check(native.providers.find(provider => provider.provider === 'ollama')?.models.includes(model), 'The requested QA model is actually installed and exposes local text completion');
  await page.locator('.desktop-provider-ollama').getByRole('button', { name: 'Use in my offices', exact: true }).click();
  await page.locator('.desktop-provider-ollama').getByText('Added to your connections', { exact: true }).waitFor();
  const connection = (await api('/api/connections')).connections.find(connection => connection.desktopProvider === 'ollama');
  assert.ok(connection?.models.includes(model));
  await editWorker(project.id, manager, connection, 'You are the office Manager. Summarize only recorded office evidence. Use the exact deliverable title and review status, including accepted and changes_requested. Do not invent tests, approvals or completed work. Keep the answer under 180 words.');
  await officeTab(project.id, 'agents');
  await page.getByRole('button', { name: 'Add agent', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill('AI product builder');
  await dialog.getByRole('tab', { name: 'Instructions', exact: true }).click();
  await dialog.getByRole('textbox', { name: /^Instructions/ }).fill('Build very small self-contained HTML prototypes. Follow the current task precisely. Return only one complete HTML document, with inline CSS and JavaScript, without Markdown fences or prose. You cannot run a browser or machine commands in this Ollama adapter; never claim you did.');
  await dialog.getByRole('tab', { name: 'AI model', exact: true }).click();
  await dialog.getByRole('combobox', { name: /^Provider connection/ }).selectOption(connection.id);
  await dialog.getByRole('listbox', { name: 'Available models for this agent', exact: true }).selectOption(model);
  await dialog.getByRole('button', { name: 'Add agent', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  detail = await api(`/api/projects/${project.id}`);
  const builder = detail.workers.find(worker => worker.name === 'AI product builder'); assert.ok(builder);
  const v1 = await generateTask(project.id, builder, 'Generate AI counter v1', 'Create a tiny usable HTML counter app. Return ONLY one full HTML document starting <!doctype html> and ending </html>, no Markdown or explanation. Use heading AI counter. The number is in a span with id count, initially 0. A button with id inc and visible text Add 1 increments the number by exactly one each click. Use inline CSS with a pleasant purple and white design and inline JavaScript. Keep it below 2500 characters. No external resources, network, storage or imports.');
  const first = await adoptRun(project.id, v1, 'AI counter v1');
  await clickCounter(first, 'inc', 1, 'The first real-model product responds to Add 1 inside its isolated preview');
  await page.screenshot({ path: join(output, 'ai-counter-v1.png'), animations: 'disabled' });
  const change = 'Please change Add 1 into Add 2: each click must add exactly 2. Add a Reset button that returns the count to 0. Keep the existing count and inc IDs; use reset for the new button. This is owner feedback for AI counter v1.';
  await saveFeedback(project.id, first.saved, change, 'changes_requested');
  const v2 = await generateTask(project.id, builder, 'Correct AI counter from saved feedback', `The owner saved this feedback on result ${first.saved.id}: ${change}\nReturn the complete corrected HTML document ONLY, without Markdown or explanation. Keep it below 3000 characters. Visible labels must be Add 2 and Reset. Preserve the original design and heading. No external resources, network or storage.\n\nThe exact original model artifact is explicitly shared here:\n${v1.run.output}`);
  check(v2.run.output !== v1.run.output, 'The correction is a new actual model response rather than a copied first artifact');
  const second = await adoptRun(project.id, v2, 'AI counter v2');
  await clickCounter(second, 'inc', 2, 'The corrected real-model product applies the requested increment of 2');
  await clickCounter(second, 'reset', 0, 'The corrected real-model product implements the requested Reset action');
  const liveFrame = page.frames().find(frame => frame.url().includes(`/results/${second.saved.id}/preview`));
  check(await liveFrame.evaluate(() => { try { return parent.document.body.innerHTML.length === 0; } catch { return true; } }), 'The actual model-generated preview cannot read the Office parent DOM');
  check(await liveFrame.evaluate(() => typeof window.require) === 'undefined', 'The actual model-generated preview has no renderer Node access');
  await saveFeedback(project.id, second.saved, 'Verified in the desktop preview: Add 2 changes 0 to 2, and Reset returns 0. Accepted AI counter v2 replaces the requested revision of AI counter v1.', 'accepted');
  await page.screenshot({ path: join(output, 'ai-counter-v2-accepted.png'), animations: 'disabled' });
  await officeTab(project.id, 'reports');
  const beforeManager = new Set((await api(`/api/projects/${project.id}`)).runs.map(run => run.id));
  await page.getByRole('button', { name: 'Request manager briefing', exact: true }).click();
  detail = await api(`/api/projects/${project.id}`);
  const managerStarted = detail.runs.find(run => run.workerId === manager.id && !beforeManager.has(run.id)); assert.ok(managerStarted);
  const briefing = await waitForRun(project.id, managerStarted.id);
  evidence.manager = { runId: briefing.id, model: briefing.model, runtime: briefing.runtime, status: briefing.status, output: briefing.output, mentionsAcceptedArtifact: /AI counter v2/i.test(briefing.output) && /accepted/i.test(briefing.output) };
  await writeFile(join(output, 'actual-manager-response.txt'), briefing.output);
  check(evidence.manager.mentionsAcceptedArtifact, 'The real Manager response identifies the accepted AI counter v2 from current office evidence');
  await page.locator('.chat-message.message-assistant').filter({ hasText: briefing.output.slice(0, 70) }).waitFor({ timeout: 10000 });
  await page.screenshot({ path: join(output, 'actual-manager-summary.png'), animations: 'disabled' });
  const final = await api(`/api/projects/${project.id}/results`);
  evidence.results = final.results.map(({ id, title, status, runId, taskId, content }) => ({ id, title, status, runId, taskId, sha256: sha256(content) }));
  evidence.feedback = final.feedback;
  check(evidence.modelPullRequests.length === 0, 'This full real-model delivery scenario downloads no model weights');
  check(evidence.rendererErrors.length === 0, `No uncaught renderer errors occurred (${evidence.rendererErrors.length})`);
  evidence.followupMode = 'Explicit owner-created correction task; no autonomous background scheduler is claimed.';
  evidence.passed = true;
} catch (error) {
  evidence.passed = false; evidence.failure = error.stack;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png'), animations: 'disabled' }).catch(() => {});
  throw error;
} finally {
  if (application) await application.close();
  await writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
  console.info(`Real-model delivery evidence: ${join(output, 'evidence.json')}`);
}
