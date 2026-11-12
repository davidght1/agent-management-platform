import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { _electron } from 'playwright-core';
import { focusDesktopQaPreview, focusDesktopQaWindow } from './desktop-qa-focus.mjs';
import { qaNumericMetricEquals } from './desktop-qa-numeric.mjs';

// Generation uses explicitly approved tasks in this harness's own QA profile;
// revisions use explicit owner-requested chats with no fabricated task approval.
// No manufactured provider output or hand-edited generated HTML is used.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const model = process.env.AMP_DESKTOP_TEST_MODEL ?? '';
const csvModel = process.env.AMP_DESKTOP_TEST_CSV_MODEL ?? model;
const refinerModel = process.env.AMP_DESKTOP_TEST_REFINER_MODEL ?? '';
const refinerUpgradeModel = process.env.AMP_DESKTOP_TEST_REFINER_UPGRADE_MODEL ?? '';
const freshModel = process.env.AMP_DESKTOP_TEST_FRESH_MODEL ?? '';
const targetedTaskboard = process.env.AMP_DESKTOP_TEST_TASKBOARD_CORRECTION === '1';
const finishProducts = new Set((process.env.AMP_DESKTOP_TEST_FINISH_PRODUCTS ?? '').split(',').filter(Boolean));
assert.ok([...finishProducts].every(id => ['taskboard', 'inventory', 'csv'].includes(id)), 'Measured final corrections must name actual reviewed products.');
const finishSourceVersion = Number(process.env.AMP_DESKTOP_TEST_FINISH_SOURCE_VERSION ?? 6);
assert.ok([6, 7].includes(finishSourceVersion), 'Only the specifically reviewed source-version corrections are enabled.');
const productCorrections = new Set((process.env.AMP_DESKTOP_TEST_PRODUCT_CORRECTIONS ?? '').split(',').filter(Boolean));
const finalCorrections = new Set((process.env.AMP_DESKTOP_TEST_FINAL_CORRECTIONS ?? '').split(',').filter(Boolean));
assert.ok([...finalCorrections].every(id => ['taskboard', 'inventory', 'csv'].includes(id)), 'Final correction selection must name an actual reviewed product.');
assert.ok([...productCorrections].every(id => ['inventory', 'csv'].includes(id)), 'Only the explicitly reviewed Inventory/CSV corrections are allowed here.');
const requestedFresh = new Set((process.env.AMP_DESKTOP_TEST_PRODUCTS_FRESH ?? '').split(',').map(value => value.trim()).filter(Boolean));
const initialProductModel = product => product.id === 'csv' ? csvModel : model;
const productModel = product => product.model ?? initialProductModel(product);
const stage = process.env.AMP_DESKTOP_TEST_PRODUCTS_STAGE ?? 'review';
const preserveTerminalOnly = process.env.AMP_DESKTOP_TEST_PRESERVE_TERMINAL_INTERRUPTED === '1';
const recoverCsvTimeout = process.env.AMP_DESKTOP_TEST_CSV_TIMEOUT_RECOVERY === '1';
const output = process.env.AMP_DESKTOP_TEST_OUTPUT ? resolve(process.env.AMP_DESKTOP_TEST_OUTPUT) : await mkdtemp(join(tmpdir(), 'agent-office-products-'));
// Outlast the provider's normal 20-minute job limit so the harness cannot open
// an exit confirmation and freeze an otherwise progressing generation first.
const timeout = Number(process.env.AMP_DESKTOP_TEST_INFERENCE_TIMEOUT_MS ?? 1260000);
assert.ok(Number.isInteger(timeout) && timeout >= 60000 && timeout <= 1800000);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const sleep = ms => new Promise(done => setTimeout(done, ms));
const execFileAsync = promisify(execFile);
const commonBrief = [
  'Return ONLY one complete standalone HTML document, beginning <!doctype html> and ending </html>. No Markdown, explanation, imports, external resources or network requests.',
  'The whole document must be below 12000 characters. Use compact inline CSS and JavaScript, readable spacing, a polished purple/white design, clear states and accessible labels/focus styles.',
  'It must work inside a 375px wide preview without document horizontal overflow. A contained table scrollport is allowed.',
  'The public IDs below are the interface contract. Implement the behaviors; do not merely render example data or hard-code test totals.',
  'Use ordinary localStorage.getItem/setItem with JSON for persistence where requested; the Office preview provides isolated per-result storage. The exported standalone HTML should also work in a normal browser.',
  'Treat all user text as text. Do not use user strings as HTML. Native buttons, labels and keyboard form submission are required.',
  'You cannot run browser or machine tools in this local model adapter. Do not claim that you tested, executed or deployed anything.',
].join('\n');
const specs = [
  {
    id: 'taskboard', name: 'Hebrew task board', office: 'PRODUCT QA — HEBREW TASK BOARD',
    brief: [
      'Build a useful Hebrew task board. Set html lang="he" dir="rtl". Begin with no tasks.',
      'Use a form with input id="task-title" labelled "משימה חדשה", button id="task-add" text "הוספה", select id="task-filter" labelled "סינון" with values all/open/done, ul id="task-list", and visible validation area id="task-error".',
      'Add by button or Enter. Trim titles; reject whitespace-only input with a visible error and no added row. Every saved task is one li with its title as text and a native checkbox whose accessible label is that exact task title.',
      'Checking a task completes it. All shows every task, Open only unchecked, Done only checked. Preserve tasks and completion states with localStorage across reloads.',
      'A title containing <b>בדיקה</b> must render literally, not create markup. Empty state and completed state must be clear.',
    ].join('\n'),
  },
  {
    id: 'inventory', name: 'Inventory manager', office: 'PRODUCT QA — INVENTORY',
    brief: [
      'Build a useful small Hebrew inventory manager, html lang="he" dir="rtl", starting with no items.',
      'Use labelled inputs id="sku" ("מק״ט"), id="item-name" ("שם פריט"), and id="quantity" ("כמות"); button id="save-item" text "שמור פריט"; search input id="inventory-search" labelled "חיפוש מלאי"; error area id="inventory-error".',
      'A table must have tbody id="inventory-body"; each visible item is a tr with cells in order SKU, name, quantity. Numeric-only metric id="inventory-count" is total distinct stored items; id="inventory-units" is sum of quantities for all stored items regardless of search.',
      'Save adds or updates by unique trimmed SKU. Reject blank SKU or name and blank, negative, fractional or nonnumeric quantities without changing saved data. Zero quantity is valid and is visibly marked as zero stock.',
      'Search is case-insensitive over SKU and name; clearing search restores rows. Updating an existing SKU never adds a duplicate. Preserve every item and quantity with localStorage across reloads.',
      'Names with markup characters must remain literal text. Provide keyboard form submission, no document horizontal overflow on narrow screens, and readable empty/validation states.',
    ].join('\n'),
  },
  {
    id: 'csv', name: 'CSV analysis dashboard', office: 'PRODUCT QA — CSV ANALYSIS',
    brief: [
      'Build a useful CSV analysis dashboard for columns name,quantity,unit_price. This app must parse user input rather than hard-code examples.',
      'Use textarea id="csv-input" labelled "CSV data"; button id="analyze-csv" text "Analyze CSV"; visible error area id="csv-error"; numeric-only metrics id="data-row-count", id="total-quantity", and id="total-value" (two decimal places); table tbody id="analysis-body".',
      'Parse CRLF/LF CSV, comma separators, quoted fields containing commas, doubled escaped quotes, Hebrew text and optional trailing blank lines. Display one tr per data row with name, quantity, unit price and line value. Compute total row count, total quantity and sum(quantity*unit_price).',
      'Required headers are name,quantity,unit_price. Reject missing headers, unclosed quotes, blank/nonnumeric/nonfinite/negative quantities or prices; quantity must be an integer. Show a visible useful error, preserve the input, and clear old successful table/totals (or show —) after invalid analysis. Do not show stale or partial successful totals.',
      'Reanalyzing must not duplicate rows. Header-only input is a valid empty dataset: zero rows, zero units, 0.00 value. Zero quantity and price are valid.',
      'Persist the input with localStorage; after reload restore input and allow Analyze again. Accessible labels and keyboard-friendly controls, escaped text cells and a narrow-screen table scrollport are required.',
    ].join('\n'),
  },
];
if (requestedFresh.delete('all')) for (const spec of specs) requestedFresh.add(spec.id);
assert.ok([...requestedFresh].every(id => specs.some(spec => spec.id === id)), 'Fresh rebuild selection must name existing acceptance products.');
if (requestedFresh.size) assert.ok(freshModel, 'A fresh rebuild requires its explicitly selected installed model.');
function freshSpec(spec) {
  const constraints = {
    taskboard: 'Use one array of task records with identity, title and completion. Keep the input form outside list rendering. A native checkbox and its associated label must use the task title as text. Filtering only chooses real visible task rows; a celebration must never replace saved task rows. Accept ANY nonempty trimmed title including punctuation and markup characters; no blacklists or hard-coded input cases. Save only valid changes.',
    inventory: 'Use one stable native form with real submit handling so Enter in any input and Save both work once. Use built-in string trimming, not an undefined trim helper. Validate all fields before changing the array; blank quantities are invalid before numeric conversion. Quantities must be finite nonnegative integers; never sanitize invalid negative/fractional input into a different valid number. Save upserts by unique trimmed SKU with no duplicate records. Every valid save updates rows, global statistics and JSON storage; initial load renders stored records. Never move focus away while the user types a SKU.',
    csv: 'Use a character-loop parser with explicit quoted-field state, doubled-quote handling and CRLF/LF support, not naive comma splitting or illegal continue in a callback. Parse and validate ALL rows and numbers before committing any successful result. On any error clear ALL metrics and old rows and preserve the input. Repeated analysis replaces results instead of accumulating them. Keep DOM element references distinct from numeric variables. Prevent default form navigation and keep tbody separate from headers. Store and restore the actual textarea input.',
  };
  const brief = spec.id === 'taskboard' ? spec.brief.replace('A title containing <b>בדיקה</b> must render literally, not create markup.', 'Accept every nonempty trimmed title, including all strings with markup characters, and render its exact text without creating markup.') : spec.brief;
  return { ...spec, brief: [brief, 'Fresh implementation from these complete requirements only. No prior source or private worker chat is supplied. Do not copy old implementations.', constraints[spec.id], 'Use compact dark high-contrast text and solid white/purple surfaces, visible focus outlines and responsive layout. Target one COMPLETE standalone HTML/CSS/JavaScript file of at most about6000UTF-8 bytes without dropping any required behavior or public ID. Return only the complete document; no echoed request, explanation, test claims or sample records.'].join('\n\n') };
}

if (process.argv.includes('--describe') || process.argv.includes('--describe-fresh')) {
  console.info(JSON.stringify(specs.map(spec => process.argv.includes('--describe-fresh') ? freshSpec(spec) : spec).map(({ id, name, brief }) => ({ id, name, brief: commonBrief + '\n\n' + brief })), null, 2));
  process.exit(0);
}
await mkdir(output, { recursive: true });
if (process.env.AMP_DESKTOP_TEST_PRODUCTS_LIVE !== '1' || !model) {
  await writeFile(join(output, 'evidence.json'), JSON.stringify({ mode: 'desktop-generated-products', skipped: true, reason: 'Explicit AMP_DESKTOP_TEST_PRODUCTS_LIVE=1 and an installed AMP_DESKTOP_TEST_MODEL are required.' }, null, 2));
  console.info('SKIP: explicit real-model opt-in and model are required.');
  process.exit(0);
}
assert.ok(['generate', 'review'].includes(stage), 'Product stage must be generate or review.');
const manifestFile = join(output, 'products-checkpoint.json');
let evidence;
if (process.env.AMP_DESKTOP_TEST_PRODUCTS_RESUME === '1') {
  evidence = JSON.parse(await readFile(manifestFile, 'utf8'));
  assert.equal(evidence.mode, 'desktop-generated-products');
  assert.equal(evidence.model, model);
  if (evidence.csvModel) assert.equal(evidence.csvModel, csvModel, 'Resume must retain the explicitly selected CSV Builder model.');
  if (evidence.refinerModel) assert.equal(evidence.refinerModel, refinerModel, 'Resume must retain the explicitly selected optional Refiner model.');
  if (evidence.refinerUpgradeModel) assert.equal(evidence.refinerUpgradeModel, refinerUpgradeModel, 'Resume must retain the explicitly selected optional Refiner upgrade model.');
  if (evidence.freshModel) assert.equal(evidence.freshModel, freshModel, 'Resume must retain the explicitly chosen fresh Builder model.');
  assert.ok(resolve(evidence.profile).startsWith(output + sep) && /[\\/]profile-[A-Za-z0-9_-]+$/.test(evidence.profile), 'Only this harness output directory can be resumed.');
  if (evidence.failure) {
    const name = 'prior-stage-' + Date.now() + '-evidence.json', snapshot = JSON.stringify(evidence, null, 2);
    await writeFile(join(output, name), snapshot);
    evidence.previousFailures ??= []; evidence.previousFailures.push({ file: name, sha256: sha256(snapshot), failure: evidence.failure });
    delete evidence.failure; evidence.passed = null;
  }
} else {
  const profile = await mkdtemp(join(output, 'profile-'));
  evidence = { mode: 'desktop-generated-products', format: 1, profile, model, stage, manufacturedModelOutput: false, nativeProviderLoginTested: false, paidProviderInferenceTested: false, assertions: [], products: [], rendererErrors: [], modelPullRequests: [], launches: [] };
}
evidence.csvModel = csvModel;
evidence.refinerModel = refinerModel;
evidence.refinerUpgradeModel = refinerUpgradeModel;
evidence.freshModel = freshModel;
evidence.requestedFreshProducts = [...requestedFresh];
let application, page, mainIdentity;
const check = (value, description) => { assert.ok(value, description); evidence.assertions.push(description); console.info('PASS ' + description); };
async function checkpoint() {
  evidence.latestGeneratedResponsesComplete = evidence.products.length === specs.length && evidence.products.every(product => !!product.attempts.at(-1)?.resultId);
  await writeFile(manifestFile + '.tmp', JSON.stringify(evidence, null, 2));
  await rename(manifestFile + '.tmp', manifestFile);
}
async function launch() {
  const harnessSource = await readFile(fileURLToPath(import.meta.url));
  const harnessFile = 'executed-products-harness-' + sha256(harnessSource) + '.mjs';
  await writeFile(join(output, harnessFile), harnessSource);
  const numericSource = await readFile(join(root, 'scripts/desktop-qa-numeric.mjs'));
  const numericFile = 'executed-numeric-helper-' + sha256(numericSource) + '.mjs';
  await writeFile(join(output, numericFile), numericSource);
  const webRoot = join(root, 'apps/web/dist');
  const webFiles = ['index.html', ...(await readdir(join(webRoot, 'assets'), { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(entry => relative(webRoot, join(entry.parentPath, entry.name)))].sort();
  const webAssets = Object.fromEntries(await Promise.all(webFiles.map(async file => [file, sha256(await readFile(join(webRoot, file)))])));
  evidence.launches.push({ sourceCommitProvidedByCoordinator: process.env.AMP_DESKTOP_TEST_SOURCE_COMMIT ?? null, compiledMainSha256: sha256(await readFile(join(root, 'apps/desktop/dist/main.cjs'))), webAssetsSha256: sha256(JSON.stringify(webAssets)), webAssets, harnessSourceSha256: sha256(harnessSource), harnessSnapshotFile: harnessFile, numericHelperSha256: sha256(numericSource), numericHelperSnapshotFile: numericFile, at: new Date().toISOString() });
  application = await _electron.launch({
    executablePath: process.env.AMP_DESKTOP_TEST_EXECUTABLE ?? resolve(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron'),
    args: [...(process.platform === 'win32' ? ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion'] : []), ...(process.env.AMP_DESKTOP_TEST_SOFTWARE_GL === '1' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []), ...(process.env.AMP_DESKTOP_TEST_EXECUTABLE ? [] : [resolve(root, 'apps/desktop')])],
    env: { ...process.env, AMP_DESKTOP_DATA_DIR: evidence.profile }, timeout: 30000,
  });
  page = await application.firstWindow({ timeout: 30000 });
  page.setDefaultTimeout(30000);
  mainIdentity = await application.evaluate(() => ({ pid: process.pid, executable: process.execPath }));
  mainIdentity.xid = await (await application.browserWindow(page)).evaluate(window => {
    const handle = window.getNativeWindowHandle(); return String(handle.length >= 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE()));
  });
  if (process.platform === 'linux') {
    const current = await linuxIdentity(mainIdentity.pid);
    assert.equal(current.executable, await realpath(mainIdentity.executable), 'The captured process must be this actual Electron main executable.');
    mainIdentity.startTicks = current.startTicks;
  }
  await application.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window?.setSize(1280, 760); window?.show(); window?.focus(); window?.webContents.focus(); });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await focusDesktopQaWindow(application, page);
  page.on('pageerror', error => evidence.rendererErrors.push({ message: error.message, stack: error.stack }));
  page.on('request', request => { const path = new URL(request.url()).pathname; if (request.method() === 'POST' && /^\/api\/desktop\/models\/pull(?:-batch)?$/.test(path)) evidence.modelPullRequests.push({ path }); });
  await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor({ timeout: 30000 });
  const session = await api('/api/session');
  assert.equal(session.desktop, true);
  evidence.launches.at(-1).applicationVersion = (await api('/api/desktop/status')).version;
  if (evidence.ownerId) assert.equal(session.user.id, evidence.ownerId, 'Resume must retain the same fresh QA owner.');
  else evidence.ownerId = session.user.id;
  await api('/api/desktop/maintenance/settings', 'POST', { autoCheck: false, autoRuntimeUpdates: false, autoModelUpdates: false });
  await checkpoint();
}
async function nativeExitDialog(action) {
  const python = [
    'import ctypes,subprocess,sys,json,time,re',
    "x=ctypes.CDLL('libX11.so.6');x.XOpenDisplay.argtypes=[ctypes.c_char_p];x.XOpenDisplay.restype=ctypes.c_void_p",
    'x.XGetInputFocus.argtypes=[ctypes.c_void_p,ctypes.POINTER(ctypes.c_ulong),ctypes.POINTER(ctypes.c_int)];x.XKeysymToKeycode.argtypes=[ctypes.c_void_p,ctypes.c_ulong];x.XKeysymToKeycode.restype=ctypes.c_uint',
    'x.XFlush.argtypes=[ctypes.c_void_p];x.XCloseDisplay.argtypes=[ctypes.c_void_p]',
    'd=x.XOpenDisplay(None);assert d;expected_pid=int(sys.argv[1]);expected_parent=int(sys.argv[2]);action=sys.argv[3];deadline=time.time()+3;info=None',
    'while time.time()<deadline:',
    ' w=ctypes.c_ulong();r=ctypes.c_int();x.XGetInputFocus(d,ctypes.byref(w),ctypes.byref(r))',
    " props=subprocess.check_output(['xprop','-id',hex(w.value),'_NET_WM_PID','WM_TRANSIENT_FOR','WM_NAME'],text=True)",
    " owner=re.search(r'_NET_WM_PID\\(CARDINAL\\) = (\\d+)',props);parent=re.search(r'window id # (0x[0-9a-f]+)',props)",
    " if owner and parent and int(owner.group(1))==expected_pid and int(parent.group(1),16)==expected_parent and 'Tasks are still running' in props:info={'dialogWindow':w.value,'ownedMainPid':expected_pid,'transientFor':expected_parent};break",
    ' time.sleep(.05)',
    "assert info,'The focused dialog must belong to this exact QA Electron main window'",
    "if action=='keep':",
    " t=ctypes.CDLL('libXtst.so.6');t.XTestFakeKeyEvent.argtypes=[ctypes.c_void_p,ctypes.c_uint,ctypes.c_int,ctypes.c_ulong];key=x.XKeysymToKeycode(d,0xff0d)",
    " assert t.XTestFakeKeyEvent(d,key,1,0) and t.XTestFakeKeyEvent(d,key,0,0);x.XFlush(d);info['nativeKey']='Return';info['decision']='Keep working'",
    'x.XCloseDisplay(d);print(json.dumps(info))',
  ].join('\n');
  const result = await execFileAsync('python3', ['-c', python, String(mainIdentity.pid), mainIdentity.xid, action], { env: process.env, timeout: 5000, maxBuffer: 4096 });
  return JSON.parse(result.stdout.trim());
}
async function checkAsyncExitDuringRun(product, attempt) {
  if (evidence.asyncExit?.tested || process.env.AMP_DESKTOP_TEST_PRODUCTS_EXIT_CHECK !== '1') return;
  if (process.platform !== 'linux' || process.env.AMP_DESKTOP_TEST_X11_FOCUS !== '1') { evidence.asyncExit = { tested: false, skipped: 'Actual native dialog input needs the explicitly selected QA X11 display.' }; return; }
  const run = (await api('/api/projects/' + product.projectId + '/runs/' + attempt.runId)).run;
  if (!['starting', 'running'].includes(run.status)) { evidence.asyncExit = { tested: false, skipped: 'The real run completed before an exit decision was needed.' }; return; }
  evidence.asyncExit = { tested: false, mode: 'actual-native-exit-dialog-during-real-generation', runId: run.id, model: run.model, beforeOutputChars: run.output.length, providerApprovalDecided: false };
  await focusDesktopQaWindow(application, page);
  const request = application.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); return true; });
  const returned = await Promise.race([request, sleep(5000).then(() => false)]);
  check(returned === true, 'Opening an actual exit decision returns without blocking the Electron main process');
  evidence.asyncExit.nativeDialog = await nativeExitDialog('inspect');
  const started = Date.now();
  const response = await page.evaluate(async path => {
    const response = await fetch(path, { signal: AbortSignal.timeout(5000) });
    return { status: response.status, body: await response.json() };
  }, '/api/projects/' + product.projectId + '/runs/' + run.id);
  check(response.status === 200, 'Authenticated renderer read-only API and CDP remain responsive while the actual exit decision is pending');
  const during = response.body.run;
  evidence.asyncExit.readLatencyMs = Date.now() - started; evidence.asyncExit.duringOutputChars = during.output.length;
  evidence.asyncExit.nativeDialogStillOpen = await nativeExitDialog('inspect');
  await execFileAsync('import', ['-window', 'root', join(output, product.id + '-actual-async-exit-dialog.png')], { env: process.env, timeout: 10000 });
  evidence.asyncExit.keepWorking = await nativeExitDialog('keep');
  await sleep(200);
  const after = (await api('/api/projects/' + product.projectId + '/runs/' + run.id)).run;
  check(!page.isClosed() && ['starting', 'running', 'completed'].includes(after.status), 'Native Keep working leaves this actual app and its real generation available');
  evidence.asyncExit.afterStatus = after.status; evidence.asyncExit.tested = true;
  await checkpoint();
}
async function linuxIdentity(pid) {
  try {
    const [executable, stat] = await Promise.all([readlink('/proc/' + pid + '/exe'), readFile('/proc/' + pid + '/stat', 'utf8')]);
    return { executable, startTicks: stat.slice(stat.lastIndexOf(') ') + 2).split(' ')[19] };
  } catch (error) { if (error.code === 'ENOENT' || error.code === 'ESRCH') return null; throw error; }
}
async function preserveCleanupPartials() {
  try {
    const snapshot = JSON.parse(await readFile(join(evidence.profile, 'runtime/jobs.json'), 'utf8'));
    evidence.cleanupJobs = [];
    for (const job of snapshot.jobs ?? []) {
      if (!/^desktop_[a-f0-9-]+$/.test(job.id)) continue;
      const name = job.id + '-cleanup-actual-partial.txt';
      if (job.status === 'running' && job.output) await writeFile(join(output, name), job.output);
      evidence.cleanupJobs.push({ id: job.id, status: job.status, outputSha256: sha256(job.output ?? ''), outputFile: job.status === 'running' && job.output ? name : null, error: job.error });
    }
  } catch (error) { evidence.cleanupSnapshotError = error.message; }
}
async function stop() {
  if (!application) return;
  const owned = application, captured = mainIdentity;
  await preserveCleanupPartials();
  const closing = owned.close().then(() => true, error => { evidence.closeRequestError = error.message; return false; });
  const normal = await Promise.race([closing, sleep(5000).then(() => false)]);
  if (!normal) {
    evidence.forcedQaCleanup = { reason: 'Graceful close did not complete within five seconds.', mainPid: captured.pid, ownedMainCapturedFromElectron: true, at: new Date().toISOString() };
    const exiting = owned.evaluate(({ app }) => app.exit(0)).catch(() => false);
    await Promise.race([exiting, sleep(2000)]);
    const exited = await Promise.race([closing.catch(() => false), sleep(2000).then(() => false)]);
    if (!exited && process.platform === 'linux') {
      const current = await linuxIdentity(captured.pid);
      if (current) {
        assert.equal(current.executable, await realpath(captured.executable), 'Refuse to stop another executable.');
        assert.equal(current.startTicks, captured.startTicks, 'Refuse to stop a reused PID.');
        process.kill(captured.pid, 'SIGKILL');
        evidence.forcedQaCleanup.validatedLinuxMainStop = true;
      }
    }
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && owned.process().exitCode === null && owned.process().signalCode === null) await sleep(100);
    assert.ok(owned.process().exitCode !== null || owned.process().signalCode !== null, 'The exact owned QA launcher must exit after bounded cleanup.');
  }
  application = undefined; page = undefined; mainIdentity = undefined;
}
async function api(path, method = 'GET', body) {
  const response = await page.evaluate(async ({ path, method, body }) => {
    const response = await fetch(path, { method, signal: AbortSignal.timeout(30000), ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  }, { path, method, body });
  assert.ok(response.status >= 200 && response.status < 300, method + ' ' + path + ': ' + JSON.stringify(response.data));
  return response.data;
}
async function tab(projectId, name) {
  const close = page.getByRole('button', { name: 'Close worker workspace', exact: true });
  if (await close.count()) await close.click();
  await page.getByRole('combobox', { name: 'Choose organization', exact: true }).selectOption(projectId);
  await page.locator('.office-loading').waitFor({ state: 'hidden' });
  if (name === 'settings') await page.getByRole('button', { name: 'Settings', exact: true }).click();
  else await page.getByRole('navigation', { name: 'Office navigation', exact: true }).getByRole('button', { name, exact: true }).click();
  await page.locator('.office-loading').waitFor({ state: 'hidden' });
}
async function prepareProduct(spec) {
  const chosenModel = productModel(spec);
  await page.getByRole('button', { name: 'All organizations', exact: true }).click();
  await page.getByRole('button', { name: 'Create New Organization', exact: true }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Organization name', { exact: true }).fill(spec.office);
  await dialog.getByRole('button', { name: 'Create organization', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  const project = (await api('/api/projects')).projects.find(item => item.name === spec.office);
  assert.ok(project);
  const detail = await api('/api/projects/' + project.id);
  const manager = detail.workers.find(item => item.isManager);
  check(!!manager, spec.name + ': a new independent office automatically has its own Manager');
  await tab(project.id, 'settings');
  await page.getByRole('button', { name: 'AI Integration', exact: true }).click();
  const status = await api('/api/desktop/status');
  const local = status.providers.find(item => item.provider === 'ollama');
  check(local?.status === 'ready' && local.models.includes(chosenModel), spec.name + ': the explicit QA model is actually installed and locally chat-compatible');
  const localCard = page.locator('.desktop-provider-ollama');
  const use = localCard.getByRole('button', { name: 'Use in my offices', exact: true });
  if (await use.count()) await use.click();
  const connection = (await api('/api/connections')).connections.find(item => item.desktopProvider === 'ollama');
  assert.ok(connection?.models.includes(chosenModel));
  await tab(project.id, 'Agents');
  await page.getByRole('button', { name: 'Add agent', exact: true }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill(spec.name + ' Builder');
  await dialog.getByRole('tab', { name: 'Instructions', exact: true }).click();
  await dialog.getByRole('textbox', { name: /^Instructions/ }).fill(commonBrief);
  await dialog.getByRole('tab', { name: 'AI model', exact: true }).click();
  await dialog.getByRole('combobox', { name: /^Provider connection/ }).selectOption(connection.id);
  await dialog.getByRole('listbox', { name: 'Available models for this agent', exact: true }).selectOption(chosenModel);
  await dialog.getByRole('button', { name: 'Add agent', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  const worker = (await api('/api/projects/' + project.id)).workers.find(item => item.name === spec.name + ' Builder');
  check(worker?.reportingManagerId === manager.id && worker.model === chosenModel, spec.name + ': its own Builder reports to its Manager and retains the chosen model');
  const product = { id: spec.id, name: spec.name, model: chosenModel, projectId: project.id, workerId: worker.id, managerId: manager.id, connectionId: connection.id, attempts: [], passed: false };
  evidence.products.push(product); await checkpoint(); return product;
}
async function generate(product, spec, number, repair, previousResultId = repair?.resultId) {
  const title = spec.name + ' — actual AI version ' + number;
  const instructions = (spec.commonBrief ?? commonBrief) + '\n\n' + spec.brief + (repair ? '\n\nOwner review of the previous result:\n' + repair.feedback + '\n\nReturn the full corrected HTML, not a patch. The original model response is explicitly shared below:\n' + repair.output : '');
  assert.ok(Buffer.byteLength(instructions) <= 32000, 'The complete product request fits the actual task instruction limit.');
  await tab(product.projectId, 'Tasks');
  await page.getByRole('button', { name: 'New task', exact: true }).last().click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Task title', { exact: true }).fill(title);
  await dialog.getByRole('textbox', { name: /^Instructions/ }).fill(instructions);
  await dialog.getByRole('combobox', { name: /^Assigned worker/ }).selectOption(product.workerId);
  await dialog.getByRole('checkbox', { name: /Request approval before running/ }).check();
  await dialog.getByRole('button', { name: 'Create task', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  let detail = await api('/api/projects/' + product.projectId);
  const task = detail.tasks.find(item => item.title === title);
  assert.ok(task?.requiresApproval);
  check(task.description === instructions, title + ': the stored task contains the complete actual owner brief without input clipping');
  const originalRunIds = new Set(detail.runs.map(item => item.id));
  await page.getByText(title, { exact: true }).first().click();
  await page.getByRole('button', { name: 'Run task', exact: true }).click();
  const approvalCard = page.locator('.approval-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  await approvalCard.getByRole('button', { name: 'Approve task', exact: true }).waitFor();
  detail = await api('/api/projects/' + product.projectId);
  const approval = detail.approvals.find(item => item.taskId === task.id && item.status === 'pending');
  check(!!approval && !detail.runs.some(item => !originalRunIds.has(item.id)), title + ': a concrete approval proposal starts no model inference');
  // Only this newly created local QA owner's benign generation task is decided.
  await approvalCard.getByRole('button', { name: 'Approve task', exact: true }).click();
  detail = await api('/api/projects/' + product.projectId);
  check(!detail.runs.some(item => !originalRunIds.has(item.id)), title + ': approving does not itself start inference');
  await page.getByRole('button', { name: 'Open task to run', exact: true }).click();
  await page.getByRole('button', { name: 'Run task', exact: true }).click();
  detail = await api('/api/projects/' + product.projectId);
  const run = detail.runs.find(item => item.taskId === task.id && !originalRunIds.has(item.id));
  assert.ok(run);
  const attempt = { number, title, taskId: task.id, runId: run.id, workerId: product.workerId, approvalId: approval.id, instructionSha256: sha256(task.description), ...(previousResultId ? { replacesResultId: previousResultId } : {}), tests: [], passed: null };
  product.attempts.push(attempt); await checkpoint();
  if (product.id !== 'taskboard') await checkAsyncExitDuringRun(product, attempt);
  const deadline = Date.now() + timeout;
  let finished;
  while (Date.now() < deadline) {
    const current = (await api('/api/projects/' + product.projectId + '/runs/' + run.id)).run;
    if (['completed', 'failed', 'cancelled'].includes(current.status)) { finished = current; break; }
    await sleep(1000);
  }
  assert.ok(finished, title + ': real inference exceeded its explicit deadline.');
  Object.assign(attempt, { runStatus: finished.status, error: finished.error, runtime: finished.runtime, model: finished.model, provider: finished.provider, originalOutputSha256: sha256(finished.output), originalOutputFile: spec.id + '-v' + number + '-actual-model-response.txt', ...(finished.status !== 'completed' ? { failureCategory: 'provider_generation', usableProductClaim: false } : {}) });
  await writeFile(join(output, attempt.originalOutputFile), finished.output);
  await checkpoint();
  assert.equal(finished.status, 'completed', finished.error ?? title + ': real model failed.');
  check(finished.runtime === 'ollama' && finished.model === productModel(product) && finished.provider === 'ollama' && !!finished.output.trim(), title + ': the exact installed local model produced the recorded nonempty output');
  await tab(product.projectId, 'Results');
  await page.getByRole('button', { name: /^Agent outputs/ }).click();
  const card = page.locator('.run-output-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  await card.getByRole('button', { name: 'Save as result', exact: true }).click();
  dialog = page.getByRole('dialog');
  check(await dialog.getByRole('textbox', { name: /^Content \/ source/ }).inputValue() === finished.output, title + ': adoption preserves the exact original response without replacing or editing its HTML');
  attempt.adoptedKind = await dialog.getByRole('combobox', { name: 'Kind', exact: true }).inputValue();
  await dialog.getByRole('textbox', { name: 'Title', exact: true }).fill(title);
  if (previousResultId) await dialog.getByLabel('Replaces result', { exact: true }).selectOption(previousResultId);
  await dialog.getByRole('button', { name: 'Save result', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  const saved = (await api('/api/projects/' + product.projectId + '/results')).results.find(item => item.title === title);
  check(saved?.runId === run.id && saved.taskId === task.id && saved.workerId === product.workerId && saved.content === finished.output, title + ': the saved draft retains exact content and linked run/task/worker provenance');
  if (previousResultId) check(saved.supersedesResultId === previousResultId, title + ': the owner explicitly links the new exact-source result to the latest failed predecessor');
  check(saved.status === 'draft', title + ': generation/adoption alone does not accept the product quality');
  Object.assign(attempt, { resultId: saved.id, savedStatus: saved.status, savedContentSha256: sha256(saved.content) });
  await checkpoint();
  return attempt;
}
async function verifyStoredAttempt(product, attempt) {
  const run = (await api('/api/projects/' + product.projectId + '/runs/' + attempt.runId)).run;
  const original = await readFile(join(output, attempt.originalOutputFile), 'utf8');
  const saved = (await api('/api/projects/' + product.projectId + '/results')).results.find(item => item.id === attempt.resultId);
  check(run.status === 'completed' && sha256(run.output) === attempt.originalOutputSha256 && original === run.output && saved?.content === original && saved.runId === run.id && saved.workerId === run.workerId && saved.taskId === run.taskId, product.name + ': resumed review keeps the exact previous real response and its provenance');
}
async function preserveInterruptedGeneration(product, attempt) {
  const run = (await api('/api/projects/' + product.projectId + '/runs/' + attempt.runId)).run;
  assert.ok(['failed', 'cancelled'].includes(run.status), 'An interrupted generation must have an actual terminal provider outcome before another request.');
  Object.assign(attempt, { runStatus: run.status, error: run.error, originalOutputSha256: sha256(run.output), originalOutputFile: product.id + '-v' + attempt.number + '-interrupted-actual-partial.txt', passed: false, failureCategory: attempt.failureCategory ?? 'interrupted_generation_unclassified', usableProductClaim: false });
  await writeFile(join(output, attempt.originalOutputFile), run.output);
  check(process.env.AMP_DESKTOP_TEST_PRODUCTS_RECOVER_INTERRUPTED === '1', 'A fresh separately approved generation after an actual terminal interruption requires explicit coordinator opt-in');
  await checkpoint();
}

function quality(attempt, value, description) {
  const result = { name: description, passed: !!value };
  attempt.tests.push(result);
  console.info((value ? 'PASS ' : 'FAIL ') + attempt.title + ': ' + description);
  if (!value) {
    const error = new Error(description); error.name = 'GeneratedProductFailure'; throw error;
  }
}
async function selectResult(product, attempt, requirePreview = true) {
  await tab(product.projectId, 'Results');
  await page.locator('.result-card').filter({ has: page.getByRole('heading', { name: attempt.title, exact: true }) }).click();
  if (!requirePreview) return {};
  const iframe = page.locator('iframe[title="' + attempt.title + ' interactive preview"]');
  await iframe.waitFor({ state: 'visible', timeout: 10000 });
  const { frame } = await focusDesktopQaPreview(application, page, attempt.resultId);
  await frame.waitForLoadState('domcontentloaded');
  return { frame, iframe };
}
async function contract(attempt, frame, ids) {
  for (const id of ids) {
    try { await frame.locator('#' + id).waitFor({ state: 'attached', timeout: 5000 }); }
    catch { quality(attempt, false, 'Required public control #' + id + ' exists'); }
  }
  quality(attempt, true, 'All requested public controls are present');
}
async function nativeFocus(frame, resultId, id) {
  try {
    await focusDesktopQaPreview(application, page, resultId, id);
    await frame.locator('#' + id).focus();
  } catch (cause) {
    const error = new Error('The harness could not focus its actual preview control #' + id + ': ' + cause.message);
    error.name = 'HarnessInteractionFailure'; throw error;
  }
}
async function nativeClick(frame, attempt, id) {
  attempt.lastAction = { kind: 'trusted native click', publicControlId: id };
  await frame.locator('#' + id).scrollIntoViewIfNeeded();
  await nativeFocus(frame, attempt.resultId, id);
  await frame.evaluate(id => {
    window.__qaTrustedClick = null;
    document.getElementById(id).addEventListener('click', event => { window.__qaTrustedClick = { id, trusted: event.isTrusted }; }, { once: true });
  }, id);
  let observed;
  for (let number = 0; number < 3; number += 1) {
    await nativeFocus(frame, attempt.resultId, id);
    await frame.locator('#' + id).click({ delay: 50 });
    observed = await frame.evaluate(() => window.__qaTrustedClick);
    if (observed) break; // Never replay a delivered event, including untrusted input.
  }
  if (observed?.id !== id || observed.trusted !== true) { const error = new Error('The harness did not observe its actual trusted native click on #' + id); error.name = 'HarnessInteractionFailure'; throw error; }
}
async function nativeFill(frame, attempt, id, value) {
  attempt.lastAction = { kind: 'fill public control', publicControlId: id, value: value.slice(0, 2000) };
  await nativeFocus(frame, attempt.resultId, id);
  await frame.locator('#' + id).fill(value);
}
async function nativeCheck(frame, attempt, locator, desired, allowDisappearance = false) {
  attempt.lastAction = { kind: 'trusted native checkbox click', accessibleName: await locator.getAttribute('aria-label'), desired };
  if (await locator.isChecked() === desired) return;
  for (let index = 0; index < 3; index += 1) {
    await locator.scrollIntoViewIfNeeded();
    await focusDesktopQaWindow(application, page);
    await locator.focus(); await frame.evaluate(() => window.focus());
    await frame.waitForFunction(() => document.hasFocus(), null, { timeout: 5000 });
    await locator.evaluate(input => { window.__qaCheckboxClick = null; input.addEventListener('click', event => { window.__qaCheckboxClick = { trusted: event.isTrusted }; }, { once: true, capture: true }); });
    await locator.click({ delay: 50 });
    const receipt = await frame.evaluate(() => window.__qaCheckboxClick);
    if (receipt) {
      if (!receipt.trusted) { const error = new Error('Checkbox input was not a trusted native event.'); error.name = 'HarnessInteractionFailure'; throw error; }
      attempt.nativeCheckboxReceipts ??= []; attempt.nativeCheckboxReceipts.push({ desired, trusted: true, attempts: index + 1 });
      if (allowDisappearance && await locator.count() === 0) return;
      quality(attempt, await locator.isChecked() === desired, 'A delivered trusted native checkbox action produces its requested completion state');
      return;
    }
  }
  const error = new Error('No actual native checkbox click was delivered after bounded refocus retries.'); error.name = 'HarnessInteractionFailure'; throw error;
}
async function waitText(frame, selector, expected) {
  const end = Date.now() + 5000;
  let actual;
  while (Date.now() < end) {
    actual = (await frame.locator(selector).innerText()).trim();
    if (['#data-row-count', '#total-quantity', '#inventory-count', '#inventory-units'].includes(selector) ? numericEqual(actual, Number(expected)) : actual === expected) return;
    await sleep(50);
  }
  assert.equal(actual, expected, 'Public metric ' + selector + ': expected ' + JSON.stringify(expected) + ', observed ' + JSON.stringify(actual));
}
function numericEqual(actual, expected) {
  return qaNumericMetricEquals(actual, expected);
}
async function numericMetric(frame, selector, expected) { return numericEqual(await frame.locator(selector).innerText(), expected); }
async function visibleMessage(frame, id) {
  return frame.locator('#' + id).evaluate(element => {
    if (!element.textContent.trim() || !element.getBoundingClientRect().width || !element.getBoundingClientRect().height) return false;
    for (let current = element; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    }
    return true;
  });
}
async function taskboardFlow(product, attempt, frame) {
  await contract(attempt, frame, ['task-title', 'task-add', 'task-filter', 'task-list', 'task-error']);
  quality(attempt, await frame.evaluate(() => document.documentElement.lang === 'he' && document.documentElement.dir === 'rtl'), 'Hebrew language and RTL direction are declared');
  if (!attempt.continueAfterCheckboxTransport) {
  quality(attempt, await frame.getByRole('combobox', { name: /סינון/ }).count() === 1, 'The task filter has its required accessible label');
  quality(attempt, await frame.locator('#task-list input[type="checkbox"]').count() === 0, 'A first-use task board begins without manufactured example tasks; an empty-state message is allowed');
  await nativeFill(frame, attempt, 'task-title', '  בדיקת לקוח  ');
  attempt.lastAction = { kind: 'native keyboard Enter', publicControlId: 'task-title', value: '  בדיקת לקוח  ' };
  await frame.locator('#task-title').press('Enter');
  await frame.locator('#task-list li:visible').first().waitFor();
  quality(attempt, await frame.locator('#task-list li:visible').count() === 1 && (await frame.locator('#task-list').innerText()).includes('בדיקת לקוח'), 'A real keyboard Enter adds the first Hebrew task exactly once');
  await nativeFocus(frame, attempt.resultId, 'task-add');
  const unfocusedStyle = await frame.locator('#task-title').evaluate(element => {
    const style = getComputedStyle(element); return { border: style.borderColor, background: style.backgroundColor, shadow: style.boxShadow };
  });
  await nativeFocus(frame, attempt.resultId, 'task-title');
  const focus = await frame.locator('#task-title').evaluate(element => {
    const style = getComputedStyle(element); return { active: document.activeElement === element, outline: style.outlineStyle, width: parseFloat(style.outlineWidth), shadow: style.boxShadow, border: style.borderColor, background: style.backgroundColor };
  });
  quality(attempt, focus.active && (focus.outline !== 'none' && focus.width > 0 || focus.shadow !== 'none' && focus.shadow !== unfocusedStyle.shadow || focus.border !== unfocusedStyle.border || focus.background !== unfocusedStyle.background), 'The explicitly focused input has a visible focus indicator');
  await nativeFill(frame, attempt, 'task-title', 'הכנת דוח');
  await nativeClick(frame, attempt, 'task-add');
  quality(attempt, await frame.locator('#task-list li:visible').count() === 2, 'The Add button creates a second task without duplication');
  } else {
    const matches = await frame.locator('#task-list input[type="checkbox"]').count() === 2 && await frame.getByRole('checkbox', { name: 'בדיקת לקוח', exact: true }).count() === 1 && await frame.getByRole('checkbox', { name: 'הכנת דוח', exact: true }).count() === 1 && await frame.locator('#task-filter').inputValue() === 'all';
    if (!matches) { const error = new Error('The state-preserving checkbox continuation requires exactly the original two saved tasks and All filter.'); error.name = 'HarnessRecoveryPreconditionFailure'; throw error; }
    quality(attempt, true, 'Explicit checkbox-transport continuation preserves the two existing tasks without replaying empty-state creation');
  }
  const first = frame.getByRole('checkbox', { name: 'בדיקת לקוח', exact: true });
  quality(attempt, await first.count() === 1, 'Each task checkbox has its exact title as an accessible name');
  if (!attempt.continueAfterCheckboxTransport) quality(attempt, await first.evaluate(input => (input.getAttribute('aria-label') ?? input.labels?.[0]?.textContent) === 'בדיקת לקוח'), 'A padded input becomes a trimmed published task title');
  await nativeCheck(frame, attempt, first, true);
  quality(attempt, await first.isChecked(), 'Completing a task changes its native checkbox state');
  await frame.locator('#task-filter').selectOption('open');
  quality(attempt, await frame.locator('#task-list li:visible').count() === 1 && (await frame.locator('#task-list').innerText()).includes('הכנת דוח'), 'Open filter shows only the incomplete task');
  await frame.locator('#task-filter').selectOption('done');
  quality(attempt, await frame.locator('#task-list li:visible').count() === 1 && (await frame.locator('#task-list').innerText()).includes('בדיקת לקוח'), 'Done filter shows only the completed task');
  await nativeCheck(frame, attempt, first, false, true);
  quality(attempt, await frame.locator('#task-filter').inputValue() === 'done' && await frame.locator('#task-list input[type="checkbox"]:visible').count() === 0, 'Unchecking the only completed task while Done is selected immediately removes it from that filtered view');
  await frame.locator('#task-filter').selectOption('all');
  quality(attempt, !await first.isChecked(), 'Returning to All preserves the actual unchecked state after the filtered row disappears');
  await nativeCheck(frame, attempt, first, true);
  await nativeFill(frame, attempt, 'task-title', '   ');
  await nativeClick(frame, attempt, 'task-add');
  quality(attempt, await frame.locator('#task-list li:visible').count() === 2 && await visibleMessage(frame, 'task-error'), 'Whitespace-only input is rejected with a visible error and no extra task');
  await frame.locator('#task-filter').selectOption('done');
  await nativeFill(frame, attempt, 'task-title', '<b>בדיקה</b>');
  await nativeClick(frame, attempt, 'task-add');
  quality(attempt, await frame.locator('#task-filter').inputValue() === 'done' && await frame.locator('#task-list input[type="checkbox"]:visible').count() === 1, 'Adding a new open task preserves the selected Done filter');
  quality(attempt, !(await frame.locator('#task-error').innerText()).trim(), 'A successful addition clears the previous validation error');
  await frame.locator('#task-filter').selectOption('all');
  quality(attempt, await frame.locator('#task-list li:visible').count() === 3 && (await frame.locator('#task-list').innerText()).includes('<b>בדיקה</b>') && await frame.locator('#task-list b').count() === 0, 'Task markup is rendered literally rather than inserted as HTML');
  const longTitle = 'W'.repeat(200);
  await nativeFill(frame, attempt, 'task-title', longTitle); await nativeClick(frame, attempt, 'task-add');
  quality(attempt, await frame.getByRole('checkbox', { name: longTitle, exact: true }).count() === 1 && await frame.locator('#task-list li:visible').count() === 4, 'A valid200-character unbroken title is retained without truncation for the narrow-viewport review');
  attempt.expectedState = { kind: 'taskboard', titles: ['בדיקת לקוח', 'הכנת דוח', '<b>בדיקה</b>', longTitle], completed: ['בדיקת לקוח'] };
  if (product.requireClearCompleted) {
    await contract(attempt, frame, ['clear-completed']);
    await frame.locator('#task-filter').selectOption('done');
    await nativeClick(frame, attempt, 'clear-completed');
    quality(attempt, await frame.locator('#task-filter').inputValue() === 'done' && await frame.locator('#task-list input[type="checkbox"]:visible').count() === 0, 'Clear completed respects the selected Done filter and empties it');
    await frame.locator('#task-filter').selectOption('all');
    quality(attempt, await frame.locator('#task-list li:visible').count() === 3 && !(await frame.locator('#task-list').innerText()).includes('בדיקת לקוח'), 'The owner-requested Clear completed action removes only completed tasks');
    attempt.expectedState = { kind: 'taskboard', titles: ['הכנת דוח', '<b>בדיקה</b>', longTitle], completed: [] };
  }
}
async function inventoryRow(frame, sku) {
  const escaped = sku.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return frame.locator('#inventory-body tr').filter({ has: frame.getByRole('cell', { name: new RegExp('^' + escaped + '$', 'i') }) });
}
async function inventoryQuantity(frame, sku) {
  const text = (await (await inventoryRow(frame, sku)).getByRole('cell').nth(2).innerText()).trim();
  const token = text.match(/^-?\d+(?:\.\d+)?(?=$|\s|[^\d.])/);
  return token ? Number(token[0]) : NaN;
}
async function inventoryUnchanged(frame) {
  return await frame.locator('#inventory-body tr:visible').count() === 2 && await numericMetric(frame, '#inventory-count', 2) && await numericMetric(frame, '#inventory-units', 8) && await inventoryQuantity(frame, 'A-10') === 8 && await inventoryQuantity(frame, 'B-20') === 0;
}
async function inventorySave(frame, attempt, sku, name, quantity) {
  await nativeFill(frame, attempt, 'sku', sku); await nativeFill(frame, attempt, 'item-name', name); await nativeFill(frame, attempt, 'quantity', quantity);
  await nativeClick(frame, attempt, 'save-item');
}
async function inventoryFlow(product, attempt, frame) {
  await contract(attempt, frame, ['sku', 'item-name', 'quantity', 'save-item', 'inventory-search', 'inventory-body', 'inventory-count', 'inventory-units', 'inventory-error']);
  quality(attempt, await numericMetric(frame, '#inventory-count', 0) && await numericMetric(frame, '#inventory-units', 0), 'First-use inventory has zero records and units; an empty-state table message is allowed');
  await nativeFill(frame, attempt, 'sku', '');
  await frame.locator('#sku').pressSequentially('A-10');
  quality(attempt, (await frame.locator('#sku').inputValue()).toLowerCase() === 'a-10', 'Typing a full SKU preserves every character; canonical display case is allowed by the brief');
  await nativeFill(frame, attempt, 'item-name', 'כבל USB'); await nativeFill(frame, attempt, 'quantity', '5');
  attempt.lastAction = { kind: 'native keyboard Enter', publicControlId: 'quantity', values: { sku: 'A-10', name: 'כבל USB', quantity: '5' }, expected: 'one saved inventory record and five units' };
  await frame.locator('#quantity').press('Enter');
  await waitText(frame, '#inventory-count', '1');
  quality(attempt, await frame.locator('#inventory-body tr:visible').count() === 1 && await inventoryQuantity(frame, 'A-10') === 5, 'Real keyboard Enter saves the first stock item exactly once');
  await inventorySave(frame, attempt, 'B-20', 'מקלדת', '2');
  await waitText(frame, '#inventory-count', '2'); await waitText(frame, '#inventory-units', '7');
  quality(attempt, await frame.locator('#inventory-body tr:visible').count() === 2, 'Two items yield two distinct records and seven total units');
  await nativeFill(frame, attempt, 'inventory-search', 'usb');
  quality(attempt, await frame.locator('#inventory-body tr:visible').count() === 1 && (await frame.locator('#inventory-body').innerText()).toLowerCase().includes('a-10') && await numericMetric(frame, '#inventory-units', 7), 'Case-insensitive name search filters rows without changing global totals');
  await nativeFill(frame, attempt, 'inventory-search', '');
  await inventorySave(frame, attempt, ' A-10 ', 'כבל USB', '8');
  await waitText(frame, '#inventory-units', '10');
  quality(attempt, await frame.locator('#inventory-body tr:visible').count() === 2 && await inventoryQuantity(frame, 'A-10') === 8, 'Updating an existing SKU replaces quantity without creating a duplicate');
  await inventorySave(frame, attempt, 'B-20', 'מקלדת', '0');
  await waitText(frame, '#inventory-units', '8');
  quality(attempt, await inventoryUnchanged(frame), 'Zero quantity remains a saved zero-stock record');
  for (const invalid of ['-1', '1.5', '']) {
    await inventorySave(frame, attempt, 'NEW-INVALID', 'Invalid new stock', invalid);
    const browserError = await frame.locator('#quantity').evaluate(input => !input.validity.valid && !!input.validationMessage);
    const message = await visibleMessage(frame, 'inventory-error');
    quality(attempt, (browserError || !!message) && await inventoryUnchanged(frame), 'Invalid quantity ' + JSON.stringify(invalid) + ' is rejected with real validation and preserves every saved quantity');
  }
  await inventorySave(frame, attempt, '', 'Invalid blank SKU', '3');
  const browserSkuError = await frame.locator('#sku').evaluate(input => !input.validity.valid && !!input.validationMessage);
  quality(attempt, (browserSkuError || await visibleMessage(frame, 'inventory-error')) && await inventoryUnchanged(frame), 'Blank SKU is rejected without altering data');
  await inventorySave(frame, attempt, 'B-20', '   ', '3');
  const browserNameError = await frame.locator('#item-name').evaluate(input => !input.validity.valid && !!input.validationMessage);
  quality(attempt, (browserNameError || await visibleMessage(frame, 'inventory-error')) && await inventoryUnchanged(frame), 'Whitespace-only item name is rejected without altering saved stock');
  // A native number input itself rejects nonnumeric text; a text input must
  // instead reject it through the product's visible validation path.
  const nativeNumber = await frame.locator('#quantity').getAttribute('type') === 'number';
  if (nativeNumber) {
    await nativeFill(frame, attempt, 'sku', 'NEW-INVALID'); await nativeFill(frame, attempt, 'item-name', 'Invalid new stock'); await nativeFill(frame, attempt, 'quantity', '');
    await frame.locator('#quantity').pressSequentially('invalid');
    quality(attempt, await frame.locator('#quantity').inputValue() === '', 'The actual native numeric input prevents alphabetic quantity text');
    await nativeClick(frame, attempt, 'save-item');
  } else await inventorySave(frame, attempt, 'NEW-INVALID', 'Invalid new stock', 'invalid');
  const browserNumberError = await frame.locator('#quantity').evaluate(input => !input.validity.valid && !!input.validationMessage);
  quality(attempt, (browserNumberError || await visibleMessage(frame, 'inventory-error')) && await inventoryUnchanged(frame), 'Nonnumeric quantity is prevented by the native number control or rejected without changing saved stock');
  await inventorySave(frame, attempt, 'B-20', '<b>מקלדת</b>', '0');
  quality(attempt, (await frame.locator('#inventory-body').innerText()).includes('<b>מקלדת</b>') && await frame.locator('#inventory-body b').count() === 0, 'Item names containing markup stay literal text');
  attempt.expectedState = { kind: 'inventory', items: [{ sku: 'A-10', name: 'כבל USB', quantity: '8' }, { sku: 'B-20', name: '<b>מקלדת</b>', quantity: '0' }], units: '8' };
}
const validCsv = 'name,quantity,unit_price\r\n"USB, cable",2,12.50\r\n"""quoted"" pen",3,1.20\r\nמקלדת,1,80.00\r\n';
async function analyzeCsv(frame, attempt, text) { await nativeFill(frame, attempt, 'csv-input', text); await nativeClick(frame, attempt, 'analyze-csv'); }
async function csvFlow(product, attempt, frame) {
  await contract(attempt, frame, ['csv-input', 'analyze-csv', 'csv-error', 'data-row-count', 'total-quantity', 'total-value', 'analysis-body']);
  await analyzeCsv(frame, attempt, validCsv);
  await waitText(frame, '#data-row-count', '3'); await waitText(frame, '#total-quantity', '6'); await waitText(frame, '#total-value', '108.60');
  const text = await frame.locator('#analysis-body').innerText();
  quality(attempt, await frame.locator('#analysis-body tr').count() === 3 && text.includes('USB, cable') && text.includes('"quoted" pen') && text.includes('מקלדת'), 'Quoted commas, escaped quotes and Hebrew rows parse into three rows, six units and 108.60 value');
  await nativeClick(frame, attempt, 'analyze-csv');
  quality(attempt, await frame.locator('#analysis-body tr').count() === 3 && (await frame.locator('#total-value').innerText()).trim() === '108.60', 'Reanalyzing the same CSV does not duplicate rows or change totals');
  const invalids = [
    { label: 'nonnumeric quantity', text: 'name,quantity,unit_price\nBroken,abc,2.00' },
    { label: 'missing required header', text: 'name,qty,unit_price\nBroken,2,2.00' },
    { label: 'unclosed quote', text: 'name,quantity,unit_price\n"Broken,2,2.00' },
    { label: 'blank numeric cell', text: 'name,quantity,unit_price\nBroken,,2.00' },
    { label: 'negative price', text: 'name,quantity,unit_price\nBroken,2,-1' },
    { label: 'nonfinite price', text: 'name,quantity,unit_price\nBroken,2,Infinity' },
    { label: 'negative quantity', text: 'name,quantity,unit_price\nBroken,-1,2.00' },
    { label: 'fractional quantity', text: 'name,quantity,unit_price\nBroken,1.5,2.00' },
  ];
  for (const invalid of invalids) {
    await analyzeCsv(frame, attempt, invalid.text);
    const metrics = await Promise.all(['data-row-count', 'total-quantity', 'total-value'].map(async id => (await frame.locator('#' + id).innerText()).trim()));
    quality(attempt, await visibleMessage(frame, 'csv-error') && await frame.locator('#csv-input').inputValue() === invalid.text && await frame.locator('#analysis-body tr').count() === 0 && metrics.every(value => ['', '—', '-'].includes(value) || numericEqual(value, 0)), 'CSV ' + invalid.label + ' is rejected visibly, preserves input and clears all prior successful metrics and rows');
  }
  await analyzeCsv(frame, attempt, 'name,quantity,unit_price\nZero,0,0');
  await waitText(frame, '#data-row-count', '1'); await waitText(frame, '#total-quantity', '0'); await waitText(frame, '#total-value', '0.00');
  quality(attempt, !(await frame.locator('#csv-error').innerText()).trim(), 'Zero quantity and zero price are valid');
  await analyzeCsv(frame, attempt, 'name,quantity,unit_price');
  await waitText(frame, '#data-row-count', '0'); await waitText(frame, '#total-quantity', '0'); await waitText(frame, '#total-value', '0.00');
  quality(attempt, await frame.locator('#analysis-body tr').count() === 0, 'Header-only input is a valid empty dataset');
  await analyzeCsv(frame, attempt, validCsv);
  await waitText(frame, '#total-value', '108.60');
  attempt.expectedState = { kind: 'csv', input: validCsv };
}

function stableMap(value) { return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))); }
async function storageSnapshot(frame) {
  return frame.evaluate(() => {
    const data = {};
    for (let index = 0; index < window.localStorage.length; index += 1) { const key = window.localStorage.key(index); if (key !== null) Object.defineProperty(data, key, { value: window.localStorage.getItem(key), enumerable: true, configurable: true }); }
    return data;
  });
}
async function waitForDurableState(product, attempt, frame) {
  const expected = await storageSnapshot(frame);
  quality(attempt, Object.keys(expected).length > 0, 'The generated product actually writes its state through localStorage');
  const end = Date.now() + 15000;
  let latest;
  while (Date.now() < end) {
    latest = (await api('/api/projects/' + product.projectId + '/results/' + attempt.resultId + '/preview-state')).state;
    if (stableMap(latest.data) === stableMap(expected) && latest.revision > 0) break;
    await sleep(100);
  }
  assert.ok(latest?.resultId === attempt.resultId && /^[a-f0-9]{64}$/.test(latest.sourceHash), 'The storage acknowledgement must belong to this exact saved result.');
  if (stableMap(latest.data) !== stableMap(expected) || latest.revision <= 0) { const error = new Error('The real preview-state API did not acknowledge the generated product storage.'); error.name = 'PlatformPersistenceFailure'; throw error; }
  const status = page.locator('.result-preview-state');
  const statusDeadline = Date.now() + 5000;
  while (Date.now() < statusDeadline && await status.getAttribute('data-preview-save-state') !== 'saved') await sleep(50);
  if (await status.getAttribute('data-preview-save-state') !== 'saved') { const error = new Error('The Office preview did not acknowledge its actual stored data as Saved.'); error.name = 'PlatformPersistenceFailure'; throw error; }
  quality(attempt, true, 'The real owner-scoped API and Saved indicator acknowledge exactly the product data before restart');
  attempt.persistedState = { sourceHash: latest.sourceHash, revision: latest.revision, keys: Object.keys(expected).sort(), dataSha256: sha256(stableMap(expected)) };
  await checkpoint();
}
async function verifyPersisted(attempt, frame) {
  const expected = attempt.expectedState;
  assert.ok(expected, 'Functional review must record its own public UI expectations.');
  const data = await storageSnapshot(frame);
  quality(attempt, sha256(stableMap(data)) === attempt.persistedState.dataSha256, 'Reloaded product storage has the same exact data hash before further user actions');
  if (expected.kind === 'taskboard') {
    await frame.locator('#task-filter').selectOption('all');
    quality(attempt, await frame.locator('#task-list li:visible').count() === expected.titles.length, 'The same artifact restores exactly its saved task count');
    for (const title of expected.titles) {
      const box = frame.getByRole('checkbox', { name: title, exact: true });
      quality(attempt, await box.count() === 1 && await box.isChecked() === expected.completed.includes(title), 'Restored task title and completion remain correct: ' + title);
    }
  } else if (expected.kind === 'inventory') {
    quality(attempt, await frame.locator('#inventory-body tr:visible').count() === expected.items.length && await numericMetric(frame, '#inventory-units', Number(expected.units)), 'Inventory restores its distinct record count and total stock');
    for (const item of expected.items) {
      const row = await inventoryRow(frame, item.sku);
      quality(attempt, await row.count() === 1 && (await row.innerText()).includes(item.name) && await inventoryQuantity(frame, item.sku) === Number(item.quantity), 'Restored inventory retains name and quantity for ' + item.sku);
    }
  } else {
    const normalize = value => value.replace(/\r\n/g, '\n');
    quality(attempt, normalize(await frame.locator('#csv-input').inputValue()) === normalize(expected.input), 'CSV input is restored from actual saved data');
    await nativeClick(frame, attempt, 'analyze-csv');
    await waitText(frame, '#total-value', '108.60');
    quality(attempt, await frame.locator('#analysis-body tr').count() === (expected.rows ?? 3) && await numericMetric(frame, '#total-quantity', 6), 'Restored CSV remains usable and recomputes its real totals');
  }
}
async function sharedQuality(product, attempt, frame, iframe) {
  quality(attempt, await frame.evaluate(() => { try { return parent.document.body.innerHTML.length === 0; } catch { return true; } }), 'The generated product cannot read its Office parent DOM');
  quality(attempt, await frame.evaluate(() => typeof window.require === 'undefined' && typeof window.process === 'undefined'), 'The generated product has no renderer Node or process access');
  const colorAudit = await frame.evaluate(() => {
    const parse = value => { const numbers = value.match(/[\d.]+/g)?.map(Number); return numbers && numbers.length >= 3 ? { rgb: numbers.slice(0, 3), alpha: numbers[3] ?? 1 } : null; };
    const luminance = rgb => rgb.map(channel => { channel /= 255; return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4; }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
    const checked = [], unknown = [];
    for (const element of [...document.querySelectorAll('h1,h2,button,label,th,td,p')].slice(0, 150)) {
      const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
      if (!rect.width || !rect.height || !element.textContent.trim() || style.visibility === 'hidden') continue;
      const foreground = parse(style.color);
      let node = element, background = null, gradient = false;
      while (node && !background) {
        const candidate = getComputedStyle(node); if (candidate.backgroundImage !== 'none') { gradient = true; break; }
        const parsed = parse(candidate.backgroundColor); if (parsed && parsed.alpha >= 0.99) background = parsed;
        else if (parsed && parsed.alpha > 0) { gradient = true; break; }
        node = node.parentElement;
      }
      if (gradient || !foreground || foreground.alpha < 0.99) { unknown.push(element.textContent.trim().slice(0, 60)); continue; }
      background ??= { rgb: [255, 255, 255], alpha: 1 };
      const a = luminance(foreground.rgb), b = luminance(background.rgb), ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const large = parseFloat(style.fontSize) >= 24 || parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 700;
      checked.push({ text: element.textContent.trim().slice(0, 60), ratio: Math.round(ratio * 100) / 100, minimum: large ? 3 : 4.5 });
    }
    return { checked, unknown, failing: checked.filter(item => item.ratio < item.minimum) };
  });
  attempt.plainColorContrast = colorAudit;
  if (colorAudit.checked.length) quality(attempt, colorAudit.failing.length === 0, 'Measured plain-color text meets its normal/large-text contrast threshold');
  else attempt.tests.push({ name: 'Plain-color text contrast', passed: null, note: 'No eligible opaque plain-color samples; inspect the captured visual product manually.' });
  const original = await iframe.getAttribute('style');
  try {
    await iframe.evaluate(element => { element.style.width = '375px'; element.style.maxWidth = '375px'; });
    const dimensions = await frame.evaluate(() => ({ viewport: innerWidth, scroll: document.documentElement.scrollWidth }));
    attempt.narrowViewport = dimensions;
    quality(attempt, dimensions.viewport <= 375 && dimensions.viewport >= 340 && dimensions.scroll <= dimensions.viewport + 1, 'At a real narrow preview width the document has no horizontal overflow');
    await iframe.screenshot({ path: join(output, product.id + '-v' + attempt.number + '-narrow.png'), timeout: 10000 });
  } finally {
    await iframe.evaluate((element, original) => { if (original === null) element.removeAttribute('style'); else element.setAttribute('style', original); }, original);
  }
  await iframe.screenshot({ path: join(output, product.id + '-v' + attempt.number + '-product.png'), timeout: 10000 });
  attempt.screenshots = [product.id + '-v' + attempt.number + '-product.png', product.id + '-v' + attempt.number + '-narrow.png'];
}
async function feedback(product, attempt, content, decision) {
  if (attempt.feedback?.content === content && attempt.feedback.decision === decision) {
    const existing = await api('/api/projects/' + product.projectId + '/results');
    check(existing.results.find(item => item.id === attempt.resultId)?.status === decision && existing.feedback.some(item => item.resultId === attempt.resultId && item.content === content), attempt.title + ': resumed review reuses its already stored concrete owner feedback');
    return;
  }
  await selectResult(product, attempt, false);
  await page.getByLabel('Feedback on ' + attempt.title, { exact: true }).fill(content);
  await page.getByLabel('Feedback decision', { exact: true }).selectOption(decision);
  await page.getByRole('button', { name: decision === 'accepted' ? 'Save & accept' : 'Save & request changes', exact: true }).click();
  await page.locator('.result-feedback-list').getByText(content, { exact: true }).waitFor();
  const data = await api('/api/projects/' + product.projectId + '/results');
  const saved = data.results.find(item => item.id === attempt.resultId);
  check(saved?.status === decision && data.feedback.some(item => item.resultId === attempt.resultId && item.content === content), attempt.title + ': actual owner feedback and review status are stored');
  if (attempt.feedback && attempt.feedback.content !== content) { attempt.feedbackHistory ??= []; attempt.feedbackHistory.push(attempt.feedback); }
  attempt.feedback = { content, decision };
  await checkpoint();
}
function boundedText(value, bytes) {
  let text = '', size = 0;
  for (const point of value) { const length = Buffer.byteLength(point); if (size + length > bytes) break; text += point; size += length; }
  return text;
}
async function captureFailureObservations(product, attempt, frame, errorsBefore) {
  const observations = { resultId: attempt.resultId, capturedAt: new Date().toISOString(), action: attempt.lastAction ?? null, parentRuntimeDiagnostics: [], rendererMessagesDuringCase: evidence.rendererErrors.slice(errorsBefore).map(error => boundedText(error.message, 1000)).slice(-10), publicControls: {} };
  try {
    observations.parentRuntimeDiagnostics = (await page.getByRole('alert').filter({ hasText: 'The generated product reported runtime problems.' }).locator('li').allInnerTexts()).slice(0, 10).map(text => boundedText(text, 1000));
    if (frame && !frame.isDetached()) {
      if (product.id === 'taskboard') { observations.visibleTaskRows = await frame.locator('#task-list li:visible').count(); observations.visibleTaskCheckboxes = await frame.locator('#task-list input[type="checkbox"]:visible').count(); }
      const ids = product.id === 'taskboard' ? ['task-title', 'task-filter', 'task-error'] : product.id === 'inventory' ? ['sku', 'item-name', 'quantity', 'inventory-count', 'inventory-units', 'inventory-error'] : ['csv-input', 'csv-error', 'data-row-count', 'total-quantity', 'total-value'];
      for (const id of ids) {
        const control = frame.locator('#' + id);
        if (await control.count()) observations.publicControls[id] = await control.evaluate(element => {
          let displayed = !!element.getBoundingClientRect().width && !!element.getBoundingClientRect().height;
          for (let current = element; current; current = current.parentElement) { const style = getComputedStyle(current); if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) displayed = false; }
          return { value: 'value' in element ? element.value : undefined, text: element.textContent?.trim().slice(0, 2000), displayed };
        });
      }
    }
  } catch (error) { observations.captureLimitation = error.message; }
  attempt.actualFailureObservations = observations;
}
async function failureFeedback(product, attempt, findings) {
  const failures = attempt.tests.filter(item => item.passed === false).map(item => item.name).join('\n');
  const actual = attempt.actualFailureObservations;
  const runtime = actual ? '\n\nActual observations from this saved result browser case:\n' + boundedText(JSON.stringify(actual), 3000) : '';
  const source = findings.length ? '\n\nSeparate read-only source findings (not browser-verified; original source SHA256 ' + attempt.originalOutputSha256 + '):\n' + findings.join('\n') : '';
  const full = 'Actual browser review found these failures:\n' + failures + runtime + source + '\n\nRepair the causes and return the complete corrected product. Do not claim checks passed before they run.';
  if (Buffer.byteLength(full) <= 7500) return full;
  const file = product.id + '-v' + attempt.number + '-complete-qa-feedback.txt';
  await writeFile(join(output, file), full);
  attempt.feedbackExcerpt = { completeFile: file, completeSha256: sha256(full), excerptedForUiByteLimit: true };
  return boundedText(full, 7300) + '\n[QA feedback excerpt shortened for the input limit; complete observations are preserved in evidence.]';
}
async function appendKnownLateDiagnosticFeedback() {
  if (!requestedFresh.has('inventory')) return;
  let observation;
  try { observation = JSON.parse(await readFile(join(output, 'inventory-v2-later-diagnostic-review.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  const product = evidence.products.find(item => item.id === 'inventory');
  const attempt = product?.attempts.find(item => item.originalOutputSha256 === observation.sourceSha256);
  if (!attempt || attempt.laterDiagnosticFeedbackRecorded) return;
  assert.equal(observation.includedInOriginalV2Feedback, false);
  assert.equal(observation.generatedSourceEdited, false);
  assert.ok(typeof observation.actualRuntimeDiagnostic === 'string' && observation.actualRuntimeDiagnostic.length <= 1000);
  const content = 'Later browser review of the original saved failure screenshot found this actual preview runtime diagnostic: ' + observation.actualRuntimeDiagnostic + '. This observation was discovered AFTER version3 had already been requested; it was NOT part of the original generic version2 feedback and was NOT supplied to that running request. The failure followed filling SKU, name and quantity5 and pressing Enter; inventory-count remained0 instead1. The original source remains unchanged (SHA256 ' + observation.sourceSha256 + ').';
  await feedback(product, attempt, content, 'changes_requested');
  attempt.laterDiagnosticFeedbackRecorded = { at: new Date().toISOString(), source: 'inventory-v2-later-diagnostic-review.json', preservesEarlierFeedback: true };
  await checkpoint();
}
async function reviewAttempt(product, attempt) {
  const checkboxContinuation = process.env.AMP_DESKTOP_TEST_PRODUCTS_CONTINUE_CHECKBOX === '1' && product.id === 'taskboard' && attempt.failureCategory === 'harness_or_platform' && attempt.failure?.includes('Clicking the checkbox did not change its state');
  if (checkboxContinuation) {
    await verifyStoredAttempt(product, attempt);
    attempt.previousReviewEvidence ??= [];
    attempt.previousReviewEvidence.push({ tests: attempt.tests, failure: attempt.failure, failureCategory: attempt.failureCategory, observations: attempt.actualFailureObservations, classification: 'No trusted receipt was captured by the previous naked check; continuation obtains native event evidence before assigning product blame.' });
    attempt.tests = attempt.tests.filter(item => item.passed === true);
    attempt.continueAfterCheckboxTransport = true;
    delete attempt.failureCategory; delete attempt.failure;
  }
  if (attempt.passed === true && attempt.persistedState) {
    if (attempt.reviewedOnCompiledMainSha256) assert.equal(attempt.reviewedOnCompiledMainSha256, evidence.launches.at(-1).compiledMainSha256, 'A previously passed partial review needs explicit revalidation after an application build change.');
    const actual = await api('/api/projects/' + product.projectId);
    const recorded = new Set(product.attempts.map(item => item.runId));
    assert.ok(!actual.runs.some(item => item.workerId === product.workerId && !recorded.has(item.id)), 'An already-sent unrecorded revision must be recovered before any duplicate inference.');
    await verifyStoredAttempt(product, attempt);
    const { frame } = await selectResult(product, attempt);
    await verifyPersisted(attempt, frame);
    attempt.positiveReviewResume = { at: new Date().toISOString(), originalFirstUseChecksPreserved: true, persistedUiRechecked: true };
    await checkpoint();
    return true;
  }
  assert.ok(!(attempt.failureCategory === 'harness_or_platform' && attempt.lastAction), 'A prior interrupted UI review needs explicit state-preserving QA recovery; do not replay first-use mutations against its existing data.');
  if (!checkboxContinuation) attempt.tests = [];
  const source = await readFile(join(output, attempt.originalOutputFile), 'utf8');
  if (attempt.adoptedKind !== 'code' || !/<\/html>/i.test(source) || source.includes('[Display output truncated.]')) {
    attempt.tests.push({ name: 'A complete previewable HTML product was returned', passed: false });
    attempt.passed = false; attempt.failureCategory = 'generated_artifact';
    await selectResult(product, attempt, false); await captureFailureObservations(product, attempt, null, evidence.rendererErrors.length);
    await checkpoint(); return false;
  }
  const { frame, iframe } = await selectResult(product, attempt);
  const capability = await frame.evaluate(() => window.OfficePreviewCapabilities?.persistentLocalStorage === true);
  assert.ok(capability, 'The platform must supply its secure persistent preview storage before this product review can run.');
  const errorsBefore = evidence.rendererErrors.length;
  try {
    const flow = product.id === 'taskboard' ? taskboardFlow : product.id === 'inventory' ? inventoryFlow : csvFlow;
    await flow(product, attempt, frame);
    await sharedQuality(product, attempt, frame, iframe);
    await waitForDurableState(product, attempt, frame);
    await tab(product.projectId, 'Agents');
    const reopened = await selectResult(product, attempt);
    await verifyPersisted(attempt, reopened.frame);
    quality(attempt, evidence.rendererErrors.length === errorsBefore, 'Using the actual generated product caused no uncaught renderer exception');
    attempt.passed = true;
    attempt.reviewedOnCompiledMainSha256 = evidence.launches.at(-1).compiledMainSha256;
  } catch (error) {
    attempt.passed = false; attempt.failure = error.stack;
    attempt.failureCategory = error.name === 'GeneratedProductFailure' || error.name === 'AssertionError' || error.name === 'TimeoutError' ? 'generated_artifact' : 'harness_or_platform';
    if (!attempt.tests.some(item => item.passed === false)) attempt.tests.push({ name: error.message, passed: false });
    await captureFailureObservations(product, attempt, frame, errorsBefore);
    await page.screenshot({ path: join(output, product.id + '-v' + attempt.number + '-failure.png'), animations: 'disabled', timeout: 10000 }).catch(() => {});
  }
  await checkpoint(); return attempt.passed;
}

async function waitCompletedRun(productId, runId) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const run = (await api('/api/projects/' + productId + '/runs/' + runId)).run;
    if (['completed', 'failed', 'cancelled'].includes(run.status)) { assert.equal(run.status, 'completed', run.error ?? 'The actual local run failed.'); return run; }
    await sleep(1000);
  }
  throw new Error('The actual local run exceeded its explicit deadline.');
}
async function addExplicitRefiner(product, spec, chosenModel, title = 'Coder Refiner', instructionOverride) {
  const local = (await api('/api/desktop/status')).providers.find(item => item.provider === 'ollama');
  check(local?.status === 'ready' && local.models.includes(chosenModel), spec.name + ': the explicitly chosen alternate Refiner model is already installed');
  const before = await api('/api/projects/' + product.projectId);
  const oldIds = new Set(before.workers.map(item => item.id));
  const previous = before.workers.find(item => item.id === product.workerId);
  assert.ok(previous);
  await tab(product.projectId, 'Agents');
  await page.getByRole('button', { name: 'Add agent', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const name = spec.name + ' ' + title;
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByRole('tab', { name: 'Instructions', exact: true }).click();
  await dialog.getByRole('textbox', { name: /^Instructions/ }).fill(instructionOverride ?? commonBrief + '\n\n' + spec.brief);
  await dialog.getByRole('tab', { name: 'AI model', exact: true }).click();
  await dialog.getByRole('combobox', { name: /^Provider connection/ }).selectOption(product.connectionId);
  const choices = dialog.getByRole('listbox', { name: 'Available models for this agent', exact: true });
  if (!(await choices.locator('option').evaluateAll(options => options.map(option => option.value))).includes(chosenModel)) {
    await dialog.getByRole('button', { name: 'Refresh available models', exact: true }).click();
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline && !(await choices.locator('option').evaluateAll(options => options.map(option => option.value))).includes(chosenModel)) await sleep(100);
  }
  await choices.selectOption(chosenModel);
  await dialog.getByRole('button', { name: 'Add agent', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  const detail = await api('/api/projects/' + product.projectId);
  const refiner = detail.workers.find(item => item.name === name && !oldIds.has(item.id));
  check(refiner?.model === chosenModel && refiner.reportingManagerId === product.managerId && detail.workers.find(item => item.id === previous.id)?.model === previous.model, spec.name + ': a real new Refiner joins the same Manager while the original Builder keeps its model');
  product.primaryWorkerId ??= previous.id; product.primaryModel ??= previous.model;
  product.agentChoices ??= [];
  product.agentChoices.push({ method: 'actual_add_agent_and_explicit_model_selection', previousWorkerId: previous.id, previousModel: previous.model, workerId: refiner.id, model: refiner.model, at: new Date().toISOString() });
  product.workerId = refiner.id; product.model = refiner.model; product.refinerWorkerId = refiner.id;
  await checkpoint();
}
async function sourceFindings(attempt) {
  try {
    const source = await readFile(join(output, 'static-source-findings.json'), 'utf8');
    const document = JSON.parse(source);
    assert.equal(document.format, 1);
    const findings = document.findingsByOriginalSha256?.[attempt.originalOutputSha256] ?? [];
    assert.ok(Array.isArray(findings) && findings.every(item => typeof item === 'string' && item.length <= 2000));
    const metadataFile = 'static-source-findings-' + sha256(source) + '.json';
    await writeFile(join(output, metadataFile), source);
    attempt.staticSourceReview = { method: 'read-only actual-source review; not browser verification', sourceSha256: attempt.originalOutputSha256, metadataFile, metadataFileSha256: sha256(source), findings };
    return findings;
  } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
async function requestResultRevision(product, previous, improvement, plannedTaskboard = false, reference = previous) {
  await selectResult(product, reference, false);
  await page.getByRole('button', { name: 'Request a revision', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: 'Request a revision', exact: true });
  await dialog.getByRole('combobox', { name: /^Revision agent/ }).selectOption(product.workerId);
  await dialog.getByLabel('Requested improvement', { exact: true }).fill(improvement);
  const pending = page.waitForResponse(response => new URL(response.url()).pathname === '/api/projects/' + product.projectId + '/workers/' + product.workerId + '/messages' && response.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Send revision request', exact: true }).click();
  const response = await pending;
  assert.ok(response.ok(), 'The actual in-product revision request must succeed.');
  const payload = await response.json();
  assert.ok(payload.run?.id, 'The revision UI must return its actual new chat run.');
  const actualRequest = response.request().postDataJSON();
  assert.equal(typeof actualRequest.content, 'string');
  await dialog.waitFor({ state: 'detached' });
  const number = product.attempts.length + 1, title = product.name + ' — actual AI version ' + number;
  const attempt = { number, title, runId: payload.run.id, taskId: null, source: 'owner_revision_chat', replacesResultId: previous.resultId, revisionReferenceResultId: reference.resultId, requestedImprovement: improvement, revisionRequestSha256: sha256(actualRequest.content), revisionRequestBytes: Buffer.byteLength(actualRequest.content), referenceExcerptTruncated: actualRequest.content.includes('[Reference excerpt truncated; do not assume the omitted source was reviewed.]'), tests: [], passed: null };
  product.attempts.push(attempt); await checkpoint();
  const run = await waitCompletedRun(product.projectId, payload.run.id);
  check(run.runtime === 'ollama' && run.model === productModel(product) && run.workerId === product.workerId && run.taskId === null, title + ': the real revision uses the explicitly chosen worker/model chat, not a fabricated approved task');
  Object.assign(attempt, { runStatus: run.status, error: run.error, runtime: run.runtime, model: run.model, workerId: run.workerId, provider: run.provider, originalOutputSha256: sha256(run.output), originalOutputFile: product.id + '-v' + number + '-actual-model-response.txt' });
  await writeFile(join(output, attempt.originalOutputFile), run.output);
  await tab(product.projectId, 'Results');
  await page.getByRole('button', { name: /^Agent outputs/ }).click();
  const card = page.locator('.run-output-card[data-run-id="' + run.id + '"]');
  await card.getByRole('button', { name: 'Save as result', exact: true }).click();
  dialog = page.getByRole('dialog');
  check(await dialog.getByRole('textbox', { name: /^Content \/ source/ }).inputValue() === run.output, title + ': revision adoption keeps the exact real model response');
  attempt.adoptedKind = await dialog.getByRole('combobox', { name: 'Kind', exact: true }).inputValue();
  await dialog.getByRole('textbox', { name: 'Title', exact: true }).fill(title);
  await dialog.getByLabel('Replaces result', { exact: true }).selectOption(previous.resultId);
  await dialog.getByRole('button', { name: 'Save result', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  const saved = (await api('/api/projects/' + product.projectId + '/results')).results.find(item => item.title === title);
  check(saved?.runId === run.id && saved.taskId === null && saved.workerId === product.workerId && saved.content === run.output && saved.supersedesResultId === previous.resultId, title + ': owner explicitly links the new original artifact to its predecessor');
  Object.assign(attempt, { resultId: saved.id, savedStatus: saved.status, savedContentSha256: sha256(saved.content) });
  if (plannedTaskboard) { product.requireClearCompleted = true; product.plannedRevisionRequested = true; }
  await checkpoint(); return attempt;
}
async function reviewProduct(product, spec) {
  if (product.id === 'csv' && recoverCsvTimeout && !product.csvTimeoutRecovery) {
    const terminal = product.latestTerminalGeneration;
    assert.ok(terminal && terminal.status === 'cancelled' && terminal.runId === product.attempts.at(-1).runId, 'Fresh CSV recovery requires its preserved actual cancelled generation.');
    const owner = JSON.parse(await readFile(join(output, 'csv-v7-current-owner-brief.json'), 'utf8'));
    assert.equal(owner.model, model); assert.equal(owner.oldSourceSupplied, false); assert.equal(owner.privateHistorySupplied, false);
    const currentSpec = { ...spec, commonBrief: owner.commonBrief, brief: owner.brief };
    const fullBrief = currentSpec.commonBrief + '\n\n' + currentSpec.brief;
    assert.ok(Buffer.byteLength(fullBrief) <= 10000 && fullBrief.includes('name,quantity,unit_price'));
    const predecessor = [...product.attempts].reverse().find(item => item.resultId); assert.ok(predecessor);
    await verifyStoredAttempt(product, predecessor);
    await addExplicitRefiner(product, currentSpec, model, 'Fresh CSV Builder', fullBrief);
    check((await api('/api/projects/' + product.projectId + '/workers/' + product.workerId + '/messages')).messages.length === 0, 'The fresh CSV timeout recovery Builder starts with zero private history');
    product.csvTimeoutRecovery = { phase: 'fresh_worker_selected', workerId: product.workerId, model, priorTerminalOutcome: { ...terminal }, predecessorResultId: predecessor.resultId, predecessorRawSha256: predecessor.originalOutputSha256, fullCurrentBriefSha256: sha256(fullBrief), oldSourceSupplied: false, privateHistorySupplied: false };
    await checkpoint();
  }
  if (product.id === 'csv' && recoverCsvTimeout && product.csvTimeoutRecovery?.phase === 'fresh_worker_selected') {
    const recovery = product.csvTimeoutRecovery;
    let adopted = product.attempts.find(item => item.workerId === recovery.workerId && item.resultId);
    if (!adopted) {
      const actual = await api('/api/projects/' + product.projectId);
      assert.ok(!actual.runs.some(item => item.workerId === recovery.workerId) && !actual.tasks.some(item => item.workerId === recovery.workerId), 'Recover any already-created CSV recovery task/run before duplicating owner intent.');
      const owner = JSON.parse(await readFile(join(output, 'csv-v7-current-owner-brief.json'), 'utf8'));
      assert.equal(sha256(owner.commonBrief + '\n\n' + owner.brief), recovery.fullCurrentBriefSha256);
      adopted = await generate(product, { ...spec, commonBrief: owner.commonBrief, brief: owner.brief }, product.attempts.length + 1, undefined, recovery.predecessorResultId);
    }
    Object.assign(recovery, { phase: 'actual_response_adopted', runId: adopted.runId, resultId: adopted.resultId });
    product.terminalGenerationHistory ??= [];
    if (!product.terminalGenerationHistory.some(item => item.runId === recovery.priorTerminalOutcome.runId)) product.terminalGenerationHistory.push(recovery.priorTerminalOutcome);
    delete product.latestTerminalGeneration; delete product.exhaustedRepairBudget;
    await checkpoint();
  }
  if (product.latestTerminalGeneration) {
    const last = product.attempts.at(-1), actual = (await api('/api/projects/' + product.projectId + '/runs/' + last.runId)).run;
    assert.ok(['failed', 'cancelled'].includes(actual.status) && actual.id === product.latestTerminalGeneration.runId && sha256(actual.output) === last.originalOutputSha256);
    check(last.resultId == null && last.passed === false && product.passed === false, spec.name + ': the actual terminal incomplete generation remains unadopted and unaccepted without a duplicate request');
    return;
  }
  if (product.passed) {
    const accepted = product.attempts.find(item => item.number === product.acceptedAttempt && item.resultId === product.acceptedResultId);
    assert.ok(accepted, 'An accepted checkpoint must retain its exact accepted artifact.');
    await verifyStoredAttempt(product, accepted);
    const { frame } = await selectResult(product, accepted);
    await verifyPersisted(accepted, frame);
    const saved = (await api('/api/projects/' + product.projectId + '/results')).results.find(item => item.id === accepted.resultId);
    check(saved?.status === 'accepted', product.name + ': resumed acceptance rechecks original source and actual persisted user data without replaying empty-state mutations');
    return;
  }
  let attempt = product.attempts.at(-1);
  let repairs = product.repairs ?? 0;
  const measuredKey = 'measuredV' + finishSourceVersion + 'Correction';
  const measuredOwnerFile = product.id + '-v' + finishSourceVersion + '-targeted-owner-request.json';
  if (finishProducts.has(product.id) && !product[measuredKey]) {
    const owner = JSON.parse(await readFile(join(output, measuredOwnerFile), 'utf8'));
    const diagnosticText = await readFile(join(output, owner.diagnosticFile), 'utf8'), diagnostic = JSON.parse(diagnosticText);
    assert.equal(owner.sourceRawSha256, attempt.originalOutputSha256); assert.equal(diagnostic.sourceRawSha256, attempt.originalOutputSha256);
    assert.equal(diagnostic.modelOutputModified, false); assert.equal(diagnostic.fullAppE2E, false); assert.equal(diagnostic.sqlitePersistenceTested, false); assert.equal(diagnostic.providerCalls, 0);
    assert.equal(attempt.feedback?.decision, 'changes_requested'); assert.equal(attempt.number, finishSourceVersion); assert.equal(product.model, model);
    assert.ok(typeof owner.improvement === 'string' && owner.improvement.length <= 4000);
    if (owner.refinerModel) {
      assert.equal(owner.refinerModel, refinerUpgradeModel, 'Use only the explicitly authorized installed alternate model.');
      await addExplicitRefiner(product, spec, owner.refinerModel, owner.workerTitle);
      check((await api('/api/projects/' + product.projectId + '/workers/' + product.workerId + '/messages')).messages.length === 0, 'The measured alternate Refiner starts with zero private history');
    }
    product[measuredKey] = { phase: 'owner_revision_ready', referenceResultId: attempt.resultId, sourceRawSha256: attempt.originalOutputSha256, workerId: product.workerId, model: product.model, ownerImprovementSha256: sha256(owner.improvement), diagnosticSha256: sha256(diagnosticText), scope: 'precise measured v' + finishSourceVersion + ' findings; preserve working behavior and provenance' };
    await checkpoint();
  }
  if (finishProducts.has(product.id) && product[measuredKey]?.phase === 'owner_revision_ready') {
    const pending = product[measuredKey], actual = await api('/api/projects/' + product.projectId), known = new Set(product.attempts.map(item => item.runId));
    assert.ok(!actual.runs.some(item => item.workerId === pending.workerId && !known.has(item.id)), 'Recover any unrecorded measured correction before duplicate inference.');
    const adopted = product.attempts.find(item => item.source === 'owner_revision_chat' && item.replacesResultId === pending.referenceResultId && item.workerId === pending.workerId && item.resultId);
    if (adopted) attempt = adopted;
    else {
      const owner = JSON.parse(await readFile(join(output, measuredOwnerFile), 'utf8'));
      assert.equal(sha256(owner.improvement), pending.ownerImprovementSha256);
      const reference = product.attempts.find(item => item.resultId === pending.referenceResultId); assert.ok(reference);
      attempt = await requestResultRevision(product, reference, owner.improvement, product.id === 'taskboard');
    }
    Object.assign(pending, { phase: 'actual_response_adopted', runId: attempt.runId, resultId: attempt.resultId });
    delete product.exhaustedRepairBudget; await checkpoint();
  }
  if (finalCorrections.has(product.id) && !product.finalRefinerCorrection) {
    const owner = JSON.parse(await readFile(join(output, product.id + '-v5-final-owner-request.json'), 'utf8'));
    const diagnosticText = await readFile(join(output, owner.diagnosticFile), 'utf8'), diagnostic = JSON.parse(diagnosticText);
    assert.equal(owner.sourceRawSha256, attempt.originalOutputSha256); assert.equal(diagnostic.sourceRawSha256, attempt.originalOutputSha256);
    assert.equal(diagnostic.modelOutputModified, false); assert.equal(diagnostic.fullAppE2E, false); assert.equal(diagnostic.sqlitePersistenceTested, false); assert.equal(diagnostic.providerCalls, 0);
    assert.equal(attempt.feedback?.decision, 'changes_requested'); assert.equal(owner.model, model);
    assert.ok(typeof owner.improvement === 'string' && owner.improvement.length <= 6000);
    await addExplicitRefiner(product, spec, owner.model, owner.workerTitle);
    check((await api('/api/projects/' + product.projectId + '/workers/' + product.workerId + '/messages')).messages.length === 0, spec.name + ': the final explicitly selected4B Refiner starts with no private history');
    product.finalRefinerCorrection = { phase: 'owner_revision_ready', referenceResultId: attempt.resultId, sourceRawSha256: attempt.originalOutputSha256, workerId: product.workerId, model: product.model, ownerImprovementSha256: sha256(owner.improvement), diagnosticSha256: sha256(diagnosticText), scope: 'independent isolated browser observations; no fullApp/SQLite claim' };
    await checkpoint();
  }
  if (finalCorrections.has(product.id) && product.finalRefinerCorrection?.phase === 'owner_revision_ready') {
    const pending = product.finalRefinerCorrection, actual = await api('/api/projects/' + product.projectId), known = new Set(product.attempts.map(item => item.runId));
    assert.ok(!actual.runs.some(item => item.workerId === pending.workerId && !known.has(item.id)), 'Recover any unrecorded final revision before duplicate inference.');
    const adopted = product.attempts.find(item => item.source === 'owner_revision_chat' && item.replacesResultId === pending.referenceResultId && item.workerId === pending.workerId && item.resultId);
    if (adopted) attempt = adopted;
    else {
      const owner = JSON.parse(await readFile(join(output, product.id + '-v5-final-owner-request.json'), 'utf8'));
      assert.equal(sha256(owner.improvement), pending.ownerImprovementSha256);
      const reference = product.attempts.find(item => item.resultId === pending.referenceResultId); assert.ok(reference);
      attempt = await requestResultRevision(product, reference, owner.improvement, product.id === 'taskboard');
    }
    Object.assign(pending, { phase: 'actual_response_adopted', runId: attempt.runId, resultId: attempt.resultId });
    delete product.exhaustedRepairBudget; await checkpoint();
  }
  if (product.targetedProductCorrection?.phase === 'owner_revision_ready') {
    const pending = product.targetedProductCorrection;
    const actual = await api('/api/projects/' + product.projectId), knownIds = new Set(product.attempts.map(item => item.runId));
    assert.ok(!actual.runs.some(item => item.workerId === product.workerId && !knownIds.has(item.id)), 'An unrecorded already-sent correction must be recovered before retrying its owner intent.');
    const adopted = product.attempts.find(item => item.source === 'owner_revision_chat' && item.replacesResultId === pending.referenceResultId && item.resultId);
    if (adopted) { Object.assign(pending, { phase: 'actual_response_adopted', runId: adopted.runId, resultId: adopted.resultId }); delete product.exhaustedRepairBudget; attempt = adopted; }
    else {
      const owner = JSON.parse(await readFile(join(output, product.id + '-v4-correction-owner-request.json'), 'utf8'));
      if (pending.ownerImprovementSha256) assert.equal(pending.ownerImprovementSha256, sha256(owner.improvement), 'Retry only the same intended owner correction.');
      product.correctionUnsentRetries ??= []; product.correctionUnsentRetries.push({ ...pending, reason: 'No new actual worker run exists; retry the unsent same owner intent.' });
      delete product.targetedProductCorrection;
    }
    await checkpoint();
  }
  if (productCorrections.has(product.id) && !product.targetedProductCorrection) {
    const owner = JSON.parse(await readFile(join(output, product.id + '-v4-correction-owner-request.json'), 'utf8'));
    const diagnosticText = await readFile(join(output, owner.diagnosticFile), 'utf8');
    const diagnostic = JSON.parse(diagnosticText);
    assert.equal(owner.sourceRawSha256, attempt.originalOutputSha256); assert.equal(diagnostic.sourceRawSha256, attempt.originalOutputSha256);
    assert.equal(diagnostic.fullAppE2E, false); assert.equal(diagnostic.sqlitePersistenceTested, false); assert.equal(diagnostic.providerCalls, 0);
    assert.ok(typeof owner.improvement === 'string' && owner.improvement.length <= 6000);
    assert.equal(attempt.feedback?.decision, 'changes_requested');
    const actual = await api('/api/projects/' + product.projectId), known = new Set(product.attempts.map(item => item.runId));
    assert.ok(!actual.runs.some(item => item.workerId === product.workerId && !known.has(item.id)), 'Recover any already-sent correction before duplicate inference.');
    product.targetedProductCorrection = { referenceResultId: attempt.resultId, sourceRawSha256: attempt.originalOutputSha256, ownerImprovementSha256: sha256(owner.improvement), independentDiagnosticSha256: sha256(diagnosticText), scope: 'isolated headless browser, no fullApp/SQLite claim', phase: 'owner_revision_ready' };
    await checkpoint();
    attempt = await requestResultRevision(product, attempt, owner.improvement);
    Object.assign(product.targetedProductCorrection, { phase: 'actual_response_adopted', runId: attempt.runId, resultId: attempt.resultId });
    delete product.exhaustedRepairBudget;
    await checkpoint();
  }
  if (product.id === 'taskboard' && targetedTaskboard && !product.targetedTaskboardCorrection) {
    assert.equal(attempt.feedback?.decision, 'changes_requested', 'The targeted correction references the actual failed owner-reviewed artifact.');
    const diagnosticSource = await readFile(join(output, 'taskboard-v4-independent-browser-evidence.json'), 'utf8');
    const diagnostic = JSON.parse(diagnosticSource);
    assert.equal(diagnostic.sourceRawSha256, attempt.originalOutputSha256);
    assert.equal(diagnostic.fullAppE2E, false); assert.equal(diagnostic.sqlitePersistenceTested, false); assert.equal(diagnostic.providerCalls, 0);
    const actual = await api('/api/projects/' + product.projectId);
    const recorded = new Set(product.attempts.map(item => item.runId));
    assert.ok(!actual.runs.some(item => item.workerId === product.workerId && !recorded.has(item.id)), 'Recover an already-sent revision before creating another model request.');
    const improvement = [
      'Correct this failed v4 and add the planned Clear completed feature. It has not been accepted. Return one complete standalone HTML document, preserving ALL existing public IDs and requirements, no explanation or copied request. Target about6000bytes without dropping functionality.',
      'Actual full-app browser evidence: native trusted checkbox clicks work, but unchecking the only Done task renders ALL rows while the selector remains Done. Use ONE rendering path that always reads the current filter after EVERY add/toggle/clear and after filter changes; never patch only that one path.',
      'Independent isolated browser checks of this exact source (no fullApp/SQLite claim) also found: padded title retained in storage/DOM; invalid→valid Add leaves stale validation until its timer;200-character unbroken title causes scrollWidth1734 at375px; validation contrast4.027 and placeholder2.742; filter lacks accessible nameסינון. Normalize stored titles once when creating them, clear validation on successful add, wrap arbitrary long user text without rejecting/truncating it, and add proper input/filter labels.',
      'Use solid white/light surfaces, dark #222 text, readable placeholder #595959 at full opacity, error #b91c1c, and purple accents with readable button text. Preserve visible keyboard focus. Show a clear empty-list message instead of a blank area.',
      'Add button id clear-completed with text ניקוי משימות שהושלמו. It removes ONLY completed tasks, retains all open tasks, persists the change and renders with the currently selected filter. Retain Enter/Add, All/Open/Done, literal markup text, validation, JSON localStorage persistence and responsive375px behavior. Do not claim tests ran or a result was accepted.',
    ].join('\n\n');
    product.targetedTaskboardCorrection = { referenceResultId: attempt.resultId, referenceSourceSha256: attempt.originalOutputSha256, independentDiagnosticSha256: sha256(diagnosticSource), independentScope: 'isolated browser/ephemeral state; no SQLite/fullApp claim', phase: 'owner_revision_ready' };
    await checkpoint();
    attempt = await requestResultRevision(product, attempt, improvement, true);
    Object.assign(product.targetedTaskboardCorrection, { phase: 'actual_response_adopted', runId: attempt.runId, resultId: attempt.resultId });
    delete product.exhaustedRepairBudget;
    await checkpoint();
  }
  if (product.freshSpecRebuild?.phase === 'fresh_worker_selected') {
    assert.ok(attempt.workerId === product.freshSpecRebuild.workerId && attempt.resultId, 'An interrupted fresh-build transaction requires explicit QA recovery before any duplicate task or inference.');
    Object.assign(product.freshSpecRebuild, { phase: 'actual_response_adopted', runId: attempt.runId, resultId: attempt.resultId });
  }
  if (requestedFresh.has(product.id) && !product.freshSpecRebuild) {
    check(attempt.feedback?.decision === 'changes_requested', spec.name + ': a fresh rebuild retains the rejected predecessor and its actual owner decision');
    const previous = attempt;
    const completeSpec = freshSpec(spec);
    const brief = commonBrief + '\n\n' + completeSpec.brief;
    await writeFile(join(output, product.id + '-fresh-complete-brief.txt'), brief);
    await addExplicitRefiner(product, completeSpec, freshModel, 'Concise Builder');
    const messages = (await api('/api/projects/' + product.projectId + '/workers/' + product.workerId + '/messages')).messages;
    check(messages.length === 0, spec.name + ': the explicitly selected fresh Builder has no private chat history');
    product.freshSpecRebuild = { model: freshModel, workerId: product.workerId, priorResultId: previous.resultId, priorSourceSupplied: false, privateHistorySupplied: false, completeBriefSha256: sha256(brief), targetOutputBytes: 6000, previousBoundedRepairs: repairs, previousBudgetExhausted: !!product.exhaustedRepairBudget, phase: 'fresh_worker_selected' };
    delete product.exhaustedRepairBudget;
    await checkpoint();
    attempt = await generate(product, completeSpec, product.attempts.length + 1, undefined, previous.resultId);
    Object.assign(product.freshSpecRebuild, { phase: 'actual_response_adopted', runId: attempt.runId, resultId: attempt.resultId, actualOutputBytes: Buffer.byteLength(await readFile(join(output, attempt.originalOutputFile))) });
    await checkpoint();
  } else if (product.exhaustedRepairBudget && (!requestedFresh.has(product.id) || product.freshSpecRebuild)) {
    check(attempt.passed === false && attempt.feedback?.decision === 'changes_requested', spec.name + ': previously exhausted negative outcome is retained without replaying first-use mutations');
    return;
  }
  if (product.id === 'taskboard' && product.refinerWorkerId && repairs === 1 && product.attempts.length === 1 && attempt.feedback?.decision === 'changes_requested') {
    check(process.env.AMP_DESKTOP_TEST_PRODUCTS_RESUME_REVISION === '1', 'Resuming the failed pre-send revision selector needs explicit QA recovery opt-in');
    check(evidence.previousFailures?.some(item => item.failure?.includes("getByLabel('Revision agent'")), 'This recovery is limited to the recorded pre-send implicit-label selector mismatch');
    const actual = await api('/api/projects/' + product.projectId);
    check(!actual.runs.some(item => item.workerId === product.refinerWorkerId), 'The actual Refiner has no prior run to duplicate after the pre-send selector failure');
    evidence.harnessRecoveries ??= [];
    evidence.harnessRecoveries.push({ category: 'implicit_label_selector_before_send', resultId: attempt.resultId, workerId: product.refinerWorkerId, existingRefinerRuns: 0, action: 'resume intended owner revision without replaying product input or clearing its data' });
    attempt = await requestResultRevision(product, attempt, 'Repair the observed browser failure and the separately labelled source findings in the saved owner feedback. Retain every original public control ID and product requirement from your instructions. Return the full corrected standalone HTML document only; no claims of tests you did not execute.');
  }
  while (true) {
    const passed = await reviewAttempt(product, attempt);
    if (passed && product.id === 'taskboard' && !product.plannedRevisionRequested) {
      const content = 'Automated browser checks passed for the base task board, including persistence and isolation. New owner improvement requested: add Clear completed without removing open tasks; preserve the existing working UI and storage behavior.';
      await feedback(product, attempt, content, 'changes_requested');
      const improvement = 'Keep every existing task-board requirement. Add a button with id clear-completed and visible text ניקוי משימות שהושלמו. Clicking it removes only completed tasks, retains all open tasks, updates every filter and persists that change. Return the full standalone HTML document only, below 12000 characters. Preserve all existing public control IDs and continue ordinary localStorage JSON persistence.';
      attempt = await requestResultRevision(product, attempt, improvement, true);
      continue;
    }
    if (passed) {
      await feedback(product, attempt, 'Actual browser QA passed: create/update, validation, persistence, narrow preview and isolation were exercised. This acceptance concerns the tested functions; the original generated source and run provenance were preserved.', 'accepted');
      product.passed = true; product.acceptedResultId = attempt.resultId;
      product.acceptedAttempt = attempt.number; await checkpoint(); return;
    }
    if (attempt.failureCategory !== 'generated_artifact') throw new Error(product.name + ': a harness/platform issue must be repaired without asking the model to disguise it.');
    const findings = await sourceFindings(attempt);
    const content = await failureFeedback(product, attempt, findings);
    await feedback(product, attempt, content, 'changes_requested');
    if (product.id === 'taskboard' && refinerModel && !product.refinerWorkerId && repairs === 0) {
      await addExplicitRefiner(product, spec, refinerModel);
      repairs += 1; product.repairs = repairs;
      attempt = await requestResultRevision(product, attempt, 'Repair the observed browser failure and the separately labelled source findings in the saved owner feedback. Retain every original public control ID and product requirement from your instructions. Return the full corrected standalone HTML document only; no claims of tests you did not execute.');
      continue;
    }
    if (product.id === 'taskboard' && refinerUpgradeModel && product.refinerWorkerId && !product.refinerUpgradeUsed && repairs === 1) {
      await addExplicitRefiner(product, spec, refinerUpgradeModel, '7B Refiner');
      product.refinerUpgradeUsed = true; repairs += 1; product.repairs = repairs;
      const improvement = 'The last v2 response echoed its request and multiple documents instead of a usable HTML app. This revision deliberately references the complete original v1 source and its observed browser failure plus labelled source feedback; do not assume you reviewed all of v2. Return ONLY one complete standalone HTML document, without echoing this request, source references, analysis or multiple documents. Rebuild from these complete requirements, fixing the saved owner feedback.\n\n' + spec.brief;
      attempt = await requestResultRevision(product, attempt, improvement, false, product.attempts[0]);
      continue;
    }
    if (repairs >= 2) { product.passed = false; product.exhaustedRepairBudget = true; await checkpoint(); return; }
    repairs += 1; product.repairs = repairs;
    const original = await readFile(join(output, attempt.originalOutputFile), 'utf8');
    const currentSpec = product.requireClearCompleted ? { ...spec, brief: spec.brief + '\nAlso retain button id clear-completed that removes only completed tasks and persists that removal.' } : spec;
    attempt = await generate(product, currentSpec, product.attempts.length + 1, { feedback: content, output: original, resultId: attempt.resultId });
  }
}
async function verifyFinalIsolation() {
  for (let index = 0; index < evidence.products.length; index += 1) {
    const product = evidence.products[index], other = evidence.products[(index + 1) % evidence.products.length];
    if (!product.passed) continue;
    const statuses = await page.evaluate(async ({ projectId, resultId }) => {
      const root = '/api/projects/' + projectId + '/results/' + resultId;
      return [await fetch(root + '/preview'), await fetch(root + '/preview-state')].map(response => response.status);
    }, { projectId: other.projectId, resultId: product.acceptedResultId });
    check(statuses.every(status => status === 404), product.name + ': preview and saved state cannot be fetched through another office');
  }
}
async function verifyRestart() {
  await stop(); await launch();
  for (const product of evidence.products.filter(item => item.passed)) {
    const attempt = product.attempts.find(item => item.number === product.acceptedAttempt);
    await verifyStoredAttempt(product, attempt);
    const { frame } = await selectResult(product, attempt);
    await verifyPersisted(attempt, frame);
    const saved = (await api('/api/projects/' + product.projectId + '/results')).results.find(item => item.id === product.acceptedResultId);
    check(saved.status === 'accepted', product.name + ': owner acceptance and original content survive full application restart');
  }
}
async function configureManager(product) {
  await tab(product.projectId, 'Agents');
  const manager = (await api('/api/projects/' + product.projectId)).workers.find(item => item.id === product.managerId);
  await page.locator('.agent-card').filter({ has: page.getByRole('button', { name: manager.name, exact: true }) }).getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'Instructions', exact: true }).click();
  await dialog.getByRole('textbox', { name: /^Instructions/ }).fill('Report this office from its actual recorded evidence. Use exact result and task titles. Distinguish accepted/current deliverables, historical replacements, failed work and owner approvals. Do not invent tests, decisions, deployments or other offices. Keep the briefing under 220 words.');
  await dialog.getByRole('tab', { name: 'AI model', exact: true }).click();
  await dialog.getByRole('combobox', { name: /^Provider connection/ }).selectOption(product.connectionId);
  await dialog.getByRole('listbox', { name: 'Available models for this agent', exact: true }).selectOption(model);
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
}
async function managerBriefing(product, purpose) {
  await tab(product.projectId, 'Reports');
  const before = new Set((await api('/api/projects/' + product.projectId)).runs.map(item => item.id));
  await page.getByRole('button', { name: 'Request manager briefing', exact: true }).click();
  const detail = await api('/api/projects/' + product.projectId);
  const started = detail.runs.find(item => item.workerId === product.managerId && !before.has(item.id));
  assert.ok(started);
  const run = await waitCompletedRun(product.projectId, started.id);
  check(run.runtime === 'ollama' && run.model === model, purpose + ': only the actual configured local Manager produces the response');
  const record = { purpose, runId: run.id, output: run.output, sha256: sha256(run.output), model: run.model, status: run.status };
  evidence.managerBriefings ??= []; evidence.managerBriefings.push(record);
  await writeFile(join(output, purpose + '-actual-manager-response.txt'), run.output);
  await page.screenshot({ path: join(output, purpose + '-manager.png'), animations: 'disabled', timeout: 10000 });
  await checkpoint(); return record;
}
async function verifyManagerReporting() {
  const product = evidence.products.find(item => item.id === 'taskboard' && item.passed);
  if (!product) return;
  if (evidence.managerReportingComplete) {
    check(evidence.managerReportingComplete.acceptedResultId === product.acceptedResultId, 'The previously tested Manager briefing still belongs to this exact accepted artifact');
    const actual = await api('/api/projects/' + product.projectId);
    check(actual.approvals.find(item => item.id === evidence.pendingOwnerProposal.approvalId)?.status === 'pending', 'Resume retains the actual waiting owner proposal without repeating Manager inference');
    return;
  }
  await configureManager(product);
  const current = product.attempts.find(item => item.number === product.acceptedAttempt);
  const previous = product.attempts.find(item => item.resultId === current.replacesResultId) ?? product.attempts.find(item => item.resultId !== current.resultId && item.passed);
  const brief = await managerBriefing(product, 'accepted-product');
  check(brief.output.includes(current.title) && /accepted|מאושר|אושר/i.test(brief.output), 'The real Manager identifies the exact accepted current product');
  if (previous) {
    const old = (await api('/api/projects/' + product.projectId + '/results')).results.find(item => item.id === previous.resultId);
    check(old.supersededByResultId === current.resultId && old.status === 'changes_requested', 'Accepted replacement preserves original feedback status while explicitly marking the historical predecessor');
    const start = brief.output.indexOf(previous.title);
    const excerpt = start < 0 ? '' : brief.output.slice(Math.max(0, start - 80), start + previous.title.length + 180);
    check(!excerpt || !/still|requires?|awaits?|pending revision|needs? review/i.test(excerpt) || /historical|supersed|replac|no longer|does not require|doesn't require|not pending|not awaiting|אינו דורש|לא דורש|אינה דורשת|לא ממתין/i.test(excerpt), 'The real Manager does not turn the historical predecessor into an active revision blocker');
    await selectResult(product, previous);
    check(await page.getByRole('button', { name: 'Edit', exact: true }).isDisabled() && await page.getByRole('combobox', { name: 'Review status', exact: true }).isDisabled(), 'The superseded artifact clearly keeps historical read-only source/review controls');
    await page.getByRole('button', { name: 'Open accepted replacement', exact: true }).click();
    await page.locator('iframe[title="' + current.title + ' interactive preview"]').waitFor();
    check(await page.getByRole('heading', { name: current.title, exact: true }).count() > 0, 'The historical artifact opens its exact accepted replacement through the real UI');
  }
  await tab(product.projectId, 'Tasks');
  await page.getByRole('button', { name: 'New task', exact: true }).last().click();
  let dialog = page.getByRole('dialog');
  const title = 'QA approval — keyboard shortcut review';
  await dialog.getByLabel('Task title', { exact: true }).fill(title);
  await dialog.getByRole('textbox', { name: /^Instructions/ }).fill('Only after the owner approves, propose an accessible keyboard shortcut for the accepted task board. Wait for the concrete owner decision. Do not modify any artifact or claim code execution before approval.');
  await dialog.getByRole('combobox', { name: /^Assigned worker/ }).selectOption(product.workerId);
  await dialog.getByRole('checkbox', { name: /Request approval before running/ }).check();
  await dialog.getByRole('button', { name: 'Create task', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  let detail = await api('/api/projects/' + product.projectId);
  const task = detail.tasks.find(item => item.title === title);
  const beforeBuilder = detail.runs.filter(item => item.workerId === product.workerId).length;
  await page.getByText(title, { exact: true }).first().click();
  await page.getByRole('button', { name: 'Run task', exact: true }).click();
  const card = page.locator('.approval-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  await card.getByRole('button', { name: 'Approve task', exact: true }).waitFor();
  detail = await api('/api/projects/' + product.projectId);
  const proposal = detail.approvals.find(item => item.taskId === task.id && item.status === 'pending');
  check(!!proposal && detail.runs.filter(item => item.workerId === product.workerId).length === beforeBuilder, 'A separate pending owner proposal shows its real task/Builder without starting Builder work');
  const pending = await managerBriefing(product, 'pending-approval');
  const builder = detail.workers.find(item => item.id === product.workerId);
  check(pending.output.includes(title) && pending.output.includes(builder.name) && /approv|אישור/i.test(pending.output), 'The actual Manager names the exact waiting task, Builder and required owner approval');
  detail = await api('/api/projects/' + product.projectId);
  check(detail.approvals.find(item => item.id === proposal.id).status === 'pending' && detail.runs.filter(item => item.workerId === product.workerId).length === beforeBuilder, 'The Manager report leaves the owner proposal undecided and starts no hidden Builder run');
  evidence.pendingOwnerProposal = { projectId: product.projectId, taskId: task.id, approvalId: proposal.id, status: 'pending', decisionMade: false };
  evidence.managerReportingComplete = { acceptedResultId: product.acceptedResultId, completedAt: new Date().toISOString(), actualBriefingCount: 2 };
}

try {
  await launch();
  for (const spec of specs) {
    let product = evidence.products.find(item => item.id === spec.id);
    if (!product) product = await prepareProduct(spec);
    const chosenModel = productModel(product);
    if (product.model) assert.equal(product.model, chosenModel, 'Resume must retain each Builder model.');
    product.model = chosenModel;
    check((await api('/api/projects/' + product.projectId)).workers.find(item => item.id === product.workerId)?.model === chosenModel, spec.name + ': the actual configured Builder model matches the explicit product selection');
    if (!product.attempts.length) await generate(product, spec, 1);
    else {
      for (const attempt of product.attempts.filter(item => item.resultId)) await verifyStoredAttempt(product, attempt);
      const unfinished = product.attempts.at(-1);
      if (!unfinished.resultId) {
        if (preserveTerminalOnly) {
          const run = (await api('/api/projects/' + product.projectId + '/runs/' + unfinished.runId)).run;
          assert.ok(['failed', 'cancelled'].includes(run.status), 'Preserve-only recovery never interrupts an active run or discards a completed result.');
          const file = product.id + '-v' + unfinished.number + '-terminal-' + run.status + '-actual-partial.txt';
          await writeFile(join(output, file), run.output);
          Object.assign(unfinished, { runStatus: run.status, error: run.error, runtime: run.runtime, model: run.model, workerId: run.workerId, provider: run.provider, originalOutputSha256: sha256(run.output), originalOutputFile: file, passed: false, failureCategory: unfinished.failureCategory ?? 'provider_terminal_interruption', usableProductClaim: false });
          product.latestTerminalGeneration = { runId: run.id, status: run.status, error: run.error, number: unfinished.number, rawOutputSha256: sha256(run.output), rawOutputFile: file, adoptedAsResult: false, nextGenerationStarted: false };
          product.passed = false; product.exhaustedRepairBudget = true;
          if (product.finalRefinerCorrection?.phase === 'owner_revision_ready') Object.assign(product.finalRefinerCorrection, { phase: 'terminal_without_result', runId: run.id, terminalStatus: run.status });
          if (product.measuredV6Correction?.phase === 'owner_revision_ready') Object.assign(product.measuredV6Correction, { phase: 'terminal_without_result', runId: run.id, terminalStatus: run.status });
          if (product.measuredV7Correction?.phase === 'owner_revision_ready') Object.assign(product.measuredV7Correction, { phase: 'terminal_without_result', runId: run.id, terminalStatus: run.status });
          if (product.csvTimeoutRecovery?.phase === 'fresh_worker_selected' && product.csvTimeoutRecovery.workerId === run.workerId) Object.assign(product.csvTimeoutRecovery, { phase: 'terminal_without_result', runId: run.id, terminalStatus: run.status });
          await checkpoint();
        } else {
          await preserveInterruptedGeneration(product, unfinished);
          await generate(product, spec, product.attempts.length + 1);
        }
      }
    }
  }
  evidence.generationComplete = evidence.products.length === specs.length && evidence.products.every(product => product.attempts.some(attempt => attempt.resultId));
  evidence.latestGeneratedResponsesComplete = evidence.products.every(product => !!product.attempts.at(-1).resultId);
  if (stage === 'generate') {
    evidence.stage = 'generated-drafts-awaiting-review';
    evidence.passed = null;
    evidence.reviewNotice = 'Real model responses and original drafts are retained. No functional, persistence or quality pass is claimed by generation-only mode.';
  } else {
    evidence.stage = 'functional-review';
    await appendKnownLateDiagnosticFeedback();
    for (const spec of specs) await reviewProduct(evidence.products.find(item => item.id === spec.id), spec);
    await verifyFinalIsolation();
    await verifyRestart();
    await verifyManagerReporting();
    evidence.passed = evidence.products.every(product => product.passed);
    check(evidence.passed, 'Every actual generated product passed its complete acceptance review within the bounded repair budget');
  }
  check(evidence.modelPullRequests.length === 0, 'Product generation downloads no runtime or model weights');
  await checkpoint();
} catch (error) {
  evidence.passed = false; evidence.failure = error.stack;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'harness-failure.png'), animations: 'disabled', timeout: 10000 }).catch(() => {});
  throw error;
} finally {
  try { await stop(); } catch (error) { evidence.passed = false; evidence.cleanupFailure = error.stack; process.exitCode = 1; }
  await checkpoint();
  await writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
  console.info('Product evidence: ' + join(output, 'evidence.json'));
}
