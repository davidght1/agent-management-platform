import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

// Explicit opt-in only: this test really downloads the selected reviewed model.
// Use a dedicated QA Ollama service/store, never a person's ordinary installation.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const model = process.env.AMP_DESKTOP_TEST_DOWNLOAD_MODEL;
const output = process.env.AMP_DESKTOP_TEST_OUTPUT ? resolve(process.env.AMP_DESKTOP_TEST_OUTPUT) : await mkdtemp(join(tmpdir(), 'agent-office-download-'));
await mkdir(output, { recursive: true });
const evidence = { mode: 'actual-desktop-model-download', model: model ?? null, assertions: [], requests: [], states: [], nativeProviderLoginTested: false, paidInferenceTested: false, errors: [] };
if (!model) { evidence.skipped = true; evidence.skipReason = 'Set AMP_DESKTOP_TEST_DOWNLOAD_MODEL explicitly with a dedicated QA model store.'; await writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2)); console.info(`SKIP ${evidence.skipReason}`); process.exit(0); }
const profile = await mkdtemp(join(output, 'profile-'));
let application, page;
const check = (value, description) => { assert.ok(value, description); evidence.assertions.push(description); console.info(`PASS ${description}`); };
async function api(path, method = 'GET', body) {
  const result = await page.evaluate(async ({ path, method, body }) => { const response = await fetch(path, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) }); return { status: response.status, data: await response.json() }; }, { path, method, body });
  assert.ok(result.status >= 200 && result.status < 300, `${method} ${path}: ${JSON.stringify(result.data)}`); return result.data;
}
async function waitDownload(predicate, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const status = await api('/api/desktop/status');
    const download = [...status.downloads].reverse().find(item => item.model === model);
    if (download && evidence.states.at(-1)?.status !== download.status) evidence.states.push({ status: download.status, completed: download.completed, total: download.total });
    if (download?.status === 'failed') throw new Error(`Actual model download failed: ${download.message}`);
    if (download && predicate(download)) return { status, download };
    await new Promise(done => setTimeout(done, 1000));
  }
  throw new Error('The selected actual model download did not reach the expected state.');
}
try {
  application = await _electron.launch({ executablePath: process.env.AMP_DESKTOP_TEST_EXECUTABLE ?? resolve(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron'), args: [...(process.env.AMP_DESKTOP_TEST_SOFTWARE_GL === '1' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []), ...(process.env.AMP_DESKTOP_TEST_EXECUTABLE ? [] : [resolve(root, 'apps/desktop')])], env: { ...process.env, AMP_DESKTOP_DATA_DIR: profile }, timeout: 30000 });
  page = await application.firstWindow({ timeout: 30000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  page.on('pageerror', error => evidence.errors.push(error.message));
  page.on('request', request => { const path = new URL(request.url()).pathname; if (request.method() === 'POST' && /\/api\/desktop\/models\/(?:pull|downloads\/)/.test(path)) evidence.requests.push({ path, body: request.postDataJSON() }); });
  await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor();
  await api('/api/desktop/maintenance/settings', 'POST', { autoCheck: false, autoRuntimeUpdates: false, autoModelUpdates: false });
  const catalog = await api('/api/desktop/models/catalog');
  const entry = catalog.models.find(entry => entry.tag === model);
  assert.ok(entry, 'The explicit QA download must be a reviewed built-in library tag.');
  evidence.catalog = { tag: entry.tag, bytes: entry.downloadBytes, license: entry.license, manifestDigest: entry.manifestDigest };
  const before = (await api('/api/desktop/status')).providers.find(provider => provider.provider === 'ollama');
  assert.ok(before?.installed && before.status === 'ready', 'The dedicated QA Ollama service must be running.');
  evidence.previouslyInstalled = before.installedModels ?? before.models;
  evidence.coldDownload = !evidence.previouslyInstalled.includes(model);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const integration = page.getByRole('button', { name: 'AI Integration', exact: true });
  if (await integration.count()) await integration.click();
  await page.getByRole('searchbox', { name: 'Search local models', exact: true }).fill(model);
  const card = page.locator('.local-model-card').filter({ has: page.locator('.local-model-tag').filter({ hasText: model }) });
  await card.getByRole('heading', { name: entry.name, exact: true }).waitFor();
  check((await card.innerText()).includes('Weight download') && (await card.innerText()).includes('Suggested RAM'), 'The actual library shows download size and hardware guidance before installation');
  await card.getByRole('button', { name: evidence.coldDownload ? 'Download model' : 'Check / update', exact: true }).click();
  const initial = await waitDownload(download => download.status === 'downloading' || download.status === 'completed');
  if (evidence.coldDownload && initial.download.status === 'downloading') {
    const row = page.locator('.desktop-downloads article').filter({ has: page.getByText(model, { exact: true }) });
    await row.getByRole('button', { name: 'Cancel download', exact: true }).click();
    const stopped = await waitDownload(download => download.status === 'cancelled' || download.status === 'completed');
    if (stopped.download.status === 'cancelled') {
      check(true, 'The selected real model download can be cancelled through its own queue entry');
      await card.getByRole('button', { name: 'Download model', exact: true }).click();
      evidence.cancelAndResumeTested = true;
    } else { evidence.cancelAndResumeTested = false; evidence.cancelSkipReason = 'The native download completed before the cancel request took effect.'; }
  } else { evidence.cancelAndResumeTested = false; evidence.cancelSkipReason = 'The selected model was already installed or completed before a cancel action.'; }
  const complete = await waitDownload(download => download.status === 'completed', 480000);
  check(complete.download.total === 0 || complete.download.completed === complete.download.total, 'Verified download completion shows all known model bytes complete');
  const after = complete.status.providers.find(provider => provider.provider === 'ollama');
  check(after.models.includes(model), 'The downloaded model appears in the actual verified local text-model inventory');
  check(evidence.previouslyInstalled.every(id => (after.installedModels ?? after.models).includes(id)), 'The download preserves every previously installed QA model');
  check(evidence.requests.filter(request => request.path === '/api/desktop/models/pull').every(request => request.body.model === model), 'Every actual download request is for the explicitly selected model tag');
  check(evidence.errors.length === 0, 'The download workflow has no uncaught renderer exceptions');
  evidence.download = complete.download;
  evidence.installedModelsAfter = after.installedModels ?? after.models;
  await page.screenshot({ path: join(output, 'actual-model-download-completed.png'), animations: 'disabled' });
  evidence.passed = true;
} catch (error) {
  evidence.passed = false; evidence.failure = error.stack;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png'), animations: 'disabled' }).catch(() => {});
  throw error;
} finally {
  await application?.close();
  await writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
  console.info(`Actual model download evidence: ${join(output, 'evidence.json')}`);
}
