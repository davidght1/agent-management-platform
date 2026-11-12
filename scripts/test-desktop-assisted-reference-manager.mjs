import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { qaNumericMetricEquals } from './desktop-qa-numeric.mjs';

// Separate QA-only follow-up. Never modifies the 1,143-pass product receipt,
// product data, pending approval, native integrations, provider records or source.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const base = '/workspace/scratch/desktop-e2e/foreground-reference-profile';
const output = join(base, 'qa/manager-approval');
await mkdir(output, { recursive: true, mode: 0o700 });
const session = JSON.parse(await readFile(join(base, 'private/session.json'), 'utf8'));
const ledger = JSON.parse(await readFile(join(base, 'private/manager-proof-ledger.json'), 'utf8'));
const products = JSON.parse(await readFile(join(base, 'private/reference-ledger.json'), 'utf8')).products;
const reply = await readFile(join(base, 'private/manager-actual-foreground-reply.txt'), 'utf8');
const productReceiptPath = join(base, 'qa/evidence.json');
const productReceiptBytes = await readFile(productReceiptPath);
const productReceipt = JSON.parse(productReceiptBytes);
const sha = value => createHash('sha256').update(value).digest('hex');
const stable = data => JSON.stringify(Object.fromEntries(Object.entries(data).sort(([a], [b]) => a.localeCompare(b))));
assert.equal(ledger.mode, 'controlled-foreground-reference-manager-proof');
assert.equal(session.mode, 'controlled-foreground-reference');
assert.ok(session.running && productReceipt.accepted);
const evidence = { mode: 'controlled-foreground-reference-manager-approval-actual-ui', scope: 'Separate actual Office UI follow-up: one Manager report, three previously accepted code products, one pending Builder approval. This is not native/provider/Ollama/production E2E.', startedAt: new Date().toISOString(), projectId: ledger.projectId, managerId: ledger.managerId, builderId: ledger.builderId, pendingTaskId: ledger.pendingTaskId, approvalId: ledger.approvalId, reportTaskId: ledger.reportTaskId, reportRunId: ledger.reportRunId, reportResultId: ledger.reportResultId, reportSha256: ledger.reportSha256, originalProductReceiptSha256: sha(productReceiptBytes), approvalDecisionSubmitted: false, generatedContentModified: false, providerCalls: 0, tests: [], screenshots: [], forbiddenRequests: [], rendererErrors: [], observations: [] };
const receiptPath = join(base, 'qa/manager-approval-evidence.json');
try {
  const previous = await readFile(receiptPath), previousData = JSON.parse(previous);
  const previousFile = 'previous-manager-attempt-' + sha(previous) + '.json';
  await writeFile(join(output, previousFile), previous, { mode: 0o600 });
  evidence.previousHarnessAttempts = [{ receipt: 'manager-approval/' + previousFile, sha256: sha(previous), priorPassed: previousData.passed, reason: previousData.error?.message ?? null, correction: previousData.error?.message?.includes('distinct Manager document preserves') ? 'The actual result kind is report; the initial harness incorrectly expected document. The corrected check verifies exact report kind. No source or Office review state was changed.' : null }];
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const save = () => writeFile(receiptPath, JSON.stringify(evidence, null, 2), { mode: 0o600 });
function check(value, name, details) {
  evidence.tests.push({ name, passed: !!value, ...(details === undefined ? {} : { details }) });
  console.info((value ? 'PASS ' : 'FAIL ') + name);
  if (!value) throw new Error(name);
}
let browser, page;
async function api(path) {
  const data = await page.evaluate(async path => { const response = await fetch(path, { signal: AbortSignal.timeout(15000) }); return { status: response.status, body: await response.json() }; }, path);
  assert.equal(data.status, 200, 'Read-only API status for ' + path);
  return data.body;
}
async function tab(name) {
  if (await page.getByRole('button', { name: 'Close worker workspace', exact: true }).count()) await page.getByRole('button', { name: 'Close worker workspace', exact: true }).click();
  await page.evaluate(({ projectId, name }) => { location.hash = '/office/' + projectId + '/' + name; }, { projectId: ledger.projectId, name });
  await page.getByRole('heading', { name: name[0].toUpperCase() + name.slice(1), exact: true }).waitFor();
  await page.locator('.office-loading').waitFor({ state: 'hidden' });
}
async function screenshot(name, locator) {
  const file = name + '.png';
  if (locator) await locator.screenshot({ path: join(output, file) }); else await page.screenshot({ path: join(output, file), fullPage: true });
  evidence.screenshots.push('manager-approval/' + file);
}
async function invariants(label) {
  const detail = await api('/api/projects/' + ledger.projectId);
  const approval = detail.approvals.find(item => item.id === ledger.approvalId);
  const task = detail.tasks.find(item => item.id === ledger.pendingTaskId);
  const managerRun = detail.externalTest.runs.find(item => item.id === ledger.reportRunId);
  const builder = detail.workers.find(item => item.id === ledger.builderId);
  check(approval?.status === 'pending' && approval.decidedAt === null && approval.taskId === ledger.pendingTaskId && approval.workerId === ledger.builderId && task?.requiresApproval === true && task.status === 'needs_approval' && task.workerId === ledger.builderId && task.title === ledger.pendingTaskTitle, label + ': exact Builder task and concrete approval remain pending and undecided');
  check(builder.status === 'waiting_approval' && !detail.externalTest.runs.some(run => run.taskId === ledger.pendingTaskId) && !detail.runs.some(run => run.taskId === ledger.pendingTaskId), label + ': Builder is waiting for approval with no hidden run for this pending task');
  check(detail.runs.length === 0 && detail.workers.every(worker => worker.connectionId === null) && (await api('/api/connections')).connections.length === 0, label + ': zero normal provider runs or connections');
  check(managerRun?.status === 'completed' && managerRun.executionSource === 'chatgpt_assisted_test' && managerRun.modelId === null && managerRun.workerId === ledger.managerId && managerRun.taskId === ledger.reportTaskId && managerRun.resultId === ledger.reportResultId && managerRun.output === reply && sha(managerRun.output) === ledger.reportSha256, label + ': Manager completed external record preserves exact reply/source, null model and exact result/task linkage');
  const results = (await api('/api/projects/' + ledger.projectId + '/results')).results;
  const report = results.find(item => item.id === ledger.reportResultId);
  check(report && report.kind === 'report' && report.runId === null && report.workerId === ledger.managerId && report.taskId === ledger.reportTaskId && report.content === reply && sha(report.content) === ledger.reportSha256, label + ': distinct Manager report preserves raw reply/hash and is not a fourth code product');
  const reportTask = detail.tasks.find(task => task.id === ledger.reportTaskId);
  check(reportTask?.status === 'done' && reportTask.workerId === ledger.managerId, label + ': Manager report task is actually completed');
  const codeObservations = [];
  for (const product of products) {
    const original = productReceipt.products.find(item => item.id === product.id);
    const d = product.projectId === ledger.projectId ? detail : await api('/api/projects/' + product.projectId);
    const result = (await api('/api/projects/' + product.projectId + '/results')).results.find(item => item.id === product.resultId);
    const state = (await api('/api/projects/' + product.projectId + '/results/' + product.resultId + '/preview-state')).state;
    const expired = d.externalTest.runs.find(item => item.id === product.expiredAttempt.runId);
    check(result?.kind === 'code' && result.status === 'accepted' && sha(result.content) === product.rawSourceSha256 && state.sourceHash === original.persistedState.sourceHash && sha(stable(state.data)) === original.persistedState.dataSha256 && state.revision === original.persistedState.revision, label + ': original ' + product.id + ' remains accepted with exact source and unchanged preview data/revision');
    check(expired?.status === 'expired' && expired.output === '' && expired.resultId === null, label + ': original ' + product.id + ' outage attempt remains expired without fabricated output/result');
    codeObservations.push({ id: product.id, resultId: product.resultId, status: result.status, sourceSha256: sha(result.content), dataSha256: sha(stable(state.data)), revision: state.revision });
  }
  check(detail.project.pendingApprovalCount === 1 && detail.approvals.filter(item => item.status === 'pending').length === 1, label + ': actual current Office pending count is exactly one');
  evidence.codeProducts = codeObservations;
  evidence.report = { title: report.title, kind: report.kind, status: report.status, bytes: Buffer.byteLength(reply), words: reply.trim().split(/\s+/u).length, sourceSha256: sha(reply), executionSource: managerRun.executionSource, modelId: managerRun.modelId, providerRunId: report.runId };
  evidence.pending = { taskId: task.id, title: task.title, taskStatus: task.status, approvalId: approval.id, approvalStatus: approval.status, decidedAt: approval.decidedAt, builderStatus: builder.status, builderTaskRunCount: 0 };
  return { detail, approval, task, report };
}
try {
  for (const file of ['test-desktop-assisted-reference-manager.mjs', 'desktop-qa-numeric.mjs']) {
    const source = await readFile(join(root, 'scripts', file)), digest = sha(source), snapshot = 'executed-' + digest + '-' + file;
    await writeFile(join(output, snapshot), source, { mode: 0o600 });
    evidence.executedSources ??= []; evidence.executedSources.push({ path: 'scripts/' + file, sha256: digest, snapshot: 'manager-approval/' + snapshot });
  }
  check(sha(reply) === ledger.reportSha256 && Buffer.byteLength(reply) === ledger.reportBytes && reply.trim().split(/\s+/u).length === 124, 'Actual Manager reply is the exact124-word1309-byte foreground reply from the private proof ledger');
  await writeFile(join(output, 'manager-report-exact-source.txt'), reply, { mode: 0o600 });
  browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1360, height: 1000 } });
  await context.addCookies([{ name: session.cookieName, value: session.sessionToken, url: session.origin, httpOnly: true, sameSite: 'Strict' }]);
  page = await context.newPage(); page.setDefaultTimeout(10000);
  page.on('pageerror', error => evidence.rendererErrors.push(error.message));
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== session.origin && !['about:', 'data:', 'blob:'].includes(url.protocol)) evidence.forbiddenRequests.push({ origin: url.origin });
    if (url.pathname.startsWith('/api/') && !['GET', 'HEAD'].includes(request.method()) && !(request.method() === 'POST' && url.pathname === '/api/projects/' + ledger.projectId + '/results/' + ledger.reportResultId + '/feedback')) evidence.forbiddenRequests.push({ method: request.method(), path: url.pathname });
  });
  await page.goto(session.origin); await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor();
  const before = await invariants('Before UI review');
  await tab('approvals');
  const card = page.locator('.approval-card').filter({ has: page.getByRole('heading', { name: ledger.pendingTaskTitle, exact: true }) });
  check(await card.count() === 1 && (await card.locator('.approval-author strong').innerText()) === 'Builder' && (await card.innerText()).includes('Needs your approval'), 'Actual Approvals UI shows exactly the pending task, Builder and awaiting-owner state');
  check((await card.locator('.approval-description').textContent()) === before.task.description, 'Actual approval UI shows the exact concrete action and owner-wait requirement');
  const fields = await card.locator('.approval-context > div').evaluateAll(elements => Object.fromEntries(elements.map(el => [el.querySelector('dt').textContent, el.querySelector('dd').textContent])));
  check(fields.Action === 'Run the task shown above' && fields['Assigned agent'] === 'Builder' && fields.Provider === 'ChatGPT-assisted test (no provider API)', 'Actual approval context binds the action and assigned worker to assisted-test source');
  evidence.observations.push({ kind: 'visible-approval-context', ...fields, note: 'The generic chat runtime caption reads Conversation · provider API; the adjacent exact Provider field explicitly says no provider API, and actual normal runs/connections remain zero. No native-integration claim is made.' });
  check(await card.getByRole('button', { name: 'Approve task', exact: true }).isEnabled() && await card.getByRole('button', { name: 'Reject', exact: true }).isEnabled(), 'Owner approval decision controls are visible; test does not activate either');
  check((await page.locator('.approvals-panel .panel-toolbar').innerText()).includes('1 awaiting you'), 'Actual Approvals UI pending badge shows exactly one awaiting owner');
  await screenshot('approvals-pending');

  await tab('reports');
  const pendingMetric = page.locator('.report-metric').filter({ hasText: 'Pending office approvals' });
  check(qaNumericMetricEquals(await pendingMetric.locator('strong').innerText(), 1), 'Actual Reports UI pending-office-approvals metric is the complete finite value1');
  check(await page.getByRole('button', { name: 'Request manager briefing', exact: true }).isDisabled() && (await page.locator('.report-page').innerText()).includes('This test manager responds through the connected ChatGPT conversation while it is active.'), 'Native/provider briefing button is disabled with the correct foreground assisted-test explanation');
  check((await page.locator('.report-page').innerText()).includes('Assisted-test replies are recorded in each agent profile and Results. The provider-run history below remains separate.') && (await page.locator('.report-page').innerText()).includes('No recorded runs yet'), 'Reports correctly separates assisted replies from empty provider-run history');
  const builderReportRow = page.locator('.report-agent-table tbody tr').filter({ has: page.getByRole('button', { name: /^Builder/ }) });
  check((await builderReportRow.innerText()).includes('Needs approval'), 'Actual Reports Builder row shows Needs approval');
  await screenshot('reports-pending-and-source');

  await builderReportRow.getByRole('button', { name: /^Builder/ }).click();
  const builderDrawer = page.getByRole('complementary', { name: 'Builder workspace', exact: true });
  check((await builderDrawer.locator('.agent-profile-badges').innerText()).includes('Awaiting your approval') && (await builderDrawer.locator('.agent-activity-card').innerText()).includes(ledger.pendingTaskTitle), 'Actual Builder profile shows the exact pending task and awaiting-approval status');
  check((await builderDrawer.locator('.owner-approval-notice').innerText()).includes('No provider run has started for these proposals.') && await builderDrawer.getByRole('button', { name: 'Review approvals', exact: true }).isVisible(), 'Builder profile exposes the owner-decision link and explicitly says no provider run started');
  await screenshot('builder-awaiting-approval', builderDrawer);
  await builderDrawer.getByRole('button', { name: 'Review approvals', exact: true }).click();
  await page.getByRole('heading', { name: 'Approvals', exact: true }).waitFor();
  check(await page.locator('.approval-card').filter({ has: page.getByRole('heading', { name: ledger.pendingTaskTitle, exact: true }) }).count() === 1, 'Builder profile Review approvals link opens the actual exact pending proposal');

  await tab('reports'); await page.getByRole('button', { name: 'Open manager', exact: true }).click();
  const managerDrawer = page.getByRole('complementary', { name: 'Manager workspace', exact: true });
  check((await managerDrawer.locator('.agent-profile-model').innerText()).includes('ChatGPT (assisted test)') && (await managerDrawer.locator('.agent-profile-model').innerText()).includes('Exact model ID not verified'), 'Actual Manager profile identifies ChatGPT-assisted source and unverified exact model');
  const managerRecord = managerDrawer.locator('.external-test-records article');
  check(await managerRecord.count() === 1 && (await managerRecord.innerText()).includes('Reply saved') && (await managerRecord.innerText()).includes('Source: ChatGPT-assisted test'), 'Manager profile has the one actual completed assisted-test record');
  await managerRecord.getByText('Saved response', { exact: true }).click();
  check((await managerRecord.locator('details p').textContent()) === reply && sha(await managerRecord.locator('details p').textContent()) === ledger.reportSha256, 'Manager profile saved response is the exact foreground reply and SHA256');
  await managerRecord.scrollIntoViewIfNeeded(); await screenshot('manager-profile-saved-response', managerDrawer);
  await managerDrawer.getByRole('tab', { name: 'Chat', exact: true }).click();
  await managerDrawer.locator('.chat-loading').waitFor({ state: 'hidden' });
  const message = managerDrawer.locator('.chat-message.message-assistant').filter({ hasText: reply.slice(0, 70) });
  check(await message.count() === 1 && (await message.locator('.message-content').textContent()) === reply && (await message.locator('.external-test-message-source').innerText()) === 'ChatGPT-assisted test', 'Actual Manager chat displays the exact saved report with its assisted-test badge');
  check(await managerDrawer.getByRole('textbox', { name: 'Message Manager', exact: true }).isDisabled() && await managerDrawer.getByRole('button', { name: 'Send message', exact: true }).isDisabled(), 'Website Manager chat send controls remain disabled in foreground assisted mode');
  await screenshot('manager-chat-actual-reply', managerDrawer);

  await tab('results');
  await page.locator('.result-card').filter({ has: page.getByRole('heading', { name: before.report.title, exact: true }) }).click();
  check((await page.locator('.result-workspace h2').innerText()) === before.report.title && (await page.locator('.result-workspace .readable-result').locator('p').allTextContents()).join('\n\n') === reply.trim(), 'Actual Results document renders every exact Manager report paragraph');
  check((await page.locator('.result-workspace').innerText()).includes('Report result') && await page.locator('.result-workspace iframe').count() === 0, 'Manager report is a readable document rather than a fourth code application');
  const facts = await invariants('After UI review before report acceptance');
  check(reply.includes(products.find(p => p.id === 'taskboard').resultId) && reply.includes(ledger.pendingTaskId) && reply.includes(ledger.approvalId) && reply.includes('accepted') && reply.includes('המשימה טרם רצה') && reply.includes('פג לפני הגשת תשובה') && reply.includes('זהות המודל המדויקת אינה מאומתת') && facts.approval.status === 'pending', 'Actual report statements match accepted current result, pending unexecuted Builder task, expired old attempt and unverified source');
  check(evidence.forbiddenRequests.length === 0 && evidence.rendererErrors.length === 0 && evidence.tests.every(test => test.passed), 'Every separate Manager/approval check passes before any report acceptance');
  const feedback = 'Accepted this Manager report after actual Office UI/API review. The exact current accepted taskboard result, pending Builder proposal and unexecuted task, old expired attempt and ChatGPT-assisted unverified-model source all match recorded facts. This is a separate report document, not a fourth code product or native/provider E2E. The Builder approval remains pending and undecided. Exact reply SHA256 ' + ledger.reportSha256 + '.';
  await page.getByLabel('Feedback on ' + facts.report.title, { exact: true }).fill(feedback);
  await page.getByLabel('Feedback decision', { exact: true }).selectOption('accepted');
  await page.getByRole('button', { name: 'Save & accept', exact: true }).click();
  await page.locator('.result-feedback-list').getByText(feedback, { exact: true }).waitFor();
  const accepted = await api('/api/projects/' + ledger.projectId + '/results');
  check(accepted.results.find(result => result.id === ledger.reportResultId)?.status === 'accepted' && accepted.feedback.some(item => item.resultId === ledger.reportResultId && item.content === feedback), 'Actual UI feedback accepts only the distinct Manager report after every check passes');
  evidence.reportFeedback = { decision: 'accepted', content: feedback };
  await screenshot('manager-report-accepted-office');
  await invariants('After report acceptance');
  check(sha(await readFile(productReceiptPath)) === evidence.originalProductReceiptSha256, 'Original1,143-pass product receipt remains byte-for-byte unchanged');
  check(evidence.forbiddenRequests.length === 0 && evidence.rendererErrors.length === 0, 'No approval/provider/product mutation requests or renderer errors occurred');
  evidence.passed = true; evidence.reportAccepted = true; evidence.finishedAt = new Date().toISOString();
} catch (error) {
  evidence.passed = false; evidence.error = { name: error.name, message: error.message }; evidence.finishedAt = new Date().toISOString();
  try { await screenshot('failure-office'); } catch { /* Preserve primary error. */ }
  console.error(error.name + ': ' + error.message); process.exitCode = 1;
} finally { await save(); await browser?.close(); }
console.info(JSON.stringify({ passed: evidence.passed, reportAccepted: evidence.reportAccepted ?? false, assertions: evidence.tests.length, failures: evidence.tests.filter(t => !t.passed).length, approvalDecisionSubmitted: evidence.approvalDecisionSubmitted, receipt: receiptPath }, null, 2));
