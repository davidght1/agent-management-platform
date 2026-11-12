import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { focusDesktopQaWindow } from './desktop-qa-focus.mjs';

// Fresh local QA owner only. Real concurrent API writes; only the older GET
// view is deliberately delayed. No inference, native sign-in or model downloads.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = process.env.AMP_DESKTOP_TEST_OUTPUT ? resolve(process.env.AMP_DESKTOP_TEST_OUTPUT) : await mkdtemp(join(tmpdir(), 'agent-office-edit-conflicts-'));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(output, 'profile-'));
const evidence = { mode: 'actual-desktop-editor-conflicts-with-controlled-old-view', assertions: [], errors: [], nativeSignInTested: false, providerInferenceTested: false, controlledDelayedView: true, reducedMotionForQa: true };
let application, page;
const check = (value, description) => { assert.ok(value, description); evidence.assertions.push(description); console.info(`PASS ${description}`); };
async function waitInputValue(locator, expected) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (await locator.inputValue() === expected) return;
    await new Promise(done => setTimeout(done, 50));
  }
  assert.equal(await locator.inputValue(), expected, 'The explicit reload must finish before editing its current version.');
}
async function api(path, method = 'GET', body) {
  const result = await page.evaluate(async ({ path, method, body }) => {
    const response = await fetch(path, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  }, { path, method, body });
  assert.ok(result.status >= 200 && result.status < 300, `${method} ${path}: ${JSON.stringify(result.data)}`);
  return result.data;
}
async function freezeOffice(projectId) {
  const path = `/api/projects/${projectId}`;
  const before = await api(path);
  const matcher = url => url.pathname === path;
  const handler = route => route.request().method() === 'GET' ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(before) }) : route.continue();
  await page.route(matcher, handler);
  return { before, release: () => page.unroute(matcher, handler) };
}
async function staleSave(dialog, path, description) {
  const pending = page.waitForResponse(response => new URL(response.url()).pathname === path && response.request().method() === 'PATCH');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  const response = await pending;
  check(response.status() === 409, description);
  return response.request().postDataJSON();
}
try {
  application = await _electron.launch({ executablePath: process.env.AMP_DESKTOP_TEST_EXECUTABLE ?? resolve(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron'), args: [...(process.platform === 'win32' ? ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion'] : []), ...(process.env.AMP_DESKTOP_TEST_SOFTWARE_GL === '1' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []), ...(process.env.AMP_DESKTOP_TEST_EXECUTABLE ? [] : [resolve(root, 'apps/desktop')])], env: { ...process.env, AMP_DESKTOP_DATA_DIR: profile }, timeout: 30000 });
  page = await application.firstWindow({ timeout: 30000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  page.on('pageerror', error => evidence.errors.push(error.message));
  await application.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window?.setSize(1280, 760); });
  await focusDesktopQaWindow(application, page);
  await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Create New Organization', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Organization name', { exact: true }).fill('CONCURRENT EDIT QA');
  await dialog.getByRole('button', { name: 'Create organization', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  const project = (await api('/api/projects')).projects.find(item => item.name === 'CONCURRENT EDIT QA');
  assert.ok(project);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Edit organization', exact: true }).first().click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel(/^Short description \(optional\)/).fill('Unsaved owner description');
  let frozen = await freezeOffice(project.id);
  await api(`/api/projects/${project.id}`, 'PATCH', { goal: 'A newer saved project decision' });
  const request = await staleSave(dialog, `/api/projects/${project.id}`, 'An actual stale organization save returns 409 instead of reverting a newer project goal');
  check(request.expectedUpdatedAt === frozen.before.project.updatedAt, 'The organization editor submits its loaded version rather than the latest polling version');
  check(await dialog.getByLabel(/^Short description \(optional\)/).inputValue() === 'Unsaved owner description', 'The rejected organization save preserves the entire local draft');
  await page.screenshot({ path: join(output, 'organization-conflict.png') });
  await frozen.release();
  let current = (await api(`/api/projects/${project.id}`)).project;
  check(current.goal === 'A newer saved project decision' && current.description === frozen.before.project.description, 'The stale organization draft never overwrites the other writer’s saved data');
  await dialog.getByRole('button', { name: /^Load latest/ }).click();
  await waitInputValue(dialog.getByLabel(/^Project goal/), 'A newer saved project decision');
  await dialog.getByLabel(/^Short description \(optional\)/).fill('Deliberately merged owner description');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  current = (await api(`/api/projects/${project.id}`)).project;
  check(current.goal === 'A newer saved project decision' && current.description === 'Deliberately merged owner description', 'Loading current organization settings permits an explicit save that retains the newer goal');

  await page.getByRole('navigation', { name: 'Office navigation', exact: true }).getByRole('button', { name: 'Agents', exact: true }).click();
  await page.getByRole('button', { name: 'Add agent', exact: true }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill('CONCURRENT QA WORKER');
  await dialog.getByRole('button', { name: 'Add agent', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  let detail = await api(`/api/projects/${project.id}`);
  let worker = detail.workers.find(item => item.name === 'CONCURRENT QA WORKER');
  assert.ok(worker);
  await page.locator('.agent-card').filter({ has: page.getByRole('button', { name: worker.name, exact: true }) }).getByRole('button', { name: 'Edit', exact: true }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill('UNSAVED QA WORKER NAME');
  frozen = await freezeOffice(project.id);
  await api(`/api/projects/${project.id}/workers/${worker.id}`, 'PATCH', { instructions: 'A newer saved worker instruction' });
  const workerRequest = await staleSave(dialog, `/api/projects/${project.id}/workers/${worker.id}`, 'An actual stale Agent save returns 409 instead of restoring old instructions or model settings');
  check(Number.isInteger(workerRequest.expectedEditRevision) && workerRequest.expectedEditRevision === worker.editRevision, 'The Agent editor submits its captured edit revision');
  check(await dialog.getByLabel('Name', { exact: true }).inputValue() === 'UNSAVED QA WORKER NAME', 'The rejected Agent save keeps the unsaved profile draft');
  await page.screenshot({ path: join(output, 'worker-conflict.png') });
  await frozen.release();
  worker = (await api(`/api/projects/${project.id}`)).workers.find(item => item.id === worker.id);
  check(worker.instructions === 'A newer saved worker instruction' && worker.name === 'CONCURRENT QA WORKER', 'The rejected Agent draft preserves the other writer’s current instructions and original saved name');
  await dialog.getByRole('button', { name: /^Load latest/ }).click();
  await waitInputValue(dialog.getByLabel('Name', { exact: true }), 'CONCURRENT QA WORKER');
  await dialog.getByLabel('Name', { exact: true }).fill('MERGED QA WORKER NAME');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  detail = await api(`/api/projects/${project.id}`);
  worker = detail.workers.find(item => item.id === worker.id);
  check(worker.instructions === 'A newer saved worker instruction' && worker.name === 'MERGED QA WORKER NAME', 'Loading the current Agent allows a deliberate merged save without reverting its instructions');
  check(detail.runs.length === 0 && detail.approvals.length === 0, 'Conflict resolution starts no model run and invents no owner approval');
  check(evidence.errors.length === 0, 'Both real editor conflict scenarios have no uncaught renderer errors');
  evidence.passed = true;
} catch (error) {
  evidence.passed = false; evidence.failure = error.stack;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await application?.close();
  await writeFile(join(output, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`);
  console.info(`Editor conflict evidence: ${join(output, 'evidence.json')}`);
}
