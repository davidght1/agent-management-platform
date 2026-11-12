import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

// Dedicated QA data only. The optional model must already be installed locally.
// Native sign-in, paid connections, model downloads and maintenance installs are not exercised.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = process.env.AMP_DESKTOP_CHAT_OUTPUT ? resolve(process.env.AMP_DESKTOP_CHAT_OUTPUT) : await mkdtemp(join(tmpdir(), 'agent-office-chat-'));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(output, 'profile-'));
const model = process.env.AMP_DESKTOP_TEST_MODEL ?? null;
const expectRace = process.argv.includes('--expect-race');
const failuresOnly = process.argv.includes('--failure-only');
const expectLoadingBug = process.argv.includes('--expect-loading-bug');
const evidence = { mode: failuresOnly ? 'controlled-send-failure-without-inference' : 'actual-local-chat-with-controlled-response-order', model, profile, nativeSignInTested: false, paidInferenceTested: false, assertions: [], errors: [] };
if (!model) {
  evidence.skipped = true;
  evidence.skipReason = 'Set AMP_DESKTOP_TEST_MODEL to an already installed local model to opt in to actual inference.';
  await writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
  console.info(`SKIP ${evidence.skipReason}\nChat QA evidence: ${join(output, 'evidence.json')}`);
  process.exit(0);
}
const check = (value, description) => { assert.ok(value, description); evidence.assertions.push(description); console.info(`PASS ${description}`); };
const delay = ms => new Promise(done => setTimeout(done, ms));
let application, page, releaseStale, releaseBlocked, failure;
async function drainChatRoutes() {
  releaseStale?.(); releaseBlocked?.();
  // Wait for every gated callback before disabling interception. Immediate
  // unroute can auto-handle a request while its callback still plans to continue.
  if (page && !page.isClosed()) await page.unrouteAll({ behavior: 'wait' });
}
try {
  application = await _electron.launch({
    executablePath: process.env.AMP_DESKTOP_TEST_EXECUTABLE ?? resolve(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron'),
    args: [...(process.platform === 'win32' ? ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion'] : []), ...(process.env.AMP_DESKTOP_TEST_SOFTWARE_GL === '1' || process.platform !== 'win32' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []), ...(process.env.AMP_DESKTOP_TEST_EXECUTABLE ? [] : [resolve(root, 'apps/desktop')])],
    env: { ...process.env, AMP_DESKTOP_DATA_DIR: profile }, timeout: 30_000,
  });
  page = await application.firstWindow({ timeout: 30_000 });
  await application.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window?.setSize(1280, 820); window?.show(); window?.focus(); window?.webContents.focus(); });
  await page.bringToFront();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  page.on('pageerror', error => evidence.errors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && (/\/api\/desktop\/(?:login|models\/pull|runtime\/install)/.test(path) || path === '/api/connections')) evidence.errors.push(`Unexpected connection/download action: ${path}`);
  });
  await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor({ timeout: 30_000 });
  async function api(path, method = 'GET', body) {
    const result = await page.evaluate(async ({ path, method, body }) => {
      const response = await fetch(path, { method, headers: { 'x-agent-office-qa-direct': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, data: await response.json() };
    }, { path, method, body });
    assert.ok(result.status >= 200 && result.status < 300, `${method} ${path}: ${JSON.stringify(result)}`);
    return result.data;
  }
  // Changes apply only to the newly generated QA profile.
  await api('/api/desktop/maintenance/settings', 'POST', { autoCheck: false, autoRuntimeUpdates: false, autoModelUpdates: false });
  const status = await api('/api/desktop/status');
  check(status.providers.find(provider => provider.provider === 'ollama')?.models.includes(model), 'The exact test model is discovered as installed local text completion');
  const connection = (await api('/api/desktop/connections', 'POST', { provider: 'ollama' })).connection;
  const project = (await api('/api/projects', 'POST', { name: 'Chat ordering QA', template: 'blank' })).project;
  const worker = (await api(`/api/projects/${project.id}/workers`, 'POST', { name: 'Chat Ordering Worker', role: 'Local QA', instructions: 'For this local chat test, answer in one short line with READY. Do not run tools or claim any external action.', connectionId: connection.id, runtime: 'ollama', model })).worker;
  const other = (await api('/api/projects', 'POST', { name: 'Chat isolation QA', template: 'blank' })).project;
  const otherWorker = (await api(`/api/projects/${other.id}/workers`, 'POST', { name: 'Other Office Worker', role: 'Local QA', connectionId: connection.id, runtime: 'ollama', model })).worker;
  async function checkFailedSendAfterTabSwitch() {
    if (await page.getByRole('button', { name: 'Close worker workspace', exact: true }).count()) await page.getByRole('button', { name: 'Close worker workspace', exact: true }).click();
    await page.evaluate(id => { location.hash = `/office/${id}/agents`; }, other.id);
    await page.locator('.agent-card').getByRole('button', { name: otherWorker.name, exact: true }).click();
    await page.getByRole('tab', { name: 'Chat', exact: true }).click();
    await page.getByRole('heading', { name: `Meet ${otherWorker.name}.`, exact: true }).waitFor();
    const path = `/api/projects/${other.id}/workers/${otherWorker.id}/messages`;
    let capture;
    const captured = new Promise(done => { capture = done; });
    const gate = new Promise(done => { releaseBlocked = done; });
    await page.route(`**${path}`, async route => {
      if (route.request().method() !== 'POST') { await route.continue(); return; }
      capture();
      await gate;
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Controlled QA send outage after changing tabs; no inference was started.' } }) });
    });
    const draft = 'QA_TAB_RETRY_DRAFT preserve me when the send fails';
    const composer = page.getByRole('textbox', { name: `Message ${otherWorker.name}`, exact: true });
    await composer.fill(draft);
    const response = page.waitForResponse(response => new URL(response.url()).pathname === path && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await captured;
    await page.getByRole('tab', { name: 'Overview', exact: true }).click();
    await page.getByRole('tab', { name: 'Chat', exact: true }).click();
    await page.locator('.chat-loading').waitFor();
    releaseBlocked();
    assert.equal((await response).status(), 503);
    await page.waitForFunction(name => !document.querySelector(`textarea[aria-label="Message ${name}"]`)?.disabled, otherWorker.name);
    if (expectLoadingBug) {
      await delay(6_000);
      check(await page.locator('.chat-loading').count() === 1, 'Baseline reproduction: changing tabs during a failed send leaves the chat loading forever, even after a later poll');
    } else {
      await page.locator('.chat-loading').waitFor({ state: 'hidden', timeout: 8_000 });
      await page.getByRole('heading', { name: `Meet ${otherWorker.name}.`, exact: true }).waitFor();
      check(true, 'Returning to Chat during a failed send exits loading and restores the existing conversation');
    }
    check(await composer.inputValue() === draft, 'Changing tabs during a failed send preserves the draft for retry');
    check((await api(path)).messages.length === 0, 'The controlled send failure starts no inference and records no fabricated reply');
    await page.screenshot({ path: join(output, expectLoadingBug ? 'baseline-chat-loading.png' : 'chat-loading-recovered.png'), animations: 'disabled' });
    await drainChatRoutes();
  }
  runChecks: {
  if (failuresOnly) {
    await checkFailedSendAfterTabSwitch();
    check(evidence.errors.length === 0, 'Failure-only UI regression has no renderer errors or provider actions');
    evidence.passed = true;
    break runChecks;
  }
  await page.evaluate(id => { location.hash = `/office/${id}/agents`; }, project.id);
  await page.locator('.agent-card').getByRole('button', { name: worker.name, exact: true }).click();
  await page.getByRole('tab', { name: 'Chat', exact: true }).click();
  await page.getByRole('heading', { name: `Meet ${worker.name}.`, exact: true }).waitFor();

  const messagesPath = `/api/projects/${project.id}/workers/${worker.id}/messages`;
  const staleGate = new Promise(done => { releaseStale = done; });
  const blockedGate = new Promise(done => { releaseBlocked = done; });
  let captured = false, blockPolls = false;
  let capturedBody;
  const capturedGate = new Promise(done => {
    page.route(`**${messagesPath}`, async route => {
      const request = route.request();
      if (request.method() !== 'GET' || request.headers()['x-agent-office-qa-direct']) { await route.continue(); return; }
      if (!captured) {
        captured = true;
        const response = await route.fetch();
        capturedBody = await response.json();
        done();
        await staleGate;
        await route.fulfill({ response, body: JSON.stringify(capturedBody) });
        return;
      }
      if (blockPolls) await blockedGate;
      await route.continue();
    });
  });
  await Promise.race([capturedGate, delay(15_000).then(() => { throw new Error('The real chat poll was not captured.'); })]);
  check(capturedBody.messages.length === 0, 'The delayed GET contains the real pre-send empty conversation');
  const prompt = `Reply READY in one short line. QA_CHAT_PROMPT_${Date.now()}`;
  const postResponse = page.waitForResponse(response => new URL(response.url()).pathname === messagesPath && response.request().method() === 'POST');
  await page.getByRole('textbox', { name: `Message ${worker.name}`, exact: true }).fill(prompt);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const sent = await postResponse;
  check(sent.ok(), 'The chat sends through the real UI and local Office API');
  const sendBody = await sent.json();
  await page.locator('.chat-message.message-user .message-content').filter({ hasText: prompt }).waitFor();
  const end = Date.now() + 180_000;
  let run;
  while (Date.now() < end) {
    run = (await api(`/api/projects/${project.id}/runs/${sendBody.run.id}`)).run;
    if (['completed', 'failed', 'cancelled'].includes(run.status)) break;
    await delay(500);
  }
  check(run?.status === 'completed' && run.runtime === 'ollama' && run.model === model && !!run.output.trim(), `A real ${model} response completes without a paid provider`);
  evidence.localRun = { id: run.id, provider: run.provider, runtime: run.runtime, model: run.model, status: run.status, output: run.output };
  console.info('LOCAL_INFERENCE_FINISHED');
  await page.locator('.chat-message.message-assistant .message-content').filter({ hasText: run.output }).waitFor({ timeout: 15_000 });
  blockPolls = true;
  releaseStale();
  await delay(500);
  const keptPrompt = await page.locator('.chat-message.message-user .message-content').filter({ hasText: prompt }).count();
  const keptReply = await page.locator('.chat-message.message-assistant .message-content').filter({ hasText: run.output }).count();
  evidence.delayedResponse = { promptRetained: keptPrompt === 1, replyRetained: keptReply === 1 };
  check(expectRace ? keptPrompt === 0 && keptReply === 0 : keptPrompt === 1 && keptReply === 1, expectRace ? 'Baseline reproduction: the old real GET removes both newer messages' : 'The old real GET cannot replace the newer prompt and actual model reply');
  await page.screenshot({ path: join(output, expectRace ? 'baseline-race.png' : 'chat-order-preserved.png'), animations: 'disabled' });
  releaseBlocked();
  await drainChatRoutes();
  await page.getByRole('button', { name: 'Close worker workspace', exact: true }).click();
  await page.evaluate(id => { location.hash = `/office/${id}/agents`; }, other.id);
  await page.locator('.agent-card').getByRole('button', { name: otherWorker.name, exact: true }).click();
  await page.getByRole('tab', { name: 'Chat', exact: true }).click();
  await page.getByRole('heading', { name: `Meet ${otherWorker.name}.`, exact: true }).waitFor();
  check(await page.locator('.chat-message').count() === 0 && !(await page.locator('.chat-history').innerText()).includes(prompt), 'Switching workers and offices does not display the first conversation');
  const otherMessagesPath = `/api/projects/${other.id}/workers/${otherWorker.id}/messages`;
  const failedRequests = [];
  await page.route(`**${otherMessagesPath}`, async route => {
    if (route.request().method() !== 'POST') { await route.continue(); return; }
    failedRequests.push(route.request().postDataJSON());
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Controlled QA connection failure; no inference was started.' } }) });
  });
  const recoveryDraft = 'QA_RECOVERY_DRAFT keep this message after a failed send';
  const composer = page.getByRole('textbox', { name: `Message ${otherWorker.name}`, exact: true });
  await composer.fill(recoveryDraft);
  for (let attempt = 0; attempt < 2; attempt++) {
    const failureResponse = page.waitForResponse(response => new URL(response.url()).pathname === otherMessagesPath && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    assert.equal((await failureResponse).status(), 503);
    await page.getByRole('button', { name: 'Send message', exact: true }).waitFor({ state: 'visible' });
    await page.waitForFunction(name => !document.querySelector(`textarea[aria-label="Message ${name}"]`)?.disabled, otherWorker.name);
    check(await composer.inputValue() === recoveryDraft, `Failed send ${attempt + 1} preserves the original draft`);
  }
  check(failedRequests.length === 2 && failedRequests[0].requestId === failedRequests[1].requestId && failedRequests.every(request => request.content === recoveryDraft), 'Retry keeps its original request identity and exact message without starting another inference');
  await drainChatRoutes();
  await checkFailedSendAfterTabSwitch();
  const persisted = await api(messagesPath);
  check(persisted.messages.some(message => message.content === prompt) && persisted.messages.some(message => message.content === run.output), 'Both messages remain persisted in their original worker and office');
  check(evidence.errors.length === 0, 'No renderer errors, native sign-in, paid API connection or model downloads occur');
  evidence.passed = true;
  }
} catch (error) {
  evidence.passed = false; evidence.failure = error.stack;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  failure = error;
} finally {
  try { await drainChatRoutes(); }
  catch (error) { evidence.passed = false; evidence.routeCleanupFailure = error.stack; failure ??= error; }
  try { await application?.close(); }
  catch (error) { evidence.passed = false; evidence.applicationCleanupFailure = error.stack; failure ??= error; }
  await writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
  console.info(`Chat QA evidence: ${join(output, 'evidence.json')}`);
}
if (failure) throw failure;
