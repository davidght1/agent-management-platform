import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { focusDesktopQaPreview, focusDesktopQaWindow } from './desktop-qa-focus.mjs';
import { reviewCsvNative } from './desktop-product-qa-csv.mjs';
import { qaNumericMetricEquals } from './desktop-qa-numeric.mjs';
import { extractSingleFileHtml } from '../packages/office-contracts/src/single-file-html.ts';

// No inference: each fresh QA draft is adopted through the UI from an EXISTING
// completed run. Copies are never new versions/products or a replacement lineage.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const campaign = resolve(process.env.AMP_DESKTOP_TEST_CAMPAIGN ?? '/workspace/scratch/desktop-e2e/products-070');
const original = JSON.parse(await readFile(join(campaign, 'products-checkpoint.json'), 'utf8'));
const output = resolve(process.env.AMP_DESKTOP_TEST_OUTPUT ?? join(campaign, 'native-supplemental-' + Date.now()));
const selected = (process.env.AMP_DESKTOP_TEST_SUPPLEMENTAL_PRODUCTS ?? 'taskboard,inventory,csv').split(',');
assert.ok(selected.every(id => ['taskboard', 'inventory', 'csv'].includes(id)));
assert.ok(original.mode === 'desktop-generated-products' && resolve(original.profile).startsWith(campaign + '/') && /\/profile-[\w-]+$/.test(original.profile));
assert.equal(process.env.AMP_DESKTOP_TEST_PRODUCTS_SUPPLEMENTAL, '1', 'Explicit no-inference QA replay opt-in is required.');
await mkdir(output, { recursive: true });
const sha = value => createHash('sha256').update(value).digest('hex');
const stable = data => JSON.stringify(Object.fromEntries(Object.entries(data).sort(([a], [b]) => a.localeCompare(b))));
const pause = ms => new Promise(done => setTimeout(done, ms));
const evidence = { mode: 'actual-native-generated-product-qa-replay', scope: 'Supplemental same-source cases only; does not erase or replace main-campaign failures. Restart checks storage hashes plus CSV textarea, while main E2E checks Taskboard/Inventory restored rendered records and Taskboard toggle/filter/Clear.', startedAt: new Date().toISOString(), profile: original.profile, sourceCommitProvidedByCoordinator: process.env.AMP_DESKTOP_TEST_SOURCE_COMMIT ?? null, newProviderCalls: 0, copiesAreAdditionalProducts: false, generatedModelOutputModified: false, deliverySizePolicy: { originalBriefCharactersLessThan: 12000, revisedByCoordinator: 'Complete nontruncated single HTML within the actual80000UTF8-byte platform bound; retain original compactness-instruction noncompliance separately. No functional/a11y/security/responsive/persistence requirement changed.', revisedUtf8BytesAtMost: 80000 }, launches: [], products: [], forbiddenRequests: [], rendererErrors: [] };
let app, page, current;
const save = () => writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
function check(value, name) {
  current.tests.push({ name, passed: !!value });
  console.info((value ? 'PASS ' : 'FAIL ') + current.id + ': ' + name);
  if (!value) { const error = new Error(name); error.name = 'GeneratedProductFailure'; throw error; }
}
async function api(path, method = 'GET', body) {
  const response = await page.evaluate(async ({ path, method, body }) => {
    const response = await fetch(path, { method, signal: AbortSignal.timeout(30000), ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  }, { path, method, body });
  assert.ok(response.status >= 200 && response.status < 300, method + ' ' + path + ': ' + JSON.stringify(response.data));
  return response.data;
}
async function launch() {
  const web = join(root, 'apps/web/dist');
  const files = ['index.html', ...(await readdir(join(web, 'assets'), { recursive: true, withFileTypes: true })).filter(item => item.isFile()).map(item => relative(web, join(item.parentPath, item.name)))].sort();
  const assets = Object.fromEntries(await Promise.all(files.map(async file => [file, sha(await readFile(join(web, file)))])));
  const ownSource = await readFile(fileURLToPath(import.meta.url)), csvSource = await readFile(join(root, 'scripts/desktop-product-qa-csv.mjs')), numericSource = await readFile(join(root, 'scripts/desktop-qa-numeric.mjs'));
  const ownFile = 'executed-native-supplemental-' + sha(ownSource) + '.mjs', csvFile = 'executed-csv-helper-' + sha(csvSource) + '.mjs', numericFile = 'executed-numeric-helper-' + sha(numericSource) + '.mjs';
  await writeFile(join(output, ownFile), ownSource); await writeFile(join(output, csvFile), csvSource);
  await writeFile(join(output, numericFile), numericSource);
  evidence.launches.push({ compiledMainSha256: sha(await readFile(join(root, 'apps/desktop/dist/main.cjs'))), webAssets: assets, harnessSourceSha256: sha(ownSource), harnessSnapshotFile: ownFile, csvHelperSha256: sha(csvSource), csvHelperSnapshotFile: csvFile, numericHelperSha256: sha(numericSource), numericHelperSnapshotFile: numericFile });
  app = await _electron.launch({ executablePath: resolve(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron'), args: [...(process.env.AMP_DESKTOP_TEST_SOFTWARE_GL === '1' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []), resolve(root, 'apps/desktop')], env: { ...process.env, AMP_DESKTOP_DATA_DIR: original.profile }, timeout: 30000 });
  page = await app.firstWindow({ timeout: 30000 });
  page.setDefaultTimeout(10000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setSize(1280, 760); });
  await focusDesktopQaWindow(app, page);
  page.on('pageerror', error => evidence.rendererErrors.push(error.message));
  page.on('request', request => {
    if (request.method() === 'POST' && /\/workers\/[^/]+\/messages$|\/tasks\/[^/]+\/run$|\/manager\/briefing$|\/api\/desktop\/(?:models\/pull|runtime\/)/.test(new URL(request.url()).pathname)) evidence.forbiddenRequests.push(new URL(request.url()).pathname);
  });
  await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor({ timeout: 30000 });
  assert.equal((await api('/api/session')).user.id, original.ownerId, 'Replay must use the same QA-only owner.');
  const jobs = JSON.parse(await readFile(join(original.profile, 'runtime/jobs.json'), 'utf8'));
  assert.ok(!(jobs.jobs ?? []).some(job => ['starting', 'running', 'queued', 'cancelling'].includes(job.status)), 'Do not run replay beside an active generation.');
}
async function close() {
  if (!app) return;
  const owned = app;
  const closing = owned.close().then(() => true, () => false);
  if (!await Promise.race([closing, pause(5000).then(() => false)])) {
    evidence.forcedCleanup = { ownedMainPid: owned.process().pid, reason: 'Own QA app did not close within bounded grace; not a product pass.' };
    evidence.passed = false;
    await Promise.race([owned.evaluate(({ app }) => app.exit(0)).catch(() => {}), pause(2000)]);
    await Promise.race([closing, pause(2000)]);
    assert.ok(owned.process().exitCode !== null || owned.process().signalCode !== null, 'The captured QA app must be closed.');
  }
  app = undefined; page = undefined;
}
async function results(projectId) {
  await page.evaluate(id => { location.hash = '/office/' + id + '/results'; }, projectId);
  await page.getByRole('heading', { name: 'Results', exact: true }).waitFor();
  await page.locator('.office-loading').waitFor({ state: 'hidden' });
}
async function openCopy(record) {
  await results(record.projectId);
  await page.locator('.result-card').filter({ has: page.getByRole('heading', { name: record.title, exact: true }) }).click();
  await page.locator('iframe[title="' + record.title + ' interactive preview"]').waitFor({ state: 'visible' });
  return (await focusDesktopQaPreview(app, page, record.copyResultId)).frame;
}
async function copyProduct(product) {
  const attempt = product.attempts.at(-1), run = (await api('/api/projects/' + product.projectId + '/runs/' + attempt.runId)).run;
  const raw = await readFile(join(campaign, attempt.originalOutputFile), 'utf8');
  const source = (await api('/api/projects/' + product.projectId + '/results')).results.find(item => item.id === attempt.resultId);
  assert.ok(run.status === 'completed' && run.output === raw && sha(raw) === attempt.originalOutputSha256 && source.content === raw && source.runId === run.id && source.workerId === run.workerId && source.taskId === run.taskId, 'Only the actual unmodified completed source can be replayed.');
  const state = (await api('/api/projects/' + product.projectId + '/results/' + source.id + '/preview-state')).state;
  const record = { id: product.id, projectId: product.projectId, originalResultId: source.id, originalStatusBefore: source.status, originalRunId: run.id, model: run.model, workerId: run.workerId, rawSha256: sha(raw), rawCharacters: raw.length, rawBytes: Buffer.byteLength(raw), originalDataSha256: sha(stable(state.data)), originalDataRevision: state.revision, tests: [], passed: false };
  current = record; evidence.products.push(record); await save();
  await results(product.projectId);
  await page.getByRole('button', { name: /^Agent outputs/ }).click();
  await page.locator('.run-output-card[data-run-id="' + run.id + '"]').getByRole('button', { name: /^Save (?:as result|another version)$/ }).click();
  const dialog = page.getByRole('dialog');
  assert.equal(await dialog.getByRole('textbox', { name: /^Content \/ source/ }).inputValue(), raw, 'UI adoption must keep exact raw output.');
  record.title = 'QA replay copy — originalResultId ' + source.id + ' — ' + Date.now();
  await dialog.getByRole('textbox', { name: 'Title', exact: true }).fill(record.title);
  await dialog.getByRole('textbox', { name: /^Summary \(optional\)/ }).fill('QA replay copy — originalResultId ' + source.id + '; same model response, no new run. Fresh isolated state for native supplemental tests; not another product or version.');
  await dialog.getByRole('button', { name: 'Save result', exact: true }).click(); await dialog.waitFor({ state: 'detached' });
  const copy = (await api('/api/projects/' + product.projectId + '/results')).results.find(item => item.title === record.title);
  assert.ok(copy.content === raw && copy.runId === run.id && copy.workerId === run.workerId && copy.taskId === run.taskId && copy.status === 'draft' && copy.supersedesResultId === null, 'Fresh QA copy preserves source provenance and is not replacement lineage.');
  record.copyResultId = copy.id;
  const fresh = (await api('/api/projects/' + product.projectId + '/results/' + copy.id + '/preview-state')).state;
  assert.notEqual(copy.id, source.id);
  // Save can auto-mount the preview. Legitimate initialization writes are not
  // inherited user data and must not be erased just to manufacture revision0.
  record.initialAfterAutomaticMount = { resultId: fresh.resultId, revision: fresh.revision, dataSha256: sha(stable(fresh.data)), keys: Object.keys(fresh.data).sort() };
  assert.equal(fresh.resultId, copy.id);
  await save(); return record;
}
async function fill(frame, id, value) {
  current.lastAction = { kind: 'native fill', id, value: value.slice(0, 500) };
  await focusDesktopQaPreview(app, page, current.copyResultId, id);
  await frame.locator('#' + id).fill(value);
}
async function click(frame, id) {
  current.lastAction = { kind: 'trusted native click', id };
  const locator = frame.locator('#' + id); await locator.scrollIntoViewIfNeeded();
  await focusDesktopQaPreview(app, page, current.copyResultId, id);
  await frame.evaluate(id => {
    window.__replayClick = null;
    const observe = event => {
      if (event.target instanceof Element && event.target.closest('#' + id)) { window.__replayClick = event.isTrusted; document.removeEventListener('click', observe, true); }
    };
    document.addEventListener('click', observe, true);
  }, id);
  for (let index = 0; index < 3; index += 1) {
    await focusDesktopQaPreview(app, page, current.copyResultId, id); await locator.click({ delay: 50 });
    const receipt = await frame.evaluate(() => window.__replayClick);
    if (receipt !== null) { if (receipt !== true) throw new Error('Untrusted replay click.'); current.nativeClicks ??= []; current.nativeClicks.push({ id, trusted: true, attempts: index + 1 }); return; }
  }
  const error = new Error('Native click transport failed before delivery: ' + id); error.name = 'HarnessInteractionFailure'; throw error;
}
async function storage(frame) {
  return frame.evaluate(() => Object.fromEntries(Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).map(key => [key, localStorage.getItem(key)])));
}
async function ack(record, frame) {
  const actual = await storage(frame), path = '/api/projects/' + record.projectId + '/results/' + record.copyResultId + '/preview-state';
  let saved;
  for (let index = 0; index < 100; index += 1) { saved = (await api(path)).state; if (stable(actual) === stable(saved.data)) break; await pause(100); }
  assert.equal(stable(saved.data), stable(actual), 'Actual preview-state API must acknowledge exact copy storage.');
  assert.equal(saved.resultId, record.copyResultId);
  const expected = sha(JSON.stringify(['code', await readFile(join(campaign, original.products.find(item => item.id === record.id).attempts.at(-1).originalOutputFile), 'utf8'), 0]));
  assert.equal(saved.sourceHash, expected, 'The persisted state belongs to this exact unmodified source revision.');
  if (Object.keys(actual).length) { assert.ok(saved.revision > 0); await page.locator('.result-preview-state[data-preview-save-state="saved"]').waitFor(); }
  record.persistedCopyState = { sourceHash: saved.sourceHash, revision: saved.revision, dataSha256: sha(stable(actual)), containsData: Object.keys(actual).length > 0 };
}
async function narrow(frame, label) {
  const iframe = page.locator('iframe[title="' + current.title + ' interactive preview"]'), before = await iframe.getAttribute('style');
  try {
    await iframe.evaluate(element => { element.style.width = '375px'; element.style.maxWidth = '375px'; element.style.height = '650px'; element.style.maxHeight = '650px'; });
    const size = await frame.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('#inventory-body tr,#analysis-body tr,#task-list li')).map(row => {
        const rect = row.getBoundingClientRect(); let top = rect.top, bottom = rect.bottom;
        for (let parent = row.parentElement; parent; parent = parent.parentElement) {
          if (/(?:hidden|clip|auto|scroll)/.test(getComputedStyle(parent).overflowY)) { const bounds = parent.getBoundingClientRect(); top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom); }
        }
        return { height: rect.height, exposedHeight: Math.max(0, bottom - top) };
      });
      return { viewport: innerWidth, height: innerHeight, document: document.documentElement.scrollWidth, rows };
    });
    current.narrow ??= []; current.narrow.push({ label, ...size });
    await iframe.screenshot({ path: join(output, current.id + '-' + current.narrow.length + '-375.png') });
    check(size.viewport >= 340 && size.viewport <= 375 && size.document <= size.viewport + 1, label + ': real375px preview does not overflow its document');
    check(size.height >= 600 && size.height <= 650 && (!size.rows.length || size.rows.some(row => row.height > 0 && row.exposedHeight >= Math.min(16, row.height))), label + ': at375×650 saved rows have a usable visible region, rather than a zero-height or clipped table');
  } finally { await iframe.evaluate((element, before) => { if (before === null) element.removeAttribute('style'); else element.setAttribute('style', before); }, before); }
}
const numeric = qaNumericMetricEquals;
async function inventoryFlow(frame) {
  const metric = async (id, value) => numeric(await frame.locator('#' + id).innerText(), value);
  const rows = () => frame.locator('#inventory-body tr:visible');
  const saveItem = async (sku, name, quantity) => { await fill(frame, 'sku', sku); await fill(frame, 'item-name', name); await fill(frame, 'quantity', quantity); await click(frame, 'save-item'); };
  const before = stable(await storage(frame));
  await fill(frame, 'sku', 'A-10'); await fill(frame, 'item-name', 'כבל USB'); await fill(frame, 'quantity', '5');
  check(stable(await storage(frame)) === before && await metric('inventory-count', 0), 'Typing a complete valid draft commits no records or storage before submit');
  await frame.locator('#quantity').press('Enter'); check(await metric('inventory-count', 1) && await metric('inventory-units', 5), 'Native Enter commits one first item');
  const first = stable(await storage(frame));
  await fill(frame, 'sku', ''); await frame.locator('#sku').pressSequentially('B-20', { delay: 30 });
  check(stable(await storage(frame)) === first && await metric('inventory-count', 1), 'Typing second SKU creates no prefix records');
  await saveItem('B-20', 'מקלדת', '2');
  await saveItem('B-20', 'מקלדת', '1000');
  check(await metric('inventory-count', 2) && await metric('inventory-units', 1005), 'Readable strictly grouped1005 is accepted as the actual global numeric stock total');
  await saveItem('B-20', 'מקלדת', '2');
  await saveItem(' A-10 ', 'כבל USB חדש', '8'); await saveItem('B-20', 'מקלדת', '0');
  check(await metric('inventory-count', 2) && await metric('inventory-units', 8) && await rows().count() === 2, 'Trimmed SKU Save upserts one record and preserves global totals');
  const baseline = stable(await storage(frame));
  for (const bad of ['-1', '1.5', '', '9007199254740992', '1' + '0'.repeat(308)]) {
    await fill(frame, 'sku', 'A-10'); await fill(frame, 'item-name', 'must not commit invalid edit'); await fill(frame, 'quantity', bad);
    check(stable(await storage(frame)) === baseline, 'Invalid existing-item draft ' + JSON.stringify(bad) + ' causes no premature mutation');
    await click(frame, 'save-item');
    const invalid = await frame.evaluate(() => !!document.querySelector('input:invalid') || !!document.getElementById('inventory-error')?.textContent.trim());
    check(invalid && stable(await storage(frame)) === baseline && await metric('inventory-count', 2) && await metric('inventory-units', 8), 'Invalid existing-item submit rejects visibly and preserves exact state');
  }
  await saveItem('UNSAFE-TOTAL', 'must not commit an inexact total', '9007199254740991');
  check(stable(await storage(frame)) === baseline, 'Current owner safe-total constraint rejects a prospective inexact total before committing a new item');
  for (const [sku, name] of [['', 'blank SKU'], ['A-10', '   ']]) {
    await saveItem(sku, name, '3'); check(stable(await storage(frame)) === baseline, 'Invalid blank item identity preserves exact saved data');
  }
  if ((await frame.locator('#quantity').getAttribute('type')) !== 'number') {
    for (const value of ['2abc', 'Infinity', '9'.repeat(400)]) { await saveItem('A-10', 'invalid', value); check(stable(await storage(frame)) === baseline, 'Strict quantity rejects ' + value.slice(0, 24) + ' without mutation'); }
  } else current.nativeNumericControlScope = 'Unrepresentable mixed text is prevented by native type=number, not a test of JS parseFloat rejection.';
  await fill(frame, 'sku', 'NOT-SAVED'); await fill(frame, 'item-name', 'valid draft'); await fill(frame, 'quantity', '3');
  await fill(frame, 'inventory-search', 'USB'); await frame.locator('#inventory-search').press('Enter');
  check(stable(await storage(frame)) === baseline && await metric('inventory-count', 2) && await metric('inventory-units', 8) && await rows().count() === 1, 'Typing/search Enter only filters and never saves a valid draft; metrics stay global');
  await fill(frame, 'inventory-search', '');
  await saveItem('<b>SKU</b>', '<b>שם מילולי</b>', '0');
  check((await frame.locator('#inventory-body').innerText()).includes('<b>SKU</b>') && (await frame.locator('#inventory-body').innerText()).includes('<b>שם מילולי</b>') && await frame.locator('#inventory-body b').count() === 0, 'Both SKU and name render literal markup without elements');
  await saveItem('S'.repeat(120), 'W'.repeat(200), '0');
  await narrow(frame, 'Long valid inventory SKU and name');
  check(await metric('inventory-count', 4) && await metric('inventory-units', 8), 'Long valid item remains fully saved');
}
async function taskboardFlow(frame) {
  check(await frame.locator('#task-list input[type="checkbox"]').count() === 0, 'Fresh QA copy begins with no inherited task records');
  await fill(frame, 'task-title', '  בדיקת לקוח  '); await frame.locator('#task-title').press('Enter');
  await fill(frame, 'task-title', '<b>בדיקה</b>'); await click(frame, 'task-add');
  check(await frame.getByRole('checkbox', { name: 'בדיקת לקוח', exact: true }).count() === 1, 'Native checkbox is labelled by its exact trimmed title');
  check((await frame.locator('#task-list').innerText()).includes('<b>בדיקה</b>') && await frame.locator('#task-list b').count() === 0, 'Task markup stays literal');
  await fill(frame, 'task-title', '   '); await click(frame, 'task-add');
  check(!!(await frame.locator('#task-error').innerText()).trim(), 'Empty task validation is visible');
  await fill(frame, 'task-title', 'W'.repeat(200)); await click(frame, 'task-add');
  check(!(await frame.locator('#task-error').innerText()).trim(), 'Successful task creation clears stale validation immediately');
  await narrow(frame, 'Long valid200character task title');
  check(await frame.getByRole('checkbox', { name: 'W'.repeat(200), exact: true }).count() === 1, 'Long task title is preserved without clipping its data');
}
async function requestChanges(record) {
  await results(record.projectId);
  const title = (await api('/api/projects/' + record.projectId + '/results')).results.find(item => item.id === record.originalResultId).title;
  await page.locator('.result-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) }).click();
  const content = 'Native supplemental QA replay of exact raw source SHA256 ' + record.rawSha256 + ', original result ' + record.originalResultId + ', fresh QA copy ' + record.copyResultId + ': ' + record.failure + '. Original artifact/data unchanged; no new model call. Evidence: ' + output + '. This source remains unaccepted pending correction.';
  await page.getByLabel('Feedback on ' + title, { exact: true }).fill(content);
  await page.getByLabel('Feedback decision', { exact: true }).selectOption('changes_requested');
  await page.getByRole('button', { name: 'Save & request changes', exact: true }).click();
  const data = await api('/api/projects/' + record.projectId + '/results');
  assert.ok(data.results.find(item => item.id === record.originalResultId).status === 'changes_requested' && data.feedback.some(item => item.resultId === record.originalResultId && item.content === content));
  record.originalOwnerFeedback = { decision: 'changes_requested', content };
}
try {
  await launch();
  for (const product of original.products.filter(item => selected.includes(item.id))) {
    const record = await copyProduct(product); let frame;
    try {
      const html = extractSingleFileHtml(await readFile(join(campaign, product.attempts.at(-1).originalOutputFile), 'utf8'));
      check(!!html, 'The replay source is an actual complete HTML document');
      record.originalCompactnessInstruction = { htmlCharacters: html.length, originalLessThan12000Characters: html.length < 12000, blockingUnderRevisedOwnerDeliveryPolicy: false };
      const raw = await readFile(join(campaign, product.attempts.at(-1).originalOutputFile), 'utf8');
      check(Buffer.byteLength(raw) <= 80000 && !raw.includes('[Display output truncated.]'), 'Complete source fits the explicitly revised80000UTF8-byte delivery bound without truncation');
      frame = await openCopy(record);
      if (product.id === 'csv') record.expectedState = await reviewCsvNative({ frame, fill: (id, value) => fill(frame, id, value), click: id => click(frame, id), check, narrow: label => narrow(frame, label) });
      else if (product.id === 'inventory') await inventoryFlow(frame);
      else await taskboardFlow(frame);
      record.supplementalBehaviorPassed = true;
      record.passed = true;
    } catch (error) {
      record.failure = error.message; record.failureCategory = error.name === 'GeneratedProductFailure' ? 'generated_artifact' : 'harness_or_platform';
      record.runtimeDiagnostics = await page.getByRole('alert').filter({ hasText: 'The generated product reported runtime problems.' }).locator('li').allInnerTexts().catch(() => []);
      if (frame && !frame.isDetached()) record.actualFailureSnapshot = await frame.evaluate(() => {
        const ids = ['sku', 'item-name', 'quantity', 'inventory-search', 'inventory-count', 'inventory-units', 'inventory-error', 'task-title', 'task-filter', 'task-error', 'csv-input', 'csv-error', 'data-row-count', 'total-quantity', 'total-value'];
        return { controls: Object.fromEntries(ids.flatMap(id => { const element = document.getElementById(id); return element ? [[id, { value: 'value' in element ? String(element.value).slice(0, 2000) : undefined, text: element.textContent?.trim().slice(0, 2000) }]] : []; })), rows: Array.from(document.querySelectorAll('#analysis-body tr,#inventory-body tr,#task-list li'), element => element.textContent?.trim().slice(0, 2000)).slice(0, 20) };
      }).catch(error => ({ captureError: error.message }));
      await page.screenshot({ path: join(output, record.id + '-failure.png'), timeout: 10000 }).catch(() => {});
    }
    if (frame) { try { await ack(record, frame); } catch (error) { record.persistenceFailure = error.message; record.passed = false; } }
    if (record.failureCategory === 'generated_artifact') await requestChanges(record);
    const source = (await api('/api/projects/' + record.projectId + '/results')).results.find(item => item.id === record.originalResultId);
    const state = (await api('/api/projects/' + record.projectId + '/results/' + record.originalResultId + '/preview-state')).state;
    assert.ok(sha(source.content) === record.rawSha256 && state.revision === record.originalDataRevision && sha(stable(state.data)) === record.originalDataSha256, 'QA copies must never edit original source or preview data.');
    await save();
  }
  await close(); await launch();
  for (const record of evidence.products.filter(item => item.persistedCopyState)) {
    current = record; const frame = await openCopy(record), state = (await api('/api/projects/' + record.projectId + '/results/' + record.copyResultId + '/preview-state')).state;
    assert.equal(state.sourceHash, record.persistedCopyState.sourceHash); assert.equal(sha(stable(state.data)), record.persistedCopyState.dataSha256); assert.equal(sha(stable(await storage(frame))), record.persistedCopyState.dataSha256);
    if (record.expectedState?.kind === 'csv') check((await frame.locator('#csv-input').inputValue()).replace(/\r\n/g, '\n') === record.expectedState.input.replace(/\r\n/g, '\n'), 'Full app restart restores the actual CSV input');
    record.fullAppRestartStoragePassed = true; await save();
  }
  assert.equal(evidence.forbiddenRequests.length, 0, 'Replay starts no inference, login, runtime or model download.');
  evidence.passed = evidence.products.length === selected.length && evidence.products.every(item => item.passed && item.fullAppRestartStoragePassed && !item.persistenceFailure) && !evidence.rendererErrors.length && !evidence.forcedCleanup;
  evidence.managerSnapshotBeforeReplay = original.managerReportingComplete ?? null;
  evidence.managerSnapshotNotice = original.managerReportingComplete
    ? 'These explicit QA draft copies were created AFTER the recorded main-campaign Manager snapshot. No new Manager inference was performed or implied.'
    : 'No completed main-campaign Manager snapshot was recorded before these QA copies. No Manager inference was performed here. Any future Manager report must include the real QA-artifact metadata and its actual snapshot time.';
} catch (error) { evidence.passed = false; evidence.failure = error.stack; throw error; }
finally { await close(); await save(); }
console.info(JSON.stringify({ output, passed: evidence.passed, products: evidence.products.map(item => ({ id: item.id, passed: item.passed, failure: item.failure })) }));
if (!evidence.passed) process.exitCode = 1;
