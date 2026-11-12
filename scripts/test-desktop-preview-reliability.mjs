import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { focusDesktopQaPreview, focusDesktopQaWindow } from './desktop-qa-focus.mjs';

// This is explicitly authored software-test HTML, not a generated-model product.
// All projects, source, decisions, downloads and mutations belong to a new QA owner.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = process.env.AMP_DESKTOP_TEST_OUTPUT ? resolve(process.env.AMP_DESKTOP_TEST_OUTPUT) : await mkdtemp(join(tmpdir(), 'agent-office-preview-reliability-'));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(output, 'profile-'));
const title = 'Preview reliability · explicit QA fixture';
const key = 'qa-reliable-note';
const fixture = `<!doctype html><html lang="he"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>QA note</title><style>body{font:18px system-ui;margin:24px;color:#18212f;background:#fff}main{max-width:560px;margin:auto}label{display:block;margin:12px 0}input,button{font:inherit;padding:10px;max-width:100%;box-sizing:border-box}input{width:100%}button{margin:8px 8px 8px 0;color:#fff;background:#5034a0;border:0;border-radius:6px}output{display:block;overflow-wrap:anywhere}</style><main><h1>QA saved note</h1><p>Software test fixture; not AI-generated work.</p><form id="note-form"><label for="note">QA note value</label><input id="note" required><button id="save" type="submit">Save note</button></form><output id="saved" aria-live="polite"></output><button id="boom" type="button">Trigger QA runtime error</button></main><script>const key=${JSON.stringify(key)};const input=document.getElementById('note'),saved=document.getElementById('saved');input.value=localStorage.getItem(key)||'';saved.textContent=input.value;document.getElementById('note-form').addEventListener('submit',event=>{event.preventDefault();localStorage.setItem(key,input.value);saved.textContent=input.value});document.getElementById('boom').addEventListener('click',()=>setTimeout(()=>{throw new Error('QA deliberate runtime exception')},0));</script></html>`;
const evidence = {
  mode: 'actual-desktop-preview-reliability', generatedModelOutput: false,
  fixtureSha256: createHash('sha256').update(fixture).digest('hex'),
  sourceCommitProvidedByCoordinator: process.env.AMP_DESKTOP_TEST_SOURCE_COMMIT ?? null,
  nativeProviderLoginTested: false, paidProviderInferenceTested: false,
  providerInferenceTested: false, reducedMotionForQa: true,
  assertions: [], rendererErrors: [], expectedFixtureErrors: [], forbiddenMutations: [], stateWrites: [], exports: [], nativeClicks: [],
};
let application, page, projectId, resultId;
const check = (value, description) => { assert.ok(value, description); evidence.assertions.push(description); console.info(`PASS ${description}`); };
const pause = milliseconds => new Promise(done => setTimeout(done, milliseconds));
const statePath = () => `/api/projects/${projectId}/results/${resultId}/preview-state`;
const resultPath = () => `/api/projects/${projectId}/results/${resultId}`;

async function launch() {
  application = await _electron.launch({
    executablePath: process.env.AMP_DESKTOP_TEST_EXECUTABLE ?? resolve(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron'),
    args: [...(process.platform === 'win32' ? ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion'] : []), ...(process.env.AMP_DESKTOP_TEST_SOFTWARE_GL === '1' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []), ...(process.env.AMP_DESKTOP_TEST_EXECUTABLE ? [] : [resolve(root, 'apps/desktop')])],
    env: { ...process.env, AMP_DESKTOP_DATA_DIR: profile }, timeout: 30000,
  });
  page = await application.firstWindow({ timeout: 30000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await application.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setSize(1280, 760); });
  await focusDesktopQaWindow(application, page);
  page.on('pageerror', error => {
    if (error.message === 'QA deliberate runtime exception') { if (evidence.expectedFixtureErrors.length < 20) evidence.expectedFixtureErrors.push(error.message); }
    else if (evidence.rendererErrors.length < 20) evidence.rendererErrors.push(error.message.slice(0, 1000));
  });
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && (/\/api\/desktop\/(?:models\/pull|runtime\/(?:install|start)|providers\/.*\/(?:login|logout))/.test(path) || /\/workers\/[^/]+\/messages$|\/tasks\/[^/]+\/run$/.test(path)) && evidence.forbiddenMutations.length < 20) evidence.forbiddenMutations.push(path);
    if (request.method() === 'PUT' && path.endsWith('/preview-state') && evidence.stateWrites.length < 40) {
      const body = request.postDataJSON();
      evidence.stateWrites.push({ expectedRevision: body.expectedRevision, sourceHash: body.sourceHash, value: body.data?.[key] ?? null });
    }
  });
  await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor();
  await api('/api/desktop/maintenance/settings', 'POST', { autoCheck: false, autoRuntimeUpdates: false, autoModelUpdates: false });
}
async function raw(path, method = 'GET', body) {
  return page.evaluate(async ({ path, method, body }) => {
    const response = await fetch(path, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  }, { path, method, body });
}
async function api(path, method = 'GET', body) {
  const response = await raw(path, method, body);
  assert.ok(response.status >= 200 && response.status < 300, `${method} ${path}: ${JSON.stringify(response.data)}`);
  return response.data;
}
async function openResults() {
  await page.evaluate(id => { location.hash = `/office/${id}/results`; }, projectId);
  await page.getByRole('heading', { name: 'Results', exact: true }).waitFor();
  await page.locator('.result-workspace').getByRole('heading', { name: title, exact: true }).waitFor();
  await frame();
}
async function frame(visible = true) {
  const locator = page.frameLocator(`iframe[title="${title} interactive preview"]`);
  await locator.getByRole('heading', { name: 'QA saved note', exact: true, includeHidden: !visible }).waitFor({ state: visible ? 'visible' : 'attached', timeout: 15000 });
  const child = page.frames().find(candidate => candidate.url().includes(`/results/${resultId}/preview`));
  assert.ok(child, 'The actual saved fixture has its authenticated opaque preview frame.');
  return child;
}
async function snapshot() {
  const child = await frame();
  return child.evaluate(storageKey => ({ value: localStorage.getItem(storageKey), field: document.getElementById('note')?.value, rendered: document.getElementById('saved')?.textContent, timeOrigin: performance.timeOrigin, require: typeof window.require }), key);
}
async function waitSaved(expected) {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    const state = (await api(statePath())).state;
    const status = await page.locator('[data-preview-save-state]').getAttribute('data-preview-save-state');
    if (state.data[key] === expected && status === 'saved') return state;
    await pause(75);
  }
  throw new Error('The actual preview data was not acknowledged as saved with the expected value.');
}
async function inputAndSave(value) {
  const child = await frame();
  await focusDesktopQaPreview(application, page, resultId, 'note');
  await child.getByRole('textbox', { name: 'QA note value', exact: true }).fill(value);
  await nativeFixtureClick('save');
  await child.waitForFunction(expected => document.getElementById('saved')?.textContent === expected, value);
}
async function nativeFixtureClick(id) {
  const child = await frame();
  const receipt = { id, attempts: [] };
  // A WM-less X11 Electron window can consume an activation click. Retry only
  // when the fixture's read-only observer proves no click reached the button;
  // never replay a product event after it was actually delivered.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await child.locator(`#${id}`).scrollIntoViewIfNeeded();
    await focusDesktopQaPreview(application, page, resultId, id);
    await child.evaluate(buttonId => {
      window.__previewQaTrustedClick = null;
      document.getElementById(buttonId).addEventListener('click', event => { window.__previewQaTrustedClick = { id: buttonId, trusted: event.isTrusted }; }, { once: true });
    }, id);
    await child.locator(`#${id}`).click({ delay: 50 });
    const observed = await child.evaluate(() => ({ click: window.__previewQaTrustedClick, focused: document.hasFocus(), activeElementId: document.activeElement?.id ?? '' }));
    receipt.attempts.push(observed);
    if (observed.click?.id === id && observed.click.trusted === true) {
      if (evidence.nativeClicks.length < 30) evidence.nativeClicks.push(receipt);
      return;
    }
  }
  if (evidence.nativeClicks.length < 30) evidence.nativeClicks.push(receipt);
  assert.fail(`The actual fixture did not receive a trusted native click on #${id}; this is a harness input-transport failure.`);
}
async function waitParentStatus(expected) {
  await page.waitForFunction(status => document.querySelector('[data-preview-save-state]')?.getAttribute('data-preview-save-state') === status, expected);
}
async function cancelOfficeNavigation(expectedValue, description) {
  const oldHash = await page.evaluate(() => location.hash);
  const handledDialog = new Promise((done, reject) => {
    page.once('dialog', async dialog => {
      try {
        assert.equal(dialog.type(), 'confirm');
        assert.equal(dialog.message(), 'This preview has data that is not confirmed saved, or a recovery copy. Select Cancel to stay and export it. Select OK to leave and discard that unsaved copy.');
        await dialog.dismiss(); done();
      } catch (error) { await dialog.dismiss().catch(() => {}); reject(error); }
    });
  });
  await page.getByRole('navigation', { name: 'Office navigation', exact: true }).getByRole('button', { name: 'Agents', exact: true }).click();
  let dialogDeadline;
  try { await Promise.race([handledDialog, new Promise((_, reject) => { dialogDeadline = setTimeout(() => reject(new Error('The Office did not display its own unsaved-preview navigation confirmation.')), 10000); })]); }
  finally { clearTimeout(dialogDeadline); }
  check(await page.evaluate(() => location.hash) === oldHash && (await snapshot()).value === expectedValue, description);
}
async function captureExport(filename) {
  const path = join(output, filename);
  await application.evaluate(({ BrowserWindow }, savePath) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    globalThis.__previewQaDownload = { state: 'waiting', path: savePath };
    contents.session.once('will-download', (_event, item, source) => {
      if (source !== contents || !item.getURL().startsWith('blob:')) { globalThis.__previewQaDownload.state = 'unexpected-download'; return; }
      item.setSavePath(savePath);
      item.once('done', (_done, state) => { globalThis.__previewQaDownload.state = state; });
    });
  }, path);
  await page.getByRole('button', { name: 'Export preview data', exact: true }).click();
  const end = Date.now() + 10000;
  let state = 'waiting';
  while (Date.now() < end) {
    state = await application.evaluate(() => globalThis.__previewQaDownload?.state);
    if (state === 'completed') break;
    if (['cancelled', 'interrupted', 'unexpected-download'].includes(state)) throw new Error(`The actual preview data download ended ${state}.`);
    await pause(75);
  }
  assert.equal(state, 'completed', 'The actual trusted-parent Blob download must finish.');
  const data = await readFile(path);
  evidence.exports.push({ file: filename, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), capturedActualDownload: true, testDestinationOverride: true, nativeSaveDialogTested: false });
  return JSON.parse(data.toString('utf8'));
}

try {
  await launch();
  evidence.applicationVersion = (await api('/api/desktop/status')).version;
  const a = (await api('/api/projects', 'POST', { name: 'PREVIEW RELIABILITY QA', template: 'blank' })).project;
  const b = (await api('/api/projects', 'POST', { name: 'OTHER PREVIEW QA OFFICE', template: 'blank' })).project;
  projectId = a.id;
  const created = await api(`/api/projects/${projectId}/results`, 'POST', { title, kind: 'code', status: 'draft', summary: 'Explicit software QA HTML fixture. No model generated it and no product verification is implied.', content: fixture });
  resultId = created.result.id;
  evidence.projectId = projectId; evidence.resultId = resultId;
  await openResults();
  const first = 'נשמר באמת · UTF-8';
  await inputAndSave(first);
  let saved = await waitSaved(first);
  let before = await snapshot();
  check(before.value === first && before.field === first && before.rendered === first && saved.revision > 0, 'The ordinary synchronous localStorage API reads its write and the real owner API acknowledges persisted UTF-8 data');
  check(before.require === 'undefined', 'The generated preview has no Node require');
  check(await (await frame()).evaluate(() => { try { void parent.document.body; return false; } catch { return true; } }), 'The opaque fixture cannot read the Office parent document');
  check((await raw(`/api/projects/${b.id}/results/${resultId}/preview-state`)).status === 404, 'Another office cannot fetch this result’s preview data');
  check((await raw(`/api/projects/${b.id}/results/${resultId}/preview-state`, 'PUT', { expectedRevision: saved.revision, sourceHash: saved.sourceHash, data: {} })).status === 404, 'Another office cannot overwrite this result’s preview data');

  const initialUrl = (await frame()).url();
  const secondaryTitle = 'QA later document · explicit fixture';
  await api(`/api/projects/${projectId}/results`, 'POST', { title: secondaryTitle, kind: 'document', status: 'draft', summary: 'Explicit QA fixture; not generated model output.', content: 'QA selection-pinning check.' });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await page.locator('.result-card').getByRole('heading', { name: secondaryTitle, exact: true }).waitFor();
  check(await page.locator('.result-workspace').getByRole('heading', { name: title, exact: true }).count() === 1 && (await frame()).url() === initialUrl && (await snapshot()).timeOrigin === before.timeOrigin, 'A newer result arriving on refresh does not replace the initially selected working preview');
  const currentResult = (await api(resultPath())).result;
  const commented = await api(`${resultPath()}/feedback`, 'POST', { content: 'QA metadata-only comment; do not change the artifact.', expectedUpdatedAt: currentResult.updatedAt });
  const metadataRead = page.waitForResponse(response => new URL(response.url()).pathname === statePath() && new URL(response.url()).searchParams.get('version') === commented.result.updatedAt);
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await (await metadataRead).finished();
  check((await frame()).url() === initialUrl && (await snapshot()).timeOrigin === before.timeOrigin && (await snapshot()).value === first, 'A saved feedback metadata update does not reload the same HTML document or discard its data');
  await page.screenshot({ path: join(output, 'preview-data-saved.png'), animations: 'disabled' });
  await application.close(); application = undefined;
  await launch(); await openResults();
  saved = await waitSaved(first); before = await snapshot();
  check(before.value === first && before.field === first && saved.data[key] === first, 'Normal app restart hydrates the same persisted result-scoped data before the fixture reads localStorage');

  const authoritative = 'A newer server-side owner decision';
  const external = (await api(statePath(), 'PUT', { expectedRevision: saved.revision, sourceHash: saved.sourceHash, data: { ...saved.data, [key]: authoritative } })).state;
  const draft = 'My conflicting local draft';
  const conflictResponse = page.waitForResponse(response => new URL(response.url()).pathname === statePath() && response.request().method() === 'PUT' && response.request().postDataJSON()?.data?.[key] === draft);
  await inputAndSave(draft);
  const conflict = await conflictResponse;
  await waitParentStatus('error');
  check(conflict.status() === 409, 'A genuine concurrent saved-state update rejects the stale iframe write with 409');
  check((await snapshot()).value === draft && (await snapshot()).field === draft, 'The conflicted preview retains its complete local draft');
  check((await api(statePath())).state.data[key] === authoritative, 'The rejected stale iframe cannot overwrite the newer server-side state');
  const conflictUrl = (await frame()).url(), conflictOrigin = (await snapshot()).timeOrigin;
  await page.getByRole('group', { name: 'Deliverable view', exact: true }).getByRole('button', { name: 'Code', exact: true }).click();
  check(await page.locator(`iframe[title="${title} interactive preview"]`).count() === 1 && (await frame(false)).url() === conflictUrl, 'Selecting Code keeps the same opaque iframe mounted instead of discarding its conflicted data');
  await page.getByRole('group', { name: 'Deliverable view', exact: true }).getByRole('button', { name: 'Preview', exact: true }).click();
  check((await snapshot()).timeOrigin === conflictOrigin && (await snapshot()).value === draft, 'Returning from Code preserves the document identity, nonce and unsaved localStorage state');
  const writesBefore = evidence.stateWrites.length;
  const latestDraft = 'עוד שינוי מקומי אחרי ההתנגשות';
  await inputAndSave(latestDraft);
  const exported = await captureExport('actual-preview-export.json');
  check(exported[key] === latestDraft, 'The actual Export JSON download includes further edits made after a save conflict');
  check(evidence.stateWrites.length === writesBefore && (await api(statePath())).state.data[key] === authoritative, 'A blocked preview neither retries nor overwrites the server while retaining newer local edits for export');

  await cancelOfficeNavigation(latestDraft, 'Cancelling the Office’s explicit unsaved-preview navigation confirmation preserves the route and draft');
  await page.screenshot({ path: join(output, 'preview-conflict-preserved.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Load saved preview and discard unsaved input', exact: true }).click();
  await waitSaved(authoritative);
  check((await snapshot()).value === authoritative && (await frame()).url() !== conflictUrl, 'The explicit owner discard/reload action creates a new preview and restores authoritative saved data');

  await nativeFixtureClick('boom');
  await page.getByRole('alert').filter({ hasText: 'QA deliberate runtime exception' }).waitFor();
  check((await api(resultPath())).result.status === 'draft', 'An actual preview JavaScript exception is visible without automatically accepting or verifying the product');
  check(await page.getByText('Saving data is not a product test or approval.', { exact: false }).count() > 0, 'The preview explicitly distinguishes storage persistence from verified product behavior');
  await page.screenshot({ path: join(output, 'preview-runtime-diagnostic.png'), animations: 'disabled' });

  const beforeSourceEdit = 'Saved interaction before editing the HTML source';
  await inputAndSave(beforeSourceEdit); await waitSaved(beforeSourceEdit);
  await page.locator('.result-workspace-heading').getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog');
  const changedSource = fixture.replace('<title>QA note</title>', '<title>QA revised note</title>');
  await editor.getByRole('textbox', { name: /^Content \/ source/ }).fill(changedSource);
  await editor.getByText('Changing HTML inside this saved result starts new preview storage.', { exact: false }).waitFor();
  check(await editor.getByRole('button', { name: 'Save changes', exact: true }).isDisabled(), 'In-place HTML edits require explicit acknowledgement that the source storage boundary changes');
  await editor.getByRole('checkbox', { name: 'I understand this edit resets the preview storage for the changed source.', exact: true }).check();
  await editor.getByRole('button', { name: 'Save changes', exact: true }).click();
  await editor.waitFor({ state: 'detached' });
  await waitParentStatus('error');
  const reset = (await api(statePath())).state;
  check(reset.sourceHash !== external.sourceHash && !Object.hasOwn(reset.data, key), 'Changed HTML receives a new source capability and an empty data view instead of silently applying incompatible prior data');
  check((await snapshot()).value === beforeSourceEdit, 'The source-change warning preserves the old interacted document until an explicit saved-preview reload');
  await page.getByRole('button', { name: 'Load saved preview and discard unsaved input', exact: true }).click();
  await waitParentStatus('saved');
  await page.waitForFunction(hash => document.querySelector('.result-html-preview iframe')?.getAttribute('src')?.includes(hash), reset.sourceHash);
  check((await snapshot()).value === null && (await snapshot()).field === '', 'The changed-source frame actually starts with its new empty localStorage view');
  check((await raw(statePath(), 'PUT', { expectedRevision: reset.revision, sourceHash: external.sourceHash, data: { [key]: 'stale source attempt' } })).status === 409, 'An old source capability cannot write into the new source’s preview state');

  const beforeKindChange = 'Saved data before a remote kind change';
  await inputAndSave(beforeKindChange); await waitSaved(beforeKindChange);
  const beforeKindSnapshot = await snapshot(), beforeKindUrl = (await frame()).url();
  const oldResult = (await api(resultPath())).result;
  const replacementText = 'QA replacement document after the HTML artifact changed kind.';
  await api(resultPath(), 'PATCH', { expectedUpdatedAt: oldResult.updatedAt, kind: 'document', content: replacementText });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await page.getByText('This result is no longer an HTML app. Its previous preview is preserved.', { exact: false }).waitFor();
  await waitParentStatus('error');
  check((await frame()).url() === beforeKindUrl && (await snapshot()).timeOrigin === beforeKindSnapshot.timeOrigin && (await snapshot()).value === beforeKindChange, 'A remote HTML-to-document change preserves the old opaque document and its data instead of unmounting it');
  await cancelOfficeNavigation(beforeKindChange, 'The blocked interacted document prompts before navigation even when its current storage equals its last acknowledged data');
  const afterKindDraft = 'עוד שינוי מקומי אחרי שינוי סוג התוצר';
  const kindWritesBefore = evidence.stateWrites.length;
  await inputAndSave(afterKindDraft);
  check((await captureExport('actual-retained-preview-export.json'))[key] === afterKindDraft && evidence.stateWrites.length === kindWritesBefore, 'The retained unavailable-source preview remains editable and exportable without attempting a stale-source write');
  check((await api(resultPath())).result.content === replacementText, 'Retaining and editing the prior preview does not overwrite the newer document artifact');
  await page.screenshot({ path: join(output, 'preview-kind-change-preserved.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Dismiss previous preview and discard unsaved input', exact: true }).click();
  await page.locator(`iframe[title="${title} interactive preview"]`).waitFor({ state: 'detached' });
  check(await page.getByText(replacementText, { exact: true }).count() > 0 && await page.locator('[data-preview-save-state]').count() === 0, 'Explicitly dismissing the retained previous preview releases its bridge and exposes the current document');
  const detail = await api(`/api/projects/${projectId}`);
  check(detail.runs.length === 0 && detail.approvals.length === 0 && evidence.forbiddenMutations.length === 0, 'The fixture campaign performs no inference, native sign-in, engine/model installation or invented approval');
  check(evidence.rendererErrors.length === 0, 'The trusted Office renderer records no uncaught exception; the deliberate fixture error remains isolated and reported');
  evidence.passed = true;
} catch (error) {
  evidence.passed = false; evidence.failure = error.stack?.slice(0, 4000);
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png'), animations: 'disabled', timeout: 5000 }).catch(() => {});
  throw error;
} finally {
  if (application) {
    if (evidence.passed) await application.close();
    else await application.evaluate(({ app }) => app.exit(1)).catch(() => {});
  }
  await writeFile(join(output, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`);
  console.info(`Desktop preview reliability evidence: ${join(output, 'evidence.json')}`);
}
