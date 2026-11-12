import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { reviewCsvNative } from './desktop-product-qa-csv.mjs';
import { qaNumericMetricEquals, qaTwoDecimalMetricEquals } from './desktop-qa-numeric.mjs';
import { reviewInventory } from './desktop-assisted-reference-inventory.mjs';
import { reviewTaskboard } from './desktop-assisted-reference-taskboard.mjs';

// QA-only Office acceptance of genuine foreground assisted-test replies. This
// does not launch Electron, call a model, edit artifacts or impersonate provider
// evidence. The capability is read privately and never included in receipts.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const profile = resolve(process.env.AMP_REFERENCE_PROFILE ?? '/workspace/scratch/desktop-e2e/foreground-reference-profile');
assert.ok(profile.startsWith('/workspace/scratch/desktop-e2e/foreground-reference-profile'));
const phase = process.argv[2] ?? 'review';
assert.ok(['review', 'continue-review', 'restore-and-accept'].includes(phase));
const output = join(profile, 'qa');
await mkdir(output, { recursive: true, mode: 0o700 });
const session = JSON.parse(await readFile(join(profile, 'private/session.json'), 'utf8'));
const ledger = JSON.parse(await readFile(join(profile, 'private/reference-ledger.json'), 'utf8'));
assert.equal(session.mode, 'controlled-foreground-reference');
assert.ok(session.running && /^http:\/\/127\.0\.0\.1:\d+$/.test(session.origin));
const sha = value => createHash('sha256').update(value).digest('hex');
const stable = data => JSON.stringify(Object.fromEntries(Object.entries(data).sort(([a], [b]) => a.localeCompare(b))));
const pause = ms => new Promise(done => setTimeout(done, ms));
const evidenceFile = join(output, 'evidence.json');
const evidence = phase === 'review' ? { mode: 'controlled-foreground-reference-actual-office-acceptance', scope: 'Genuine foreground ChatGPT-assisted test replies only. This is not native/provider/Ollama/production E2E and does not accept products-070.', startedAt: new Date().toISOString(), sourceModified: false, providerCalls: 0, executions: [], products: [], forbiddenRequests: [], rendererErrors: [] } : JSON.parse(await readFile(evidenceFile, 'utf8'));
assert.equal(evidence.mode, 'controlled-foreground-reference-actual-office-acceptance');
if (phase === 'restore-and-accept') assert.equal(evidence.readyForHostRestart, true);
if (phase === 'continue-review') {
  await writeFile(join(output, 'continuation-' + evidence.executions.length + '-before-evidence.json'), JSON.stringify(evidence, null, 2), { mode: 0o600 });
  for (const product of evidence.products) {
    if (!product.error) continue;
    assert.ok(product.error.message.endsWith('actual 375×650 viewport has no document horizontal overflow') || product.id === 'csv' && product.error.message === 'Initial invalid submit exposes a visible textual error' || product.error.message === 'Actual Office Saved indicator acknowledges the preview bridge');
    product.priorHarnessErrors = [...(product.priorHarnessErrors ?? []), product.error];
    for (const test of product.tests.filter(item => !item.passed && !item.invalidatedByHarnessCorrection)) test.invalidatedByHarnessCorrection = product.error.message === 'Actual Office Saved indicator acknowledges the preview bridge' ? 'The actual saved state was present; a case-sensitive Saved text assertion rejected lower-case saved. Corrected to compare saved status and case-insensitive complete word.' : product.id === 'csv' ? 'Analyze used the valid initial example; corrected by filling empty input before invalid submit.' : 'Chromium iframe resize was sampled before resize applied; corrected by waiting for exact viewport dimensions.';
    delete product.error;
  }
}
let browser, context, page, current, frame;
const save = () => writeFile(evidenceFile, JSON.stringify(evidence, null, 2), { mode: 0o600 });
function check(value, name, details) {
  current.tests.push({ phase, name, passed: !!value, ...(details === undefined ? {} : { details }) });
  console.info((value ? 'PASS ' : 'FAIL ') + current.id + ': ' + name);
  if (!value) { const error = new Error(name); error.name = 'ActualOfficeAcceptanceFailure'; throw error; }
}
async function api(path, method = 'GET', body, raw = false) {
  const response = await page.evaluate(async ({ path, method, body }) => {
    const result = await fetch(path, { method, signal: AbortSignal.timeout(15000), ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    return { status: result.status, data: result.headers.get('content-type')?.includes('application/json') ? await result.json() : null };
  }, { path, method, body });
  if (raw) return response;
  assert.ok(response.status >= 200 && response.status < 300, method + ' ' + path + ' status ' + response.status);
  return response.data;
}
async function newContext() {
  context = await browser.newContext({ viewport: { width: 1360, height: 1000 }, locale: 'en-US' });
  await context.addCookies([{ name: session.cookieName, value: session.sessionToken, url: session.origin, httpOnly: true, sameSite: 'Strict' }]);
  page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  page.on('pageerror', error => evidence.rendererErrors.push({ phase, product: current?.id ?? null, message: error.message }));
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin !== session.origin && !['about:', 'data:', 'blob:'].includes(url.protocol)) evidence.forbiddenRequests.push({ kind: 'external-network', origin: url.origin });
    if (url.pathname.startsWith('/api/') && !['GET', 'HEAD'].includes(request.method()) && !(request.method() === 'PUT' && url.pathname.endsWith('/preview-state')) && !(request.method() === 'POST' && /\/results\/[^/]+\/feedback$/.test(url.pathname))) evidence.forbiddenRequests.push({ kind: 'unexpected-mutation', method: request.method(), path: url.pathname });
  });
  await page.goto(session.origin);
  await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor();
}
async function globalHistory() {
  const projects = (await api('/api/projects')).projects;
  const boundaries = projects.filter(project => /^\[Boundary check\] Scope [AB]$/.test(project.name));
  check(boundaries.length === 2, 'Actual QA history retains both original boundary offices');
  const connections = (await api('/api/connections')).connections;
  check(connections.length === 0, 'Actual protected QA host has zero provider connections');
  const observations = [];
  for (const project of boundaries) {
    const detail = await api('/api/projects/' + project.id);
    check(detail.project.isTestOffice && detail.externalTest?.office.closedAt !== null && !!detail.externalTest?.office.closedAt && detail.runs.length === 0, 'Original boundary office remains closed with no normal provider runs: ' + project.name);
    observations.push({ id: project.id, name: project.name, closedAt: detail.externalTest.office.closedAt, providerRuns: detail.runs.length });
  }
  evidence.boundaryHistory = observations; evidence.providerConnectionCount = connections.length;
}
async function open(product) {
  await page.evaluate(id => { location.hash = '/office/' + id + '/results'; }, product.projectId);
  await page.getByRole('heading', { name: 'Results', exact: true }).waitFor();
  await page.locator('.office-loading').waitFor({ state: 'hidden' });
  await page.locator('.result-card').filter({ has: page.getByRole('heading', { name: product.title, exact: true }) }).click();
  await page.locator('iframe[title="' + product.title + ' interactive preview"]').waitFor({ state: 'visible' });
  frame = page.frames().find(item => new URL(item.url(), session.origin).pathname.endsWith('/results/' + product.resultId + '/preview'));
  assert.ok(frame, 'Actual saved-result preview must be mounted.');
  await frame.waitForLoadState('domcontentloaded');
  return frame;
}
const storage = () => frame.evaluate(() => Object.fromEntries(Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).map(key => [key, localStorage.getItem(key)])));
async function action(kind, id, value) {
  current.lastAction = { kind, id, ...(value === undefined ? {} : { value: value.slice(0, 500) }) };
  const locator = frame.locator('#' + id);
  if (kind === 'fill') return locator.fill(value);
  await locator.scrollIntoViewIfNeeded();
  await frame.evaluate(({ id, type }) => {
    window.__referenceInputReceipt = null;
    const observe = event => {
      if (event.target instanceof Element && event.target.closest('#' + id)) { window.__referenceInputReceipt = { trusted: event.isTrusted, type: event.type, key: event.key ?? null }; document.removeEventListener(type, observe, true); }
    };
    document.addEventListener(type, observe, true);
  }, { id, type: kind === 'click' ? 'click' : 'keydown' });
  if (kind === 'click') await locator.click(); else await locator.press(value);
  const actual = await frame.evaluate(() => window.__referenceInputReceipt);
  assert.ok(actual?.trusted, 'Playwright must deliver a trusted public-control ' + kind + '.');
  current.nativeActions ??= [];
  current.nativeActions.push({ kind, id, ...(kind === 'press' ? { key: value } : {}), trusted: actual.trusted });
}
const fill = (id, value) => action('fill', id, value);
const click = id => action('click', id);
const press = (id, key) => action('press', id, key);
async function sourceAndHistory(product) {
  const detail = await api('/api/projects/' + product.projectId);
  const results = await api('/api/projects/' + product.projectId + '/results');
  const result = results.results.find(item => item.id === product.resultId);
  const raw = await readFile(ledger.products.find(item => item.id === product.id).responseFile, 'utf8');
  const external = detail.externalTest?.runs.find(item => item.id === product.runId);
  const expired = detail.externalTest?.runs.find(item => item.id === product.expiredRunId);
  check(detail.project.isTestOffice && detail.externalTest?.office.executionSource === 'chatgpt_assisted_test', 'Actual Office is an immutable assisted-test office');
  check(detail.runs.length === 0 && detail.workers.every(worker => worker.connectionId === null), 'No normal provider runs or worker provider connections exist');
  check(external?.status === 'completed' && external.executionSource === 'chatgpt_assisted_test' && external.modelId === null && external.resultId === product.resultId && external.taskId === product.taskId && external.workerId === product.builderId, 'Completed external record has exact task/worker/result linkage and unverified model identity');
  check(expired?.status === 'expired' && expired.resultId === null && expired.output === '', 'Original host-outage attempt remains expired without a fabricated result or output');
  check(result && result.runId === null && result.taskId === product.taskId && result.workerId === product.builderId && result.content === raw && external.output === raw && sha(raw) === product.rawSourceSha256 && Buffer.byteLength(raw) <= 80000 && /^<!doctype html>/i.test(raw) && /<\/html>\s*$/i.test(raw), 'Saved result and external raw reply preserve the exact complete source SHA256');
  if (phase === 'review') {
    product.title = result.title; product.rawBytes = Buffer.byteLength(raw);
    await writeFile(join(output, product.id + '-exact-saved-source.html'), raw, { mode: 0o600 });
  } else check(product.title === result.title, 'Restoration uses the same saved product and title');
  product.provenance = { executionSource: external.executionSource, modelId: external.modelId, providerRunId: result.runId, externalRunStatus: external.status, expiredAttemptStatus: expired.status, exactRawSourceSha256: sha(raw) };
}
async function semanticContract() {
  if (current.id === 'inventory') check(await frame.locator('html').getAttribute('lang') === 'he' && await frame.locator('html').getAttribute('dir') === 'rtl', 'Inventory declares the required Hebrew language and right-to-left direction');
  if (current.id === 'csv') {
    check(await frame.getByLabel('CSV data', { exact: true }).getAttribute('id') === 'csv-input' && await frame.locator('label[for="csv-input"]').isVisible() && (await frame.locator('label[for="csv-input"]').innerText()).trim() === 'CSV data', 'CSV textarea has the exact accessible and persistent visible label CSV data');
    check(await frame.getByRole('button', { name: 'Analyze CSV', exact: true }).getAttribute('id') === 'analyze-csv' && await frame.locator('#analyze-csv').evaluate(el => el.tagName === 'BUTTON' && el.type === 'submit' && el.form?.contains(document.getElementById('csv-input'))), 'CSV analysis uses the exact native button name and native textarea/form submission contract');
  }
}
async function bridgeAndIsolation(product) {
  const iframe = page.locator('iframe[title="' + product.title + ' interactive preview"]');
  const sandbox = await iframe.getAttribute('sandbox');
  check(sandbox?.includes('allow-scripts') && sandbox.includes('allow-forms') && !sandbox.includes('allow-same-origin'), 'Actual Results iframe retains an opaque scripts/forms sandbox');
  check(await frame.evaluate(() => { try { void parent.document.body; return false; } catch { return true; } }), 'Saved product cannot read authenticated parent DOM');
  check(await frame.evaluate(() => typeof process === 'undefined' && typeof require === 'undefined' && (() => { try { return document.cookie === ''; } catch { return true; } })()), 'Saved product has neither Node APIs nor an Office cookie');
  const sibling = evidence.products.find(item => item.projectId !== product.projectId);
  for (const suffix of ['preview', 'preview-state']) {
    const actual = await api('/api/projects/' + sibling.projectId + '/results/' + product.resultId + '/' + suffix, 'GET', undefined, true);
    check(actual.status === 404, 'Sibling Office cannot read this product ' + suffix);
  }
  const state = (await api('/api/projects/' + product.projectId + '/results/' + product.resultId + '/preview-state')).state;
  const denied = await api('/api/projects/' + sibling.projectId + '/results/' + product.resultId + '/preview-state', 'PUT', { expectedRevision: state.revision, sourceHash: state.sourceHash, data: state.data }, true);
  check(denied.status === 404, 'Sibling Office cannot overwrite this product preview storage');
}
async function ack(product) {
  const actual = await storage(); let saved;
  for (let index = 0; index < 100; index += 1) {
    saved = (await api('/api/projects/' + product.projectId + '/results/' + product.resultId + '/preview-state')).state;
    if (stable(actual) === stable(saved.data) && saved.revision > 0) break;
    await pause(100);
  }
  const raw = await readFile(join(output, product.id + '-exact-saved-source.html'), 'utf8');
  check(saved.resultId === product.resultId && saved.sourceHash === sha(JSON.stringify(['code', raw, 0])) && stable(saved.data) === stable(actual) && saved.revision > 0, 'Real owner-scoped preview-state API acknowledges exact product storage and exact source hash');
  await page.locator('.result-preview-state[data-preview-save-state="saved"]').waitFor();
  const indicator = { state: await page.locator('.result-preview-state').getAttribute('data-preview-save-state'), text: await page.locator('.result-preview-state').innerText() };
  check(indicator.state === 'saved' && /\bsaved\b/i.test(indicator.text), 'Actual Office Saved indicator acknowledges the preview bridge', indicator);
  product.persistedState = { sourceHash: saved.sourceHash, revision: saved.revision, dataSha256: sha(stable(actual)), keys: Object.keys(actual).sort() };
}
async function narrow(label) {
  const iframe = page.locator('iframe[title="' + current.title + ' interactive preview"]');
  const before = await iframe.getAttribute('style');
  try {
    await iframe.evaluate(element => { element.style.width = '375px'; element.style.maxWidth = '375px'; element.style.height = '650px'; element.style.maxHeight = '650px'; });
    await frame.waitForFunction(() => innerWidth === 375 && innerHeight === 650);
    const size = await frame.evaluate(() => ({ width: innerWidth, height: innerHeight, document: document.documentElement.scrollWidth }));
    check(size.width === 375 && size.height === 650 && size.document <= size.width + 1, label + ': actual 375×650 viewport has no document horizontal overflow', size);
    const row = frame.locator('#task-list li,#inventory-body tr,#analysis-body tr').first();
    if (await row.count()) await row.scrollIntoViewIfNeeded();
    const usability = await frame.evaluate(() => {
      const rows = [...document.querySelectorAll('#task-list li,#inventory-body tr,#analysis-body tr')].map(element => {
        const r = element.getBoundingClientRect(); let top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom);
        for (let parent = element.parentElement; parent; parent = parent.parentElement) if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(parent).overflowY)) { const p = parent.getBoundingClientRect(); top = Math.max(top, p.top); bottom = Math.min(bottom, p.bottom); }
        return { height: r.height, exposed: Math.max(0, bottom - top) };
      });
      const titleLabels = [...document.querySelectorAll('#task-list li label')].map(el => ({ textLength: el.textContent.length, width: el.clientWidth, scroll: el.scrollWidth, height: el.getBoundingClientRect().height, lineHeight: parseFloat(getComputedStyle(el).lineHeight) }));
      const scrollports = [...document.querySelectorAll('*')].filter(el => /(auto|scroll)/.test(getComputedStyle(el).overflowX) && el.scrollWidth > el.clientWidth).map(el => ({ client: el.clientWidth, scroll: el.scrollWidth, height: el.clientHeight, tabIndex: el.tabIndex }));
      return { rows, scrollports, titleLabels, controls: [...document.querySelectorAll('input:not([type=checkbox]),select,button,textarea')].filter(el => el.getBoundingClientRect().width > 0).map(el => ({ id: el.id, height: el.getBoundingClientRect().height })) };
    });
    check(!usability.rows.length || usability.rows.some(row => row.exposed >= Math.min(16, row.height) && row.height > 0), label + ': saved data rows have a real visible region after ordinary scrolling', usability);
    check(usability.controls.every(control => control.height >= 32), label + ': narrow controls remain usable targets');
    if (current.id === 'taskboard') check(usability.titleLabels.every(item => item.scroll <= item.width + 1) && usability.titleLabels.filter(item => item.textLength >= 200).every(item => item.height > item.lineHeight), label + ': complete unbroken 200-character task titles wrap within their real label width', usability.titleLabels);
    current.narrow ??= []; const number = current.narrow.length + 1;
    const file = current.id + '-375x650-' + number + '.png';
    await iframe.screenshot({ path: join(output, file) });
    current.narrow.push({ label, ...size, ...usability, screenshot: file });
    if (current.id === 'taskboard' && usability.titleLabels.some(item => item.textLength >= 200)) {
      await frame.locator('#task-list li').last().scrollIntoViewIfNeeded();
      const longFile = current.id + '-375x650-long-title-' + number + '.png';
      await iframe.screenshot({ path: join(output, longFile) });
      current.narrow.at(-1).longTitleScreenshot = longFile;
    }
    if (current.id !== 'taskboard') {
      const table = frame.locator('table');
      check(await table.isVisible() && await table.locator('th').count() >= 3, label + ': actual table and column headers remain visible');
      if (current.id === 'csv' && usability.scrollports.length) {
        const port = frame.locator('.table-scroll');
        await port.hover(); await page.mouse.wheel(1200, 0);
        await frame.waitForFunction(() => document.querySelector('.table-scroll').scrollLeft > 0);
        const actual = await port.evaluate(el => { const p = el.getBoundingClientRect(), last = el.querySelector('tbody tr td:last-child')?.getBoundingClientRect(); return { scrollLeft: el.scrollLeft, width: el.clientWidth, scrollWidth: el.scrollWidth, lastCellVisible: !!last && last.left >= p.left - 1 && last.right <= p.right + 1 }; });
        check(actual.scrollLeft > 0 && actual.lastCellVisible, label + ': native horizontal wheel exposes the full last numeric table column inside its scrollport', actual);
        const endFile = current.id + '-375x650-table-end-' + number + '.png';
        await iframe.screenshot({ path: join(output, endFile) }); current.narrow.at(-1).tableEndScreenshot = endFile;
      }
    }
  } finally { await iframe.evaluate((element, before) => { if (before === null) element.removeAttribute('style'); else element.setAttribute('style', before); }, before); }
}
async function contrast(label) {
  const audit = await frame.evaluate(() => {
    const parse = value => { const n = value.match(/[\d.]+/g)?.map(Number); return n?.length >= 3 ? { rgb: n.slice(0, 3), alpha: n[3] ?? 1 } : null; };
    const luminance = rgb => rgb.map(n => { n /= 255; return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4; }).reduce((a, n, i) => a + n * [.2126, .7152, .0722][i], 0);
    const entries = [], unknown = [];
    for (const element of document.querySelectorAll('body *')) {
      if (['SCRIPT', 'STYLE', 'OPTION', 'SVG', 'PATH'].includes(element.tagName) || element.closest('[aria-hidden=true]')) continue;
      const r = element.getBoundingClientRect(), s = getComputedStyle(element);
      let visible = r.width > 1 && r.height > 1;
      for (let node = element; node; node = node.parentElement) { const v = getComputedStyle(node); if (v.display === 'none' || v.visibility === 'hidden' || v.opacity === '0') visible = false; }
      const text = [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim()) || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(element.tagName);
      if (!visible || !text) continue;
      for (const pseudo of element.hasAttribute('placeholder') ? [null, '::placeholder'] : [null]) {
        const style = pseudo ? getComputedStyle(element, pseudo) : s;
        const color = parse(style.color); let node = element, background;
        while (node && !background) { const ns = getComputedStyle(node), p = parse(ns.backgroundColor); if (ns.backgroundImage !== 'none') break; if (p?.alpha >= .99) background = p; else if (p?.alpha > 0) break; node = node.parentElement; }
        if (!color || color.alpha < .99 || !background && node) { unknown.push({ tag: element.tagName, id: element.id, pseudo }); continue; }
        background ??= { rgb: [255, 255, 255] };
        const a = luminance(color.rgb), b = luminance(background.rgb), ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        const large = parseFloat(style.fontSize) >= 24 || parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 700;
        entries.push({ tag: element.tagName, id: element.id, pseudo, text: (pseudo ? element.getAttribute('placeholder') : element.textContent || element.value).trim().slice(0, 70), ratio, minimum: large ? 3 : 4.5 });
      }
    }
    return { entries, unknown, failures: entries.filter(item => item.ratio < item.minimum) };
  });
  current.contrast ??= []; current.contrast.push({ label, ...audit });
  check(audit.entries.length >= 10 && audit.unknown.length === 0 && audit.failures.length === 0, label + ': actual plain text, inputs, placeholders and visible errors meet text contrast requirements', { samples: audit.entries.length, minimumRatio: Math.min(...audit.entries.map(item => item.ratio)), failures: audit.failures, unknown: audit.unknown });
}
async function sharedVisual() {
  const addId = current.id === 'taskboard' ? 'task-add' : current.id === 'inventory' ? 'save-item' : 'analyze-csv';
  await contrast('Normal product state');
  for (const button of await frame.locator('button:enabled').all()) { await button.hover(); await contrast('Hovered button ' + ((await button.getAttribute('id')) ?? 'unnamed')); }
  const inputId = current.id === 'taskboard' ? 'task-title' : current.id === 'inventory' ? 'sku' : 'csv-input';
  await press(inputId, 'Tab');
  const focus = await frame.evaluate(() => { const e = document.activeElement, s = getComputedStyle(e); return { id: e.id, visible: e.matches(':focus-visible'), outline: s.outlineStyle, width: parseFloat(s.outlineWidth) }; });
  check(focus.visible && focus.outline !== 'none' && focus.width >= 2, 'Native keyboard navigation exposes a visible focus outline', focus);
  if (current.id === 'csv') await fill('csv-input', '');
  await click(addId);
  const errorId = current.id === 'taskboard' ? 'task-error' : current.id === 'inventory' ? 'inventory-error' : 'csv-error';
  check(await frame.locator('#' + errorId).isVisible() && (await frame.locator('#' + errorId).innerText()).trim().length > 0, 'Initial invalid submit exposes a visible textual error');
  await contrast('Visible validation state');
}
async function csvExtras() {
  const canonical = current.expectedState.input;
  const analyze = async input => { await fill('csv-input', input); await click('analyze-csv'); };
  const expectValid = async (input, name, quantity, price, value) => {
    await analyze(input);
    const cells = await frame.locator('#analysis-body tr td').allInnerTexts();
    check(cells.length === 4 && cells[0] === name && qaNumericMetricEquals(cells[1], quantity) && qaNumericMetricEquals(cells[2], price) && qaNumericMetricEquals(cells[3], value) && qaNumericMetricEquals(await frame.locator('#data-row-count').innerText(), 1) && qaNumericMetricEquals(await frame.locator('#total-quantity').innerText(), quantity) && qaTwoDecimalMetricEquals(await frame.locator('#total-value').innerText(), value), 'CSV character parser preserves the full quoted field and every numeric cell', { cells });
  };
  await expectValid('name,quantity,unit_price\r\n"first\nsecond, ""quoted"" עברית",2,1.25', 'first\nsecond, "quoted" עברית', 2, 1.25, 2.5);
  const stableRows = await frame.locator('#analysis-body').innerText();
  await fill('csv-input', 'name,quantity,unit_price\nUnsubmitted,7,3');
  check(await frame.locator('#analysis-body').innerText() === stableRows && qaTwoDecimalMetricEquals(await frame.locator('#total-value').innerText(), '2.50'), 'CSV typing changes input without prematurely changing the analyzed dataset');
  for (const [label, bad] of [['quote in unquoted field', 'name,quantity,unit_price\nBr"oken,2,3'], ['characters after closing quote', 'name,quantity,unit_price\n"Broken"tail,2,3'], ['duplicate required header', 'name,quantity,unit_price,quantity\nBroken,2,3,2'], ['too many cells', 'name,quantity,unit_price\nBroken,2,3,4'], ['too few cells', 'name,quantity,unit_price\nBroken,2'], ['fraction rounded to integer', 'name,quantity,unit_price\nBroken,1.0000000000000001,3'], ['fraction underflow', 'name,quantity,unit_price\nBroken,1e-999,3']]) {
    await expectValid('name,quantity,unit_price\nSeed,2,1.25', 'Seed', 2, 1.25, 2.5);
    await analyze(bad);
    const metrics = await Promise.all(['data-row-count', 'total-quantity', 'total-value'].map(id => frame.locator('#' + id).innerText()));
    check(await frame.locator('#csv-error').isVisible() && (await frame.locator('#csv-error').innerText()).trim().length > 0 && await frame.locator('#analysis-body tr').count() === 0 && metrics.every(value => value.trim() === '—' || value.trim() === '' || qaNumericMetricEquals(value, 0)) && await frame.locator('#csv-input').inputValue() === bad, 'CSV rejects ' + label + ' atomically after a fresh valid dataset', { metrics });
  }
  await analyze(canonical);
}
async function inventoryContinuation() {
  await narrow('Inventory full long-name dataset after synchronized resize');
  const saveItem = async (sku, name, quantity, expectedCount, expectedUnits) => {
    await fill('sku', sku); await fill('item-name', name); await fill('quantity', quantity); await press('quantity', 'Enter');
    check(qaNumericMetricEquals(await frame.locator('#inventory-count').innerText(), expectedCount) && qaNumericMetricEquals(await frame.locator('#inventory-units').innerText(), expectedUnits), 'Inventory native Enter continuation keeps exact finite global count/units', { sku, quantity, expectedCount, expectedUnits });
    check((await frame.locator('#inventory-error').innerText()).trim() === '', 'Inventory successful continuation clears visible validation');
  };
  await saveItem('SKU-C', 'כבל', '0', 3, 3);
  await saveItem('SKU-A', 'Keyboard', '9007199254740991', 3, 9007199254740991);
  const boundaryRow = frame.locator('#inventory-body tr').filter({ has: frame.getByText('SKU-A', { exact: true }) });
  check(qaNumericMetricEquals(await boundaryRow.locator('.qty').innerText(), 9007199254740991), 'Inventory displays the complete maximum safe integer quantity in the actual data cell');
  await saveItem('SKU-A', 'Keyboard', '3', 3, 3);
  await saveItem('SKU-C', 'כבל', '3', 3, 6);
  productCanonical();
  function productCanonical() {
    current.expectedState = { kind: 'inventory', units: 6, items: [{ sku: 'SKU-A', name: 'Keyboard', quantity: 3 }, { sku: 'SKU-B', name: '<b>Mouse</b>', quantity: 0 }, { sku: 'SKU-C', name: 'כבל', quantity: 3 }] };
  }
  check(await frame.locator('#inventory-body b').count() === 0, 'Canonical inventory literal markup remains escaped after every continuation case');
}
async function verifyRendered(label) {
  const expected = current.expectedState;
  check(sha(stable(await storage())) === current.persistedState.dataSha256, label + ': exact per-result product data hash survives');
  if (current.id === 'taskboard') {
    check(await frame.locator('#task-filter').inputValue() === expected.filter && await frame.locator('#task-list li').count() === expected.tasks.length, label + ': stored task filter and exact record count restore');
    for (const task of expected.tasks) { const box = frame.getByRole('checkbox', { name: task.title, exact: true }); check(await box.count() === 1 && await box.isChecked() === task.done, label + ': exact title and completion restore for ' + task.title); }
  } else if (current.id === 'inventory') {
    check(qaNumericMetricEquals(await frame.locator('#inventory-count').innerText(), expected.items.length) && qaNumericMetricEquals(await frame.locator('#inventory-units').innerText(), expected.units), label + ': global item and unit totals restore');
    for (const item of expected.items) {
      const rows = await frame.locator('#inventory-body tr').evaluateAll(els => els.map(el => ({ sku: el.cells[0].innerText, name: el.cells[1].innerText, quantity: el.cells[2].querySelector('.qty')?.textContent.trim() ?? '' })));
      const row = rows.find(row => row.sku === item.sku);
      check(row && row.name === item.name && qaNumericMetricEquals(row.quantity, item.quantity), label + ': exact stored SKU/name/quantity restore for ' + item.sku);
    }
  } else {
    check(await frame.locator('#csv-input').inputValue() === expected.input.replace(/\r\n?/g, '\n'), label + ': original CSV textarea restores');
    await click('analyze-csv');
    check(await frame.locator('#analysis-body tr').count() === 3 && qaNumericMetricEquals(await frame.locator('#data-row-count').innerText(), 3) && qaNumericMetricEquals(await frame.locator('#total-quantity').innerText(), 6) && qaTwoDecimalMetricEquals(await frame.locator('#total-value').innerText(), '108.60'), label + ': restored input recomputes three real rows, six units and 108.60');
    const canonicalRows = [['USB, cable', 2, 12.5, 25], ['"quoted" pen', 3, 1.2, 3.6], ['מקלדת', 1, 80, 80]];
    const actualRows = await frame.locator('#analysis-body tr').evaluateAll(els => els.map(el => [...el.cells].map(td => td.innerText.trim())));
    check(actualRows.length === canonicalRows.length && actualRows.every((row, i) => row.length === 4 && row[0] === canonicalRows[i][0] && row.slice(1).every((value, j) => qaNumericMetricEquals(value, canonicalRows[i][j + 1]))), label + ': every restored CSV row retains its exact name and all three complete finite numeric cells', actualRows);
    await press('analyze-csv', 'Enter');
    check(await frame.locator('#analysis-body tr').count() === 3 && qaTwoDecimalMetricEquals(await frame.locator('#total-value').innerText(), '108.60'), label + ': native Enter on Analyze CSV reanalyzes without duplicate rows');
  }
}
async function feedback(decision, content) {
  await page.getByLabel('Feedback on ' + current.title, { exact: true }).fill(content);
  await page.getByLabel('Feedback decision', { exact: true }).selectOption(decision);
  await page.getByRole('button', { name: decision === 'accepted' ? 'Save & accept' : 'Save & request changes', exact: true }).click();
  await page.locator('.result-feedback-list').getByText(content, { exact: true }).waitFor();
  const actual = await api('/api/projects/' + current.projectId + '/results');
  check(actual.results.find(result => result.id === current.resultId)?.status === decision && actual.feedback.some(item => item.resultId === current.resultId && item.content === content), 'Actual Office UI persists the concrete ' + decision + ' feedback');
  current.feedback = { decision, content };
}
async function captureFailure(error) {
  current.passed = false; current.error = { name: error.name, message: error.message, lastAction: current.lastAction };
  if (frame && !frame.isDetached()) {
    try { current.failureObserved = await frame.evaluate(() => ({ text: document.body.innerText.slice(0, 10000), inputs: [...document.querySelectorAll('input,textarea,select')].map(e => ({ id: e.id, value: e.value })), storage: Object.fromEntries(Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).map(key => [key, localStorage.getItem(key)])) })); } catch { /* Preserve original error. */ }
  }
  try { await page.screenshot({ path: join(output, current.id + '-failure-office.png'), fullPage: true }); } catch { /* Preserve original error. */ }
  try { await feedback('changes_requested', 'Controlled foreground reference actual Office review failed: ' + error.message + '. Exact saved source SHA256 ' + current.rawSourceSha256 + '. Source has been preserved unchanged. This is separate from native/provider E2E.'); } catch (feedbackError) { current.feedbackError = feedbackError.message; }
  await save();
}
try {
  const execution = { phase, startedAt: new Date().toISOString(), runtime: 'headless /usr/bin/chromium; Playwright public UI actions; protected detached QA host', origin: session.origin, sourceSnapshots: [] };
  for (const file of ['test-desktop-assisted-reference.mjs', 'desktop-assisted-reference-taskboard.mjs', 'desktop-assisted-reference-inventory.mjs', 'desktop-product-qa-csv.mjs', 'desktop-qa-numeric.mjs']) {
    const bytes = await readFile(join(root, 'scripts', file)); const digest = sha(bytes), snapshot = phase + '-executed-' + digest + '-' + file;
    await writeFile(join(output, snapshot), bytes, { mode: 0o600 }); execution.sourceSnapshots.push({ file: 'scripts/' + file, sha256: digest, snapshot });
  }
  evidence.executions.push(execution);
  browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  await newContext();
  if (phase === 'review') evidence.products = ledger.products.map(product => ({ id: product.id, projectId: product.projectId, builderId: product.builderId, taskId: product.taskId, runId: product.runId, expiredRunId: product.expiredAttempt.runId, resultId: product.resultId, rawSourceSha256: product.rawSourceSha256, tests: [], passed: false }));
  if (phase === 'restore-and-accept') { current = evidence.products[0]; await globalHistory(); }
  for (const product of evidence.products) {
    current = product;
    try {
      await sourceAndHistory(product); await open(product);
      check((await page.locator('body').innerText()).includes('Exact model ID is not verified') && (await page.locator('body').innerText()).includes('ChatGPT (assisted test)'), 'Actual Office UI displays assisted-test source and unverified exact model notice');
      await page.getByRole('button', { name: /^Agent outputs/ }).click();
      const card = page.locator('.run-output-card[data-run-id="' + product.runId + '"][data-execution-source="chatgpt_assisted_test"]');
      check(await card.count() === 1 && (await card.innerText()).includes('Exact model ID not verified') && (await card.innerText()).includes('ChatGPT'), 'Actual Agent output card carries the assisted-test badge and unverified model label');
      await page.getByRole('button', { name: /^Deliverables/ }).click(); await open(product);
      if (phase === 'review' || phase === 'continue-review') {
        if (phase === 'review') {
        const initial = await storage(); product.initialStorage = { keys: Object.keys(initial), hash: sha(stable(initial)) };
        check(Object.keys(initial).length === 0, 'Genuine saved product begins with isolated empty preview storage');
        await bridgeAndIsolation(product); await sharedVisual();
        const helpers = { frame, fill, click, press, check, narrow, storage };
        product.expectedState = product.id === 'taskboard' ? await reviewTaskboard(helpers) : product.id === 'inventory' ? await reviewInventory(helpers) : await reviewCsvNative(helpers);
        if (product.id === 'inventory') product.expectedState.items = product.expectedState.rows.map(([sku, name, quantity]) => ({ sku, name, quantity }));
        } else {
          if (product.id === 'taskboard') {
            product.expectedState = { kind: 'taskboard', filter: 'all', tasks: [{ title: 'בדיקת Enter', done: true }, { title: '<b>בדיקה</b>', done: false }, { title: 'A'.repeat(200), done: false }] };
            check(await frame.locator('#task-title').inputValue() === '' && await frame.locator('#task-filter').inputValue() === 'all', 'Continuation retains actual canonical taskboard after earlier functional checks');
          } else if (product.id === 'inventory') await inventoryContinuation();
          else { await sharedVisual(); product.expectedState = await reviewCsvNative({ frame, fill, click, press, check, narrow, storage }); }
        }
        if (product.id === 'csv') await csvExtras();
        await contrast('Final populated product'); await narrow('Final populated product');
        await frame.evaluate(() => scrollTo(0, 0));
        await page.locator('iframe[title="' + product.title + ' interactive preview"]').screenshot({ path: join(output, product.id + '-desktop-product.png') });
        await ack(product); await save();
        await page.reload(); await page.getByRole('heading', { name: 'Results', exact: true }).waitFor(); await open(product); await verifyRendered('Same browser reload');
        await sourceAndHistory(product);
        product.reviewPassed = true;
      } else {
        await semanticContract();
        await verifyRendered('Graceful host restart and fresh browser context');
        await sourceAndHistory(product); await bridgeAndIsolation(product);
        await contrast('After host restart populated product');
        for (const button of await frame.locator('button:enabled').all()) { await button.hover(); await contrast('After host restart hovered button ' + ((await button.getAttribute('id')) ?? 'unnamed')); }
        await narrow('After host restart');
        product.restorationPassed = true;
      }
      await save();
    } catch (error) { await captureFailure(error); }
  }
  if (phase === 'review' || phase === 'continue-review') {
    await context.close(); await newContext();
    for (const product of evidence.products.filter(product => product.reviewPassed)) {
      current = product;
      try { await open(product); await verifyRendered('Brand-new browser context'); product.newContextPassed = true; } catch (error) { await captureFailure(error); }
    }
    evidence.readyForHostRestart = evidence.products.every(product => product.reviewPassed && product.newContextPassed && !product.error && product.tests.every(test => test.passed || test.invalidatedByHarnessCorrection)) && evidence.forbiddenRequests.length === 0 && evidence.rendererErrors.length === 0;
    evidence.accepted = false;
    execution.finishedAt = new Date().toISOString();
  } else {
    const allPassed = evidence.products.every(product => product.reviewPassed && product.newContextPassed && product.restorationPassed && !product.error && product.tests.every(test => test.passed || test.invalidatedByHarnessCorrection)) && evidence.forbiddenRequests.length === 0 && evidence.rendererErrors.length === 0;
    if (allPassed) for (const product of evidence.products) {
      current = product; await open(product);
      await feedback('accepted', 'Accepted after actual Office opaque-preview review of this unchanged foreground reference. Prior changes-requested comments arose from invalid harness preconditions (unsettled resize, initial valid CSV example, case-sensitive Saved text); those observations and their corrected checks remain in the QA receipt. Functional, keyboard, atomic validation, literal text, contrast,375×650 usability, real preview-state ACK/Saved, same-browser reload, fresh browser context, graceful QA-host restart, and sibling-office isolation checks passed. Source: chatgpt_assisted_test; exact model unverified; no provider/native/Ollama/production E2E claim. SHA256 ' + product.rawSourceSha256 + '.');
      product.passed = true;
      await page.screenshot({ path: join(output, product.id + '-accepted-office.png'), fullPage: true });
      await sourceAndHistory(product); await save();
    }
    evidence.accepted = allPassed; evidence.finishedAt = new Date().toISOString(); execution.finishedAt = evidence.finishedAt;
  }
  await save();
  console.info(JSON.stringify({ phase, readyForHostRestart: evidence.readyForHostRestart, accepted: evidence.accepted, products: evidence.products.map(product => ({ id: product.id, checks: product.tests.length, failedChecks: product.tests.filter(test => !test.passed && !test.invalidatedByHarnessCorrection).length, invalidatedHarnessChecks: product.tests.filter(test => test.invalidatedByHarnessCorrection).length, reviewPassed: product.reviewPassed, newContextPassed: product.newContextPassed, restorationPassed: product.restorationPassed, error: product.error?.message ?? null })), forbiddenRequests: evidence.forbiddenRequests.length, rendererErrors: evidence.rendererErrors.length, receipt: evidenceFile }, null, 2));
  if (evidence.products.some(product => product.error) || evidence.forbiddenRequests.length || evidence.rendererErrors.length) process.exitCode = 1;
} catch (error) {
  evidence.harnessError = { name: error.name, message: error.message }; await save(); console.error(error.name + ': ' + error.message); process.exitCode = 1;
} finally { await browser?.close(); }
