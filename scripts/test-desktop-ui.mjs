import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { focusDesktopQaPreview } from './desktop-qa-focus.mjs';

// Dedicated local QA profile. Never opens or approves work in a user's workspace.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = process.env.AMP_DESKTOP_TEST_OUTPUT ? resolve(process.env.AMP_DESKTOP_TEST_OUTPUT) : await mkdtemp(join(tmpdir(), 'agent-office-gui-'));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(output, 'profile-'));
const evidence = { mode: 'local-desktop-qa', reducedMotionForQa: true, nativeProviderLoginTested: false, paidProviderInferenceTested: false, assertions: [], errors: [], screenshotWarnings: [], nativePreviewClicks: [], model: process.env.AMP_DESKTOP_TEST_MODEL ?? null, modelPullRequests: [], engineMutationRequests: [], agentModelPicker: { sourceGroups: [], localModelTested: false, subscriptionModelCatalogTested: false } };
let application, page;
const check = (condition, description) => { assert.ok(condition, description); evidence.assertions.push(description); console.info(`PASS ${description}`); };
// Observe actual trusted mouse delivery in the authored fixture. Never retry a
// mutation: a delivered event followed by a broken result remains a test failure.
async function clickAuthoredPreviewButton(resultId, buttonId) {
  const { frame } = await focusDesktopQaPreview(application, page, resultId, buttonId);
  await frame.evaluate(id => {
    window.__authoredQaClick = null;
    document.getElementById(id).addEventListener('click', event => {
      window.__authoredQaClick = { id, trusted: event.isTrusted };
    }, { once: true });
  }, buttonId);
  await frame.locator(`#${buttonId}`).click({ delay: 50 });
  const delivered = await frame.evaluate(() => window.__authoredQaClick);
  evidence.nativePreviewClicks.push(delivered ?? { id: buttonId, delivered: false });
  check(delivered?.id === buttonId && delivered.trusted === true, `Authored preview receives one trusted click on ${buttonId}`);
}
async function checkOfficeNavigation(projectId, manager, worker) {
  const title = 'NAVIGATION QA 061';
  await officeTab(projectId, 'meetings');
  await page.getByRole('button', { name: 'New meeting', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Meeting title', { exact: true }).fill(title);
  await dialog.getByLabel('Agenda', { exact: true }).fill('Check exact task navigation without asking a provider to prepare a brief.');
  await dialog.getByLabel('Desired outcome', { exact: true }).fill('The saved agenda opens its own task.');
  await dialog.getByRole('button', { name: 'Save agenda', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  const detail = await api(`/api/projects/${projectId}`);
  const task = detail.tasks.find(item => item.title === `Meeting: ${title}`);
  check(task?.workerId === manager.id && task.requiresApproval && task.status === 'queued' && detail.runs.length === 0, 'Saving a meeting agenda creates only its approval-required Manager preparation task, with no inference');
  await officeTab(projectId, 'tasks');
  await page.getByRole('combobox', { name: 'Filter tasks by worker', exact: true }).selectOption(worker.id);
  await officeTab(projectId, 'meetings');
  await page.locator('.meeting-row').filter({ has: page.getByRole('heading', { name: title, exact: true }) }).getByRole('button', { name: 'View task', exact: true }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Task title', { exact: true }).waitFor();
  check(await dialog.getByLabel('Task title', { exact: true }).inputValue() === task.title && await dialog.getByRole('combobox', { name: /^Assigned worker/ }).inputValue() === manager.id, 'Meeting View task opens its exact saved preparation task rather than a generic task board');
  check(await page.getByRole('combobox', { name: 'Filter tasks by worker', exact: true }).inputValue() === '', 'Exact task navigation clears an unrelated worker filter');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  const search = page.getByRole('textbox', { name: 'Search agents, tasks and pages', exact: true });
  await search.fill(title);
  await search.press('Enter');
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Task title', { exact: true }).waitFor();
  check(await dialog.getByLabel('Task title', { exact: true }).inputValue() === task.title && await search.inputValue() === '', 'Global search Enter opens the exact matching task and clears the search');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await search.fill('Reports');
  await search.press('Enter');
  await page.getByRole('heading', { name: 'Reports', exact: true }).waitFor();
  check((await page.url()).endsWith(`/office/${projectId}/reports`) && await search.inputValue() === '', 'Global search Enter opens a matching page when no organization, worker or task matches');
  check((await api(`/api/projects/${projectId}`)).runs.length === 0, 'Meeting and global-search navigation never start a provider run');
}
async function launch() {
  application = await _electron.launch({ executablePath: process.env.AMP_DESKTOP_TEST_EXECUTABLE ?? resolve(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron'), args: [...(process.platform === 'win32' ? ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion'] : []), ...(process.env.AMP_DESKTOP_TEST_SOFTWARE_GL === '1' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []), ...(process.env.AMP_DESKTOP_TEST_EXECUTABLE ? [] : [resolve(root, 'apps/desktop')])], env: { ...process.env, AMP_DESKTOP_DATA_DIR: profile }, timeout: 30000 });
  page = await application.firstWindow({ timeout: 30000 });
  await application.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window?.setSize(1280, 760); window?.show(); window?.focus(); });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  page.on('pageerror', error => evidence.errors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && /^\/api\/desktop\/models\/pull(?:-batch)?$/.test(path)) evidence.modelPullRequests.push({ path, body: request.postDataJSON() });
    if (request.method() === 'POST' && /^\/api\/desktop\/runtime\/(?:install|start|cancel)$/.test(path)) evidence.engineMutationRequests.push({ path });
  });
  page.on('console', message => { if (message.type() === 'error') console.info('RENDERER', message.text().slice(0,600)); });
  await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor({ timeout: 30000 });
}
async function api(path, method = 'GET', body) {
  const result = await page.evaluate(async ({ path, method, body }) => {
    const response = await fetch(path, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  }, { path, method, body });
  assert.ok(result.status >= 200 && result.status < 300, `${method} ${path}: ${JSON.stringify(result)}`);
  return result.data;
}
async function officeTab(id, tab) {
  await page.evaluate(({ id, tab }) => { location.hash = `/office/${id}${tab === 'office' ? '' : '/' + tab}`; }, { id, tab });
}
async function waitForRun(projectId, id) {
  const end = Date.now() + 180000;
  while (Date.now() < end) {
    const { run } = await api(`/api/projects/${projectId}/runs/${id}`);
    if (['completed', 'failed'].includes(run.status)) { assert.equal(run.status, 'completed', run.error ?? 'Native run failed'); return run; }
    await new Promise(done => setTimeout(done, 1000));
  }
  throw new Error('Local inference did not finish within three minutes.');
}
async function openAgentModelEditor(projectId, worker) {
  await officeTab(projectId, 'agents');
  await page.locator('.agent-card').filter({ has: page.getByRole('button', { name: worker.name, exact: true }) }).getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'AI model', exact: true }).click();
  return dialog;
}
async function checkAgentEditorGeometry(dialog, target, stage) {
  const scrollport = dialog.locator('.agent-editor-scroll');
  await scrollport.waitFor();
  const measure = () => dialog.evaluate(element => {
    const scroll = element.querySelector('.agent-editor-scroll');
    const form = element.querySelector('.agent-editor-form');
    const body = element.querySelector('.agent-editor-body');
    const backdrop = element.closest('.agent-editor-backdrop');
    const rect = node => { const box = node.getBoundingClientRect(); return { top: box.top, right: box.right, bottom: box.bottom, left: box.left, width: box.width, height: box.height }; };
    const outer = { windowX: window.scrollX, windowY: window.scrollY, dialog: element.scrollTop, form: form.scrollTop, body: body.scrollTop, backdrop: backdrop.scrollTop };
    const outerScrollers = [element, form, body, backdrop].filter(node => /^(auto|scroll)$/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 2).map(node => node.className);
    return { viewport: { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight }, dialog: rect(element), heading: rect(element.querySelector('.agent-editor-heading')), title: rect(element.querySelector('.agent-editor-heading h2')), tabs: rect(element.querySelector('.agent-editor-tabs')), footer: rect(element.querySelector('.agent-editor-footer')), scrollport: rect(scroll), scrollTop: scroll.scrollTop, scrollHeight: scroll.scrollHeight, clientHeight: scroll.clientHeight, scrollOverflow: getComputedStyle(scroll).overflowY, outer, outerScrollers };
  });
  const before = await measure();
  await scrollport.evaluate(async element => { element.scrollTop = element.scrollHeight; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
  const bottom = await measure();
  await target.scrollIntoViewIfNeeded();
  const after = await measure();
  const control = await target.evaluate(element => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return { top: box.top, right: box.right, bottom: box.bottom, left: box.left, width: box.width, height: box.height, receivesPointer: !!hit && (element === hit || element.contains(hit)) };
  });
  const inside = (inner, outer) => inner.width > 0 && inner.height > 0 && inner.top >= outer.top - 2 && inner.bottom <= outer.bottom + 2 && inner.left >= outer.left - 2 && inner.right <= outer.right + 2;
  check([after.heading, after.title, after.tabs, after.footer].every(box => inside(box, after.dialog) && inside(box, after.viewport)), `${stage}: Agent title, tabs and footer remain visible inside the dialog and window`);
  check(after.tabs.bottom <= after.scrollport.top + 2 && after.scrollport.bottom <= after.footer.top + 2, `${stage}: the scrolling form body stays between tabs and footer without overlapping either`);
  check(inside(control, after.scrollport) && control.bottom <= after.footer.top + 2 && control.receivesPointer, `${stage}: the visible model control receives pointer input and is not covered by the footer`);
  check([bottom, after].every(state => ['heading', 'tabs', 'footer'].every(key => Math.abs(state[key].top - before[key].top) <= 2 && Math.abs(state[key].bottom - before[key].bottom) <= 2)), `${stage}: scrolling to the form bottom and back to a model control does not move the dialog chrome`);
  check(['auto', 'scroll'].includes(after.scrollOverflow) && after.outerScrollers.length === 0 && [bottom, after].every(state => JSON.stringify(state.outer) === JSON.stringify(before.outer)), `${stage}: only the designated Agent form scrollport scrolls`);
  if (before.scrollHeight > before.clientHeight + 2) check(bottom.scrollTop > 0, `${stage}: overflowing Agent content can be reached through its own scrollport`);
  evidence.agentModelPicker.geometryChecks = [...(evidence.agentModelPicker.geometryChecks ?? []), { stage, dialog: after.dialog, heading: after.heading, title: after.title, tabs: after.tabs, footer: after.footer, scrollport: after.scrollport, target: control, outerScrollers: after.outerScrollers }];
}
async function checkAgentModelSources(projectId, worker) {
  const dialog = await openAgentModelEditor(projectId, worker);
  const sources = ['Subscription accounts', 'Free on this computer', 'API connections'];
  for (const source of sources) await dialog.getByText(source, { exact: true }).first().waitFor();
  check(true, 'The existing Agent editor distinguishes subscription accounts, free local models and separately billed API connections');
  const connections = (await api('/api/connections')).connections;
  const connectionSelect = dialog.getByRole('combobox', { name: /^Provider connection/ });
  const groups = await connectionSelect.locator('optgroup').evaluateAll(elements => elements.map(element => ({ label: element.label, connections: [...element.querySelectorAll('option')].map(option => option.value) })));
  const sourceFor = connection => connection.authMode === 'local' || connection.desktopProvider === 'ollama' || connection.provider === 'ollama' ? sources[1] : connection.authMode === 'subscription' || connection.desktopProvider ? sources[0] : sources[2];
  check(groups.every(group => sources.includes(group.label) && group.connections.length > 0), 'Provider choices use nonempty source groups instead of inventing unavailable connections');
  for (const connection of connections) {
    check(groups.some(group => group.label === sourceFor(connection) && group.connections.includes(connection.id)), `${connection.name} appears under its actual connection source`);
    if (connection.desktopProvider === 'claude-code') check(await connectionSelect.locator('option').filter({ hasText: connection.name }).isDisabled(), 'A legacy Claude subscription connection remains disabled without provider approval');
  }
  const selectableIds = await connectionSelect.locator('option').evaluateAll(options => options.map(option => option.value).filter(Boolean));
  check(JSON.stringify([...selectableIds].sort()) === JSON.stringify(connections.map(connection => connection.id).sort()), 'The Agent editor lists only actual saved provider connections');
  evidence.agentModelPicker.sourceGroups = sources;
  evidence.agentModelPicker.connectionGroups = groups;
  await checkAgentEditorGeometry(dialog, connectionSelect, 'Model connection sources');
  await dialog.screenshot({ path: join(output, 'agent-model-sources.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
}
async function checkInstalledAgentModel(projectId, worker, connection) {
  const dialog = await openAgentModelEditor(projectId, worker);
  const selected = { connectionId: worker.connectionId, runtime: worker.runtime, model: worker.model };
  const connectionSelect = dialog.getByRole('combobox', { name: /^Provider connection/ });
  const runtimeSelect = dialog.getByRole('combobox', { name: /^Runtime/ });
  const modelSelect = dialog.getByRole('listbox', { name: 'Available models for this agent', exact: true });
  const picker = dialog.locator('.agent-model-picker');
  const search = picker.getByRole('searchbox', { name: 'Search available models', exact: true });
  const refresh = picker.getByRole('button', { name: 'Refresh available models', exact: true });
  const availability = picker.getByRole('status', { name: 'Model availability', exact: true });
  const modelChoices = await modelSelect.locator('option').evaluateAll(options => options.map(option => option.value).filter(Boolean));
  check(JSON.stringify([...modelChoices].sort()) === JSON.stringify([...connection.models].sort()), 'The Agent picker exposes every model in the actual installed local chat inventory');
  check(await connectionSelect.inputValue() === selected.connectionId && await runtimeSelect.inputValue() === selected.runtime && await modelSelect.inputValue() === selected.model, 'Reopening the existing Agent preserves its saved connection, runtime and exact model');
  await search.fill(selected.model);
  const query = selected.model.toLowerCase();
  const matches = connection.models.filter(model => {
    const descriptor = connection.modelDescriptors?.find(candidate => candidate.id === model);
    return [model, descriptor?.displayName ?? '', descriptor?.description ?? ''].join(' ').toLowerCase().includes(query);
  });
  await page.waitForFunction(models => {
    const options = [...document.querySelectorAll('.agent-model-picker select[aria-label="Available models for this agent"] option')].map(option => option.value).filter(Boolean);
    return options.length === models.length && options.every(model => models.includes(model));
  }, matches, { timeout: 5000 });
  check(matches.includes(selected.model), 'Searching the Agent picker filters actual model IDs and descriptors and finds the exact installed model tag');
  const absentQuery = 'agent-office-qa-no-such-model';
  await search.fill(absentQuery);
  await page.waitForFunction(model => [...document.querySelectorAll('.agent-model-picker select[aria-label="Available models for this agent"] option')].every(option => !option.value || option.value === model), selected.model, { timeout: 5000 });
  check(await modelSelect.locator('option').evaluateAll((options, query) => options.every(option => !option.value.toLowerCase().includes(query)), absentQuery), 'A missing Agent model search hides unrelated choices and never invents an unavailable model');
  await search.fill('');
  check(await modelSelect.inputValue() === selected.model, 'Clearing the model search preserves the Agent model selection');
  const downloadsBefore = (await api('/api/desktop/status')).downloads;
  const refreshStartedAt = Date.now();
  const refreshedResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/desktop/models/refresh' && response.request().method() === 'POST', { timeout: 60000 });
  const connectionsResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/connections' && response.request().method() === 'GET', { timeout: 60000 });
  await refresh.click();
  const [refreshed, reloaded] = await Promise.all([refreshedResponse, connectionsResponse]);
  check(refreshed.ok() && reloaded.ok(), 'Refreshing model availability performs the explicit native inventory refresh and reloads the saved connections');
  const [refreshPayload, connectionPayload] = await Promise.all([refreshed.json(), reloaded.json()]);
  const reports = [refreshPayload, connectionPayload].flatMap(payload => payload.connections ?? []).filter(candidate => candidate.id === selected.connectionId);
  const freshReports = reports.filter(report => report.modelCatalog?.status === 'fresh' && Number.isFinite(Date.parse(report.modelCatalog.checkedAt)));
  check(freshReports.length > 0, 'A fresh local-model state includes a timestamp reported by actual runtime discovery');
  const reportedTimes = [...new Set(freshReports.map(report => report.modelCatalog.checkedAt))];
  await page.waitForFunction(timestamps => {
    const displayed = document.querySelector('.agent-model-picker [role="status"][aria-label="Model availability"] time')?.getAttribute('datetime');
    return timestamps.includes(displayed);
  }, reportedTimes, { timeout: 15000 });
  await refresh.waitFor({ state: 'visible' });
  const displayedCheckedAt = await availability.locator('time').getAttribute('datetime');
  check(reportedTimes.includes(displayedCheckedAt) && Date.parse(displayedCheckedAt) >= refreshStartedAt - 5000 && Date.parse(displayedCheckedAt) <= Date.now() + 5000, 'The Agent picker freshness time matches a real refresh response rather than the UI clock');
  check(await connectionSelect.inputValue() === selected.connectionId && await runtimeSelect.inputValue() === selected.runtime && await modelSelect.inputValue() === selected.model, 'Refreshing model availability does not automatically replace the saved Agent model');
  const persisted = (await api(`/api/projects/${projectId}`)).workers.find(candidate => candidate.id === worker.id);
  check(persisted.connectionId === selected.connectionId && persisted.runtime === selected.runtime && persisted.model === selected.model, 'Model discovery does not rewrite the persisted Agent assignment');
  const after = await api('/api/desktop/status');
  check(evidence.modelPullRequests.length === 0 && JSON.stringify(after.downloads) === JSON.stringify(downloadsBefore), 'Agent model search and refresh never download model weights');
  evidence.agentModelPicker = { ...evidence.agentModelPicker, localModelTested: true, modelCount: connection.models.length, savedSelection: selected, refreshedAt: displayedCheckedAt, freshnessSource: 'actual-native-inventory-response' };
  await picker.scrollIntoViewIfNeeded();
  await checkAgentEditorGeometry(dialog, refresh, 'Model picker refresh');
  await page.screenshot({ path: join(output, 'agent-model-picker-top.png'), animations: 'disabled' });
  await checkAgentEditorGeometry(dialog, modelSelect, 'Installed model selection');
  await page.screenshot({ path: join(output, 'agent-model-picker.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
}
async function checkLocalMaintenance() {
  const panel = page.getByRole('region', { name: 'Local engine and update maintenance', exact: true });
  await panel.getByRole('heading', { name: 'Local engine & updates', exact: true }).waitFor();
  if (await panel.getByRole('button', { name: 'Show local engine updates', exact: true }).count()) await panel.getByRole('button', { name: 'Show local engine updates', exact: true }).click();
  const enginePanel = panel.getByRole('region', { name: 'Local Ollama engine status', exact: true });
  await enginePanel.waitFor();
  let initial = await api('/api/desktop/maintenance');
  const settleBy = Date.now() + 20000;
  while (initial.checking && Date.now() < settleBy) { await new Promise(done => setTimeout(done, 250)); initial = await api('/api/desktop/maintenance'); }
  check(initial.settings.trackedModels.length === 0 && initial.engine.mode === 'external', 'A fresh office does not claim an app-managed engine or silently adopt existing model weights');
  check(!['downloading', 'verifying', 'installing', 'starting', 'waiting-idle'].includes(initial.engine.status), 'Opening local engine maintenance never begins a runtime download or activation');
  const installedField = enginePanel.locator('.desktop-engine-versions > div').filter({ has: page.getByText('Installed version', { exact: true }) }).locator('dd');
  await installedField.waitFor();
  check((await installedField.innerText()).trim() === (initial.engine.installedVersion ?? 'Not reported'), 'The maintenance panel reports the actual external version when known and keeps an unreported installation unknown');
  const latestField = enginePanel.locator('.desktop-engine-versions > div').filter({ has: page.getByText('Latest checked stable', { exact: true }) }).locator('dd');
  await latestField.getByText(initial.engine.latestVersion ?? 'Not yet checked', { exact: true }).waitFor({ timeout: 15000 });
  check((await latestField.innerText()).trim() === (initial.engine.latestVersion ?? 'Not yet checked'), 'Engine version fields use recorded metadata and keep an unreported installation unknown');
  check(await panel.getByText(/Automatic engine or tracked-model maintenance does not update the app or its bundled catalog/).count() === 1, 'Maintenance distinguishes engine and model updates from the private application updater');
  const policies = [
    ['autoCheck', 'Check for updates automatically'],
    ['autoRuntimeUpdates', 'Update app-managed Ollama when idle'],
    ['autoModelUpdates', 'Update tracked model weights automatically'],
  ];
  for (const [key, label] of policies) {
    const checkbox = panel.getByRole('checkbox', { name: label, exact: false });
    check(await checkbox.isChecked() === initial.settings[key], `${label} reflects its stored initial preference`);
    // Preferences belong to this new QA profile, never to a user's workspace.
    if (await checkbox.isChecked()) await checkbox.click();
    await page.waitForFunction(async key => {
      const response = await fetch('/api/desktop/maintenance');
      return response.ok && (await response.json()).settings[key] === false;
    }, key, { timeout: 15000 });
    await checkbox.waitFor({ state: 'visible' });
    await page.waitForFunction(label => [...document.querySelectorAll('.desktop-update-policies label')].some(element => element.textContent.includes(label) && !element.querySelector('input').disabled && !element.querySelector('input').checked), label, { timeout: 15000 });
  }
  const changed = await api('/api/desktop/maintenance');
  check(policies.every(([key]) => changed.settings[key] === false), 'Automatic maintenance preferences can be changed through the UI and are persisted');
  await panel.getByRole('button', { name: 'Hide local engine updates', exact: true }).click();
  check(await panel.getByRole('region', { name: 'Local Ollama engine status', exact: true }).count() === 0, 'Local maintenance can be collapsed without starting setup');
  await panel.getByRole('button', { name: 'Show local engine updates', exact: true }).click();
  await enginePanel.waitFor();
  await panel.locator('.desktop-maintenance-header, header').first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, 'local-model-maintenance.png'), animations: 'disabled' });
  check(evidence.engineMutationRequests.length === 0 && evidence.modelPullRequests.length === 0, 'Inspecting maintenance and changing preferences never installs an engine or downloads model weights');
  evidence.maintenance = { initialEngine: initial.engine, initialSettings: initial.settings, savedSettings: changed.settings };
}
async function checkLocalCatalog(initialStatus) {
  const catalog = await api('/api/desktop/models/catalog');
  const ollama = initialStatus.providers.find(provider => provider.provider === 'ollama');
  const installed = ollama?.installedModels ?? ollama?.models ?? [];
  const chatAvailable = ollama?.models ?? [];
  const isInstalled = model => installed.includes(model.tag) || !model.tag.includes(':') && installed.includes(`${model.tag}:latest`);
  const library = page.locator('.local-model-catalog');
  await library.locator('.local-model-grid').waitFor({ timeout: 15000 });
  const byTag = new Map(catalog.models.map(model => [model.tag, model]));
  const search = library.getByRole('searchbox', { name: 'Search local models', exact: true });
  async function expectModels(expected, description) {
    await page.waitForFunction(({ count, tags }) => {
      const rendered = [...document.querySelectorAll('.local-model-card .local-model-tag')].map(element => element.textContent);
      return document.querySelector('.local-model-results-heading > span')?.textContent?.startsWith(`${count} model`) && rendered.length === Math.min(count, 12) && rendered.every(tag => tags.includes(tag));
    }, { count: expected.length, tags: expected.map(model => model.tag) }, { timeout: 5000 });
    const tags = await library.locator('.local-model-card .local-model-tag').allTextContents();
    check(tags.length === Math.min(expected.length, 12) && tags.every(tag => expected.some(model => model.tag === tag)), description);
    return tags;
  }
  check(catalog.models.length >= 12 && catalog.packs.length === 3, 'The bundled local library offers a substantial catalog and three explicit starter packs');
  check(catalog.models.every(model => model.textOnly === true && model.downloadBytes > 0 && !/(?:^|[-:])cloud(?:$|[-:])/i.test(model.tag)), 'Catalog entries have real weight sizes and local text-only tags rather than cloud routes');
  const actualTags = await expectModels(catalog.models, 'Catalog initially shows models without starting a download');
  check(actualTags.every(tag => byTag.has(tag)), 'Every rendered model card corresponds to a catalog model tag');
  check(await library.getByText(`${installed.length} installed · ${chatAvailable.length} chat-ready`, { exact: true }).count() === 1, 'Library distinguishes physically installed weights from verified Office chat models');
  check(await library.getByText('No account, API key or paid plan required.', { exact: false }).count() > 0 && await library.getByText(/Image input, embeddings and local tool execution are not provided/).count() === 1, 'Library explains no account requirement and the actual text-only adapter capability');
  check(await library.getByText('Choose new models · tracked tags can update automatically', { exact: true }).count() === 1, 'The library distinguishes selected new downloads from automatic updates to tracked installed tags');
  const hardware = initialStatus.hardware;
  if (hardware?.totalMemoryBytes) {
    await library.getByText(`${Math.round(hardware.totalMemoryBytes / 1024 ** 3)} GB system RAM`, { exact: true }).waitFor();
    await library.getByText(`${hardware.cpuCount} CPU threads`, { exact: true }).waitFor();
    check(await library.getByText(/GPU capacity is not detected here/).count() === 1 && await library.getByText(/Ollama may store its models on a different volume/).count() === 1, 'Hardware guidance shows actual RAM and CPU without inventing GPU capacity or the Ollama disk volume');
  } else check(await library.getByText('Hardware information unavailable', { exact: true }).count() === 1, 'Missing hardware remains explicitly unknown');
  evidence.localCatalog = { reviewedAt: catalog.updatedAt, modelCount: catalog.models.length, hardware: hardware ?? null, installedTags: installed, chatAvailableTags: chatAvailable, packs: [] };
  for (const pack of catalog.packs) {
    const members = pack.modelIds.map(id => catalog.models.find(model => model.id === id));
    check(members.length > 0 && members.length <= 8 && members.every(Boolean), `${pack.name} pack resolves to at most eight concrete models`);
    const card = library.locator('.local-model-pack').filter({ has: page.getByRole('heading', { name: pack.name, exact: true }) });
    await card.waitFor();
    for (const model of members) await card.locator('li').getByText(model.name, { exact: true }).waitFor();
    const missing = members.filter(model => !isInstalled(model));
    const bytes = missing.reduce((sum, model) => sum + model.downloadBytes, 0);
    const formattedBytes = bytes < 1_000_000_000 ? `${Math.round(bytes / 1_000_000)} MB` : `${(bytes / 1_000_000_000).toFixed(bytes < 10_000_000_000 ? 1 : 0)} GB`;
    const text = await card.innerText();
    check(missing.length ? text.includes(`≈ ${formattedBytes} download`) : text.includes('Models installed'), `${pack.name} pack displays only its missing download weights before any action`);
    const button = card.getByRole('button');
    check(await button.count() === 1 && (missing.length && ollama?.status === 'ready' ? await button.isEnabled() : await button.isDisabled()), `${pack.name} pack requires a new installation choice and keeps an installed pack button disabled`);
    evidence.localCatalog.packs.push({ id: pack.id, name: pack.name, tags: members.map(model => model.tag), missingTags: missing.map(model => model.tag), estimatedMissingDownloadBytes: bytes });
  }
  await page.locator('.toast').waitFor({ state: 'hidden', timeout: 15000 });
  await library.locator('.local-model-packs').evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await page.screenshot({ path: join(output, 'local-model-packs.png'), animations: 'disabled' });
  const searchTarget = catalog.models.find(model => model.categories.includes('coding')) ?? catalog.models[0];
  await search.fill(searchTarget.tag);
  await expectModels(catalog.models.filter(model => [model.name, model.family, model.tag, model.description, model.license, ...model.categories].join(' ').toLowerCase().includes(searchTarget.tag.toLowerCase())), 'Model search filters by the exact local model tag');
  await library.locator('.local-model-browser-heading').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, 'local-model-search.png'), animations: 'disabled' });
  await search.fill('');
  const uses = library.getByRole('group', { name: 'Model uses', exact: true });
  const coding = catalog.models.filter(model => model.categories.includes('coding'));
  await uses.getByRole('button', { name: /^Coding\s*\d+$/ }).click();
  await expectModels(coding, 'Coding category shows only the actual catalog coding entries');
  await uses.getByRole('button', { name: /^All uses\s*\d+$/ }).click();
  await library.getByRole('combobox', { name: 'Filter models by download size', exact: true }).selectOption('medium');
  await expectModels(catalog.models.filter(model => model.downloadBytes > 2_000_000_000 && model.downloadBytes <= 6_000_000_000), 'Download-size filter selects 2–6 GB model weights');
  await library.getByRole('combobox', { name: 'Filter models by download size', exact: true }).selectOption('all');
  const installedOnly = library.getByRole('checkbox', { name: 'Installed only', exact: true });
  await installedOnly.check();
  await expectModels(catalog.models.filter(isInstalled), 'Installed-only filter uses actual Ollama discovery rather than catalog membership');
  for (const card of await library.locator('.local-model-card').all()) {
    const tag = await card.locator('.local-model-tag').innerText();
    const verifiedChat = chatAvailable.includes(tag) || !tag.includes(':') && chatAvailable.includes(`${tag}:latest`);
    check(await card.getByText('Chat compatibility unverified or unsupported', { exact: true }).count() === Number(!verifiedChat), `${tag} displays its actual Office chat compatibility separately from installation`);
  }
  await installedOnly.uncheck();
  const fitsRam = library.getByRole('checkbox', { name: 'Fits my RAM estimate', exact: true });
  if (hardware?.totalMemoryBytes) {
    await fitsRam.check();
    const fits = catalog.models.filter(model => model.recommendedRamGb > 0 && model.recommendedRamGb <= hardware.totalMemoryBytes / 1024 ** 3);
    await expectModels(fits, 'RAM filter compares advisory model requirements with reported system memory');
    check(await fitsRam.isChecked(), 'RAM guidance remains a user-selected filter');
    await fitsRam.uncheck();
  } else check(await fitsRam.isDisabled(), 'Unknown RAM cannot be presented as a model fit');
  await library.getByRole('combobox', { name: 'Sort local models', exact: true }).selectOption('size');
  await expectModels(catalog.models, 'Clearing filters restores the full model library');
  const sizeTags = await library.locator('.local-model-card .local-model-tag').allTextContents();
  check(sizeTags.every((tag, index) => index === 0 || byTag.get(sizeTags[index - 1]).downloadBytes <= byTag.get(tag).downloadBytes), 'Smallest-download sorting follows the catalog weight sizes');
  if (catalog.models.length > 12) {
    await library.getByRole('button', { name: /^Show more models/ }).click();
    await page.waitForFunction(count => document.querySelectorAll('.local-model-card').length === count, Math.min(24, catalog.models.length));
    check(await library.locator('.local-model-card').count() === Math.min(24, catalog.models.length), 'More models can be explored without installing their weights');
  }
  const firstCard = library.locator('.local-model-card').first();
  const firstModel = byTag.get(await firstCard.locator('.local-model-tag').innerText());
  await firstCard.locator('summary').click();
  await firstCard.getByRole('link', { name: 'Model source', exact: true }).waitFor();
  check(await firstCard.getByRole('link', { name: 'Model source', exact: true }).getAttribute('href') === new URL(firstModel.sourceUrl).href && await firstCard.getByRole('link', { name: 'Licence details', exact: true }).getAttribute('href') === new URL(firstModel.licenseUrl).href, 'Model details expose the recorded official source and licence links');
  if (firstModel.minimumOllamaVersion) check(await firstCard.getByText(`Requires Ollama ${firstModel.minimumOllamaVersion} or later.`, { exact: true }).count() === 1, 'Models disclose their minimum Ollama version');
  await library.locator('.local-model-browser-heading').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, 'local-model-filters-and-details.png'), animations: 'disabled' });
  const after = await api('/api/desktop/status');
  check(evidence.modelPullRequests.length === 0 && JSON.stringify(after.downloads) === JSON.stringify(initialStatus.downloads), 'Browsing, filtering and inspecting packs never starts an automatic model pull');
  check(JSON.stringify([...(after.providers.find(provider => provider.provider === 'ollama')?.installedModels ?? after.providers.find(provider => provider.provider === 'ollama')?.models ?? [])].sort()) === JSON.stringify([...installed].sort()), 'Catalog acceptance testing leaves the installed Ollama weights unchanged');
  await library.getByRole('combobox', { name: 'Sort local models', exact: true }).selectOption('recommended');
}
const html = '<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><title>QA task board</title><style>body{font:18px system-ui;background:#f7f5ff;padding:24px;color:#222}button,input{font:inherit;padding:10px}li{padding:12px}.done{text-decoration:line-through}</style><h1>לוח בדיקה מקומי</h1><form id="task-form"><input id="task-input" aria-label="משימה חדשה" required><button id="task-add">הוספה</button></form><p id="count">0</p><ul id="tasks"></ul><script>const form=document.querySelector("form"),input=document.querySelector("input"),list=document.querySelector("ul");form.onsubmit=e=>{e.preventDefault();let row=document.createElement("li"),button=document.createElement("button");button.id="task-toggle";button.textContent=input.value;button.onclick=()=>row.classList.toggle("done");row.append(button);list.append(row);input.value="";document.querySelector("#count").textContent=list.children.length}</script></html>';
try {
  await launch();
  check((await api('/api/session')).desktop === true, 'Native local session opens without a hosted login');
  check((await page.evaluate(() => typeof window.require)) === 'undefined', 'Renderer has no Node require');
  const unauthorized = await fetch(new URL('/api/projects', page.url()));
  check(unauthorized.status === 401, 'Loopback API rejects an anonymous HTTP client');
  await page.getByRole('button', { name: 'Create New Organization', exact: true }).click();
  await page.getByLabel('Organization name', { exact: true }).fill('DESKTOP QA OFFICE');
  await page.getByRole('dialog').getByRole('button', { name: 'Create organization', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  const project = (await api('/api/projects')).projects.find(project => project.name === 'DESKTOP QA OFFICE');
  check(!!project, 'Creates an office through the desktop UI');
  let detail = await api(`/api/projects/${project.id}`);
  const manager = detail.workers.find(worker => worker.isManager);
  check(detail.workers.length === 1 && !!manager, 'Every empty office automatically receives its own Manager');
  await officeTab(project.id, 'agents');
  await page.getByRole('button', { name: 'Add agent', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Local QA Worker');
  await page.getByRole('tab', { name: 'Instructions', exact: true }).click();
  await page.getByRole('textbox', { name: /^Instructions/ }).fill('You are a local QA worker. For this test only, reply READY in one short sentence. Do not claim any scripts were executed.');
  await page.getByRole('button', { name: 'Add agent', exact: true }).last().click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  detail = await api(`/api/projects/${project.id}`);
  let worker = detail.workers.find(worker => worker.name === 'Local QA Worker');
  check(worker?.reportingManagerId === manager.id, 'UI-created worker reports to the office Manager');
  await checkOfficeNavigation(project.id, manager, worker);
  await checkAgentModelSources(project.id, worker);
  const other = (await api('/api/projects', 'POST', { name: 'ISOLATED QA OFFICE', template: 'blank' })).project;
  const wrong = await page.evaluate(async ({ projectId, workerId }) => (await fetch(`/api/projects/${projectId}/workers/${workerId}/messages`)).status, { projectId: other.id, workerId: worker.id });
  check(wrong === 404, 'A worker conversation cannot be read through another office');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'AI Integration', exact: true }).click();
  const desktopStatus = await api('/api/desktop/status');
  const claudeStatus = desktopStatus.providers.find(provider => provider.provider === 'claude-code');
  check(claudeStatus?.requiresProviderApproval === true && !claudeStatus.authenticated && claudeStatus.models.length === 0, 'Claude Office subscription stays blocked without Anthropic product approval');
  const claudeCard = page.locator('.desktop-provider-claude-code');
  await claudeCard.getByText('Requires Anthropic approval', { exact: true }).waitFor();
  check(await claudeCard.getByRole('button', { name: /Sign in to|Use in my offices/ }).count() === 0 && await claudeCard.getByRole('button', { name: 'Open official Claude Code', exact: true }).count() === 1, 'Claude UI offers the standalone official tool without an Office subscription login');
  await checkLocalMaintenance();
  await checkLocalCatalog(desktopStatus);
  if (evidence.model) {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'AI Integration', exact: true }).click();
    const card = page.locator('.desktop-provider-ollama');
    await card.getByRole('button', { name: 'Use in my offices', exact: true }).click();
    await card.getByText('Added to your connections', { exact: true }).waitFor();
    const connection = (await api('/api/connections')).connections.find(connection => connection.desktopProvider === 'ollama');
    check(connection?.models.includes(evidence.model), 'Ollama connection discovers the actual installed model');
    await checkAgentModelSources(project.id, worker);
    const modelDialog = await openAgentModelEditor(project.id, worker);
    await modelDialog.getByRole('combobox', { name: /^Provider connection/ }).selectOption(connection.id);
    await modelDialog.getByRole('listbox', { name: 'Available models for this agent', exact: true }).selectOption(evidence.model);
    check(await modelDialog.getByRole('combobox', { name: /^Runtime/ }).inputValue() === 'ollama', 'Native connection selects its matching local runtime');
    await modelDialog.getByRole('button', { name: 'Save changes', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    worker = (await api(`/api/projects/${project.id}`)).workers.find(candidate => candidate.id === worker.id);
    check(worker.connectionId === connection.id && worker.model === evidence.model && worker.runtime === 'ollama', 'The chosen actual local model is persisted on the existing Agent');
    await checkInstalledAgentModel(project.id, worker, connection);
    await officeTab(project.id, 'tasks');
    await page.getByRole('button', { name: 'New task', exact: true }).last().click();
    await page.getByLabel('Task title', { exact: true }).fill('LOCAL QA: reply READY');
    await page.getByRole('textbox', { name: /^Instructions/ }).fill('Return READY in one short sentence. This is local software QA. No external actions.');
    await page.getByRole('combobox', { name: /^Assigned worker/ }).selectOption(worker.id);
    await page.getByRole('button', { name: 'Create task', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    const task = (await api(`/api/projects/${project.id}`)).tasks.find(task => task.title === 'LOCAL QA: reply READY');
    await page.getByText(task.title, { exact: true }).first().click();
    await page.getByRole('button', { name: 'Run task', exact: true }).click();
    await page.getByRole('button', { name: 'Approve task', exact: true }).waitFor();
    detail = await api(`/api/projects/${project.id}`);
    check(detail.tasks.find(item => item.id === task.id).status === 'needs_approval' && detail.runs.length === 0, 'Approval request shows its worker and blocks inference before a decision');
    await page.screenshot({ path: join(output, 'task-approval.png') });
    // This is the fresh, isolated QA profile's test owner, never the user's workspace.
    await page.getByRole('button', { name: 'Approve task', exact: true }).click();
    await page.getByRole('button', { name: 'Open task to run', exact: true }).click();
    await page.getByRole('button', { name: 'Run task', exact: true }).click();
    detail = await api(`/api/projects/${project.id}`);
    const started = detail.runs.find(run => run.taskId === task.id);
    assert.ok(started, 'Approved local task started');
    const run = await waitForRun(project.id, started.id);
    evidence.localInference = { provider: run.provider, model: run.model, runtime: run.runtime, status: run.status, output: run.output };
    check(run.runtime === 'ollama' && run.output.toUpperCase().includes('READY'), 'A real free local model completes the approved UI task');
    detail = await api(`/api/projects/${project.id}`);
    check(detail.tasks.find(item => item.id === task.id).status === 'done' && detail.workers.find(item => item.id === worker.id).status === 'idle', 'Actual completion updates the task and returns the worker to idle');
  }
  const saved = (await api(`/api/projects/${project.id}/results`, 'POST', { title: 'Visual QA task board', kind: 'code', status: 'ready_for_review', summary: 'Explicit software-test HTML fixture, not a newly generated provider artifact.', content: html, workerId: worker.id })).result;
  await officeTab(project.id, 'results');
  const iframe = page.frameLocator('iframe[title="Visual QA task board interactive preview"]');
  await iframe.getByRole('heading', { name: 'לוח בדיקה מקומי' }).waitFor();
  evidence.previewFocus = (await focusDesktopQaPreview(application, page, saved.id)).focus;
  await iframe.getByLabel('משימה חדשה').fill('בדיקה עובדת');
  await clickAuthoredPreviewButton(saved.id, 'task-add');
  await iframe.locator('li').waitFor({ timeout: 5000 });
  check(await iframe.locator('#count').innerText() === '1', 'Saved HTML opens automatically and its JavaScript adds a task');
  await clickAuthoredPreviewButton(saved.id, 'task-toggle');
  check(await iframe.locator('li.done').count() === 1, 'The embedded product is functional, including task completion');
  const frame = page.frames().find(frame => frame.url().includes(`/results/${saved.id}/preview`));
  check(await frame.evaluate(() => { try { return parent.document.body.innerHTML.length === 0; } catch { return true; } }), 'Result frame cannot read the office DOM');
  check(await frame.evaluate(() => typeof window.require) === 'undefined', 'Result frame has no Node access');
  await page.getByLabel('Feedback on Visual QA task board').fill('הוספה וסימון עובדים בתוך התצוגה. בדיקת UI מקומית.');
  await page.getByLabel('Feedback decision', { exact: true }).selectOption('accepted');
  await page.getByRole('button', { name: 'Save & accept', exact: true }).click();
  await page.locator('.result-feedback-list').getByText('הוספה וסימון עובדים בתוך התצוגה. בדיקת UI מקומית.', { exact: true }).waitFor();
  const results = await api(`/api/projects/${project.id}/results`);
  check(results.results.find(item => item.id === saved.id).status === 'accepted' && results.feedback.length === 1, 'Visual feedback and acceptance are persisted with the result');
  await page.screenshot({ path: join(output, 'interactive-result.png') });
  await officeTab(project.id, 'office');
  await page.locator('canvas, .office-scene-fallback').first().waitFor();
  evidence.officeVisualization = await page.locator('canvas').count() ? '3d' : 'accessible-fallback';
  check(evidence.officeVisualization === '3d' || process.env.AMP_DESKTOP_TEST_SOFTWARE_GL !== '1', 'Office opens with 3D or the explicit accessible fallback when WebGL is unavailable');
  await page.bringToFront();
  try {
    await page.screenshot({ path: join(output, 'office.png'), timeout: 10000, animations: 'disabled' });
    evidence.officeScreenshotCaptured = true;
  } catch {
    evidence.officeScreenshotCaptured = false;
    evidence.screenshotWarnings.push('Office screenshot was unavailable on this runner; visual 3D rendering was not established by the Windows screenshot.');
  }
  await application.close(); application = undefined;
  await launch();
  const restored = await api(`/api/projects/${project.id}`);
  const restoredResults = await api(`/api/projects/${project.id}/results`);
  check(restored.workers.length === 2 && restoredResults.results.some(item => item.id === saved.id && item.status === 'accepted') && restoredResults.feedback.length === 1, 'Office, workers, deliverable and feedback survive a full native app restart');
  if (evidence.agentModelPicker.localModelTested) {
    const restoredWorker = restored.workers.find(candidate => candidate.id === worker.id);
    const selected = evidence.agentModelPicker.savedSelection;
    check(restoredWorker.connectionId === selected.connectionId && restoredWorker.runtime === selected.runtime && restoredWorker.model === selected.model, 'The saved local Agent model assignment survives a full native application restart');
  }
  const restoredMaintenance = await api('/api/desktop/maintenance');
  check(JSON.stringify(restoredMaintenance.settings) === JSON.stringify(evidence.maintenance.savedSettings), 'User-selected maintenance preferences survive a full native application restart');
  check(restoredMaintenance.engine.mode === 'external' && evidence.engineMutationRequests.length === 0, 'Restarting a fresh QA office does not silently install an app-managed runtime');
  check(evidence.modelPullRequests.length === 0, 'The full GUI suite never downloads additional model weights');
  check(evidence.errors.length === 0, `No uncaught renderer errors (${evidence.errors.length})`);
  evidence.passed = true;
} catch (error) {
  evidence.passed = false; evidence.failure = error.stack;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await application?.close();
  await writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
  console.info(`Desktop GUI evidence: ${join(output, 'evidence.json')}`);
}
