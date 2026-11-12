import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

// Fresh QA offices only. The stale view is a controlled delayed-network response;
// storage, upload, conflict detection and restart use the real desktop application.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = process.env.AMP_DESKTOP_TEST_OUTPUT ? resolve(process.env.AMP_DESKTOP_TEST_OUTPUT) : await mkdtemp(join(tmpdir(), 'agent-office-knowledge-'));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(output, 'profile-'));
const evidence = { mode: 'desktop-knowledge-e2e', nativeProviderLoginTested: false, paidProviderInferenceTested: false, controlledDelayedView: true, assertions: [], rendererErrors: [], mutationRequests: [] };
const check = (condition, description) => { assert.ok(condition, description); evidence.assertions.push(description); console.info(`PASS ${description}`); };
let application, page;
async function launch() {
  application = await _electron.launch({ executablePath: process.env.AMP_DESKTOP_TEST_EXECUTABLE ?? resolve(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron'), args: [...(process.platform === 'win32' ? ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion'] : []), ...(process.env.AMP_DESKTOP_TEST_SOFTWARE_GL === '1' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []), ...(process.env.AMP_DESKTOP_TEST_EXECUTABLE ? [] : [resolve(root, 'apps/desktop')])], env: { ...process.env, AMP_DESKTOP_DATA_DIR: profile }, timeout: 30000 });
  page = await application.firstWindow({ timeout: 30000 });
  await application.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window?.setSize(1280, 760); window?.show(); window?.focus(); });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  page.on('pageerror', error => evidence.rendererErrors.push(error.message));
  page.on('request', request => { if (request.method() === 'POST' && /\/api\/desktop\/(?:models\/pull|runtime\/install)/.test(new URL(request.url()).pathname)) evidence.mutationRequests.push(new URL(request.url()).pathname); });
  await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor({ timeout: 30000 });
}
async function raw(path, method = 'GET', body) {
  return page.evaluate(async ({ path, method, body }) => { const response = await fetch(path, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) }); return { status: response.status, data: await response.json() }; }, { path, method, body });
}
async function api(path, method = 'GET', body) { const result = await raw(path, method, body); assert.ok(result.status >= 200 && result.status < 300, `${method} ${path}: ${JSON.stringify(result.data)}`); return result.data; }
async function knowledge(projectId) {
  const loaded = page.waitForResponse(response => new URL(response.url()).pathname === `/api/projects/${projectId}` && response.request().method() === 'GET');
  await page.evaluate(id => { location.hash = `/office/${id}/settings`; }, projectId);
  await loaded;
  await page.getByRole('button', { name: 'Knowledge & files', exact: true }).click();
  await page.getByRole('textbox', { name: 'Project memory', exact: true }).waitFor();
}
try {
  await launch();
  const a = (await api('/api/projects', 'POST', { name: 'KNOWLEDGE QA A', template: 'blank' })).project;
  const b = (await api('/api/projects', 'POST', { name: 'KNOWLEDGE QA B', template: 'blank' })).project;
  await knowledge(a.id);
  let memory = page.getByRole('textbox', { name: 'Project memory', exact: true });
  await memory.fill('Original shared QA decisions.');
  await page.getByRole('button', { name: 'Save memory', exact: true }).click();
  await page.getByRole('button', { name: 'Save memory', exact: true }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('.memory-editor .badge')?.textContent === 'Saved');
  check((await api(`/api/projects/${a.id}`)).memory.content === 'Original shared QA decisions.', 'Shared office memory is saved through the actual knowledge editor');

  const name = 'knowledge-qa.txt', content = 'בדיקת קובץ UTF-8\n<script>window.knowledgeXss = true</script>';
  await page.locator('.files-panel input[type="file"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(content) });
  await page.getByRole('button', { name: new RegExp(name.replace('.', '\\.')) }).first().waitFor();
  const file = (await api(`/api/projects/${a.id}`)).files.find(file => file.name === name);
  check(!!file, 'A UTF-8 source file is uploaded through the native app file input');
  await page.locator('.file-name').filter({ hasText: name }).click();
  await page.getByRole('dialog').locator('.file-preview').waitFor();
  check(await page.getByRole('dialog').locator('.file-preview').innerText() === content, 'The file preview displays the actual uploaded UTF-8 text');
  check(await page.evaluate(() => typeof window.knowledgeXss) === 'undefined', 'Uploaded HTML-like source is escaped instead of executed in the Office');
  await page.getByRole('button', { name: 'Close preview', exact: true }).click();
  const foreign = await raw(`/api/projects/${b.id}/files/${file.id}`);
  check(foreign.status === 404 && !JSON.stringify(foreign.data).includes(content), 'A file cannot be fetched through another office');
  await knowledge(b.id);
  check(await memory.inputValue() === '' && await page.locator('.file-row').count() === 0, 'Switching offices shows that office’s own empty memory and files');
  await memory.fill('Unsaved private draft in Office B.');
  await knowledge(a.id);
  check(await memory.inputValue() === 'Original shared QA decisions.', 'An unsaved memory draft is not carried into a different office');
  await page.getByRole('button', { name: `Delete ${name}`, exact: true }).click();
  check((await api(`/api/projects/${a.id}`)).files.some(item => item.id === file.id), 'The first file-delete click requires an explicit confirmation');
  await page.getByRole('button', { name: `Confirm deleting ${name}`, exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.file-row').length === 0);
  check(!(await api(`/api/projects/${a.id}`)).files.some(item => item.id === file.id), 'Confirming deletion removes only the selected QA file');

  // Freeze only GETs of the office view at its actually observed old snapshot.
  // This reproduces a second writer completing before the first view can poll.
  const observed = await api(`/api/projects/${a.id}`);
  const pattern = `**/api/projects/${a.id}`;
  await page.route(pattern, async route => { if (route.request().method() === 'GET') await route.fulfill({ status: 200, json: observed }); else await route.continue(); });
  const draft = 'Unsaved draft that must not replace another writer.';
  const authoritative = 'Newer authoritative shared QA decisions.';
  await memory.fill(draft);
  await api(`/api/projects/${a.id}/memory`, 'PUT', { content: authoritative });
  const saving = page.waitForResponse(response => new URL(response.url()).pathname === `/api/projects/${a.id}/memory` && response.request().method() === 'PUT' && response.request().postDataJSON()?.content === draft);
  await page.getByRole('button', { name: 'Save memory', exact: true }).click();
  const conflict = await saving;
  await page.unroute(pattern);
  evidence.staleMemorySaveStatus = conflict.status();
  check(conflict.status() === 409, 'A stale memory editor receives a conflict instead of overwriting a newer saved decision');
  check(await memory.inputValue() === draft, 'The memory conflict preserves the complete local draft');
  check((await api(`/api/projects/${a.id}`)).memory.content === authoritative, 'A rejected stale save preserves the other writer’s current shared memory');
  await page.screenshot({ path: join(output, 'memory-conflict.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Load latest memory', exact: true }).click();
  await page.waitForFunction(value => document.querySelector('textarea[aria-label="Project memory"]')?.value === value, authoritative);
  check(await memory.inputValue() === authoritative, 'The owner can explicitly load the latest memory after reviewing the conflict');
  const merged = `${authoritative}\nReviewed and merged locally.`;
  await memory.fill(merged);
  await page.getByRole('button', { name: 'Save memory', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.memory-editor .badge')?.textContent === 'Saved');
  check((await api(`/api/projects/${a.id}`)).memory.content === merged, 'A deliberate edit of the latest version saves successfully after the conflict');
  await application.close(); application = undefined;
  await launch();
  await knowledge(a.id);
  memory = page.getByRole('textbox', { name: 'Project memory', exact: true });
  check(await memory.inputValue() === merged && await page.locator('.file-row').count() === 0, 'Shared memory and confirmed file deletion survive a full application restart');
  check((await api(`/api/projects/${b.id}`)).memory.content === '', 'An unsaved draft was not silently persisted in the other office');
  check(evidence.mutationRequests.length === 0, 'Knowledge editing does not download a runtime or model');
  check(evidence.rendererErrors.length === 0, 'The knowledge workflow has no uncaught renderer exceptions');
  evidence.passed = true;
} catch (error) {
  evidence.passed = false; evidence.failure = error.stack;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png'), animations: 'disabled' }).catch(() => {});
  throw error;
} finally {
  await application?.close();
  await writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
  console.info(`Knowledge E2E evidence: ${join(output, 'evidence.json')}`);
}
