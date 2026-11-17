import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { _electron } from 'playwright-core';
import { focusDesktopQaWindow } from './desktop-qa-focus.mjs';

// Actual default native runtimes, not protocol fixtures. This negative-path
// diagnostic must stop if a real authenticated owner becomes available.
// It never requests Codex login, inference, downloads or native permissions.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const expectedVersion = JSON.parse(await readFile(join(root, 'apps/desktop/package.json'), 'utf8')).version;
const output = process.env.AMP_NATIVE_GATES_OUTPUT ? resolve(process.env.AMP_NATIVE_GATES_OUTPUT) : await mkdtemp(join(tmpdir(), 'office-native-account-gates-'));
const inside = relative(root, output);
assert.ok(isAbsolute(inside) || inside === '..' || inside.startsWith('../'), 'Native QA output must be outside the source checkout.');
process.umask(0o077);
await mkdir(output, { recursive: true, mode: 0o700 });
const profile = await mkdtemp(join(output, 'profile-'));
const expectedMessage = 'Codex reports ChatGPT sign-in, but its native runtime did not identify the account owner. Refresh or reconnect the official native account before using this connection.';
const claudeLoginGuard = 'Anthropic provider approval is required for Claude subscription login inside this app. Open the official Claude Code tool separately.';
const evidence = {
  mode: 'actual-electron-default-native-account-negative-paths', startedAt: new Date().toISOString(),
  sourceCommitObserved: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  buildCommitProvidedByCoordinator: process.env.AMP_NATIVE_GATES_BUILD_COMMIT ?? null,
  nativeProviderLoginTested: false, paidProviderInferenceTested: false, realModelInferenceTested: false,
  ownerIdentityVerified: false, injectedCommandsOrRuntimes: false, authFilesReadOrCopied: false,
  ownerApprovalsDecided: 0, nativePermissionsDecided: 0, assertions: [], requests: [], unexpectedRequests: [],
  trustedNavigationClicks: [], rendererErrorCount: 0, cleanup: {},
};
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
evidence.harnessSourceSha256 = sha(await readFile(fileURLToPath(import.meta.url)));
const check = (condition, description) => { evidence.lastCheckAttempted = description; assert.ok(condition, description); evidence.assertions.push(description); console.info(`PASS ${description}`); };
let application, page, launcherPid;
async function api(path, method = 'GET', body) {
  return page.evaluate(async ({ path, method, body }) => {
    const response = await fetch(path, { method, credentials: 'same-origin', signal: AbortSignal.timeout(30_000), ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  }, { path, method, body });
}
async function clickNavigation(locator, label) {
  await focusDesktopQaWindow(application, page);
  await locator.evaluate(element => {
    window.__nativeGateQaClick = null;
    element.addEventListener('click', event => { window.__nativeGateQaClick = { trusted: event.isTrusted }; }, { once: true });
  });
  await locator.click({ delay: 50 });
  const received = await page.evaluate(() => window.__nativeGateQaClick);
  evidence.trustedNavigationClicks.push({ label, delivered: received?.trusted === true });
  check(received?.trusted === true, `${label} receives one trusted click without replay`);
}
async function processIdentity(pid) {
  try {
    const text = await readFile(`/proc/${pid}/stat`, 'utf8');
    const values = text.slice(text.lastIndexOf(')') + 2).split(' ');
    return { pid, parentPid: Number(values[1]), state: values[0], started: values[19] };
  } catch { return null; }
}
async function ownedProcessTree(pid) {
  // This Cloud runtime provides stat/PPID but not task/*/children. Read only
  // numeric process topology, then retain the exact owned launcher's chain.
  // No argv, environment, native auth/configuration or other process data.
  const identifiers = (await readdir('/proc')).filter(value => /^[0-9]+$/.test(value)).map(Number);
  const identities = (await Promise.all(identifiers.map(processIdentity))).filter(Boolean);
  if (!identities.some(identity => identity.pid === pid)) return [];
  const own = new Set([pid]);
  let changed;
  do {
    changed = false;
    for (const identity of identities) if (own.has(identity.parentPid) && !own.has(identity.pid)) { own.add(identity.pid); changed = true; }
  } while (changed);
  return identities.filter(identity => own.has(identity.pid));
}
try {
  check(process.platform === 'linux' && process.env.AMP_DESKTOP_TEST_X11_FOCUS === '1' && process.env.AMP_DESKTOP_TEST_SOFTWARE_GL === '1', 'Actual native GUI run explicitly uses the dedicated Linux display and software GL');
  const runtimeSource = await readFile(join(root, 'apps/desktop/src/runtimes.ts'), 'utf8');
  const compiled = await readFile(join(root, 'apps/desktop/dist/main.cjs'));
  const loginBody = runtimeSource.slice(runtimeSource.indexOf('async function login(provider: DesktopProvider)'));
  check(loginBody.indexOf(claudeLoginGuard) >= 0 && loginBody.indexOf(claudeLoginGuard) < loginBody.indexOf('statusCache = null') && compiled.includes(Buffer.from(claudeLoginGuard)), 'Source and actual compiled application contain the Claude rejection before native login actions');
  evidence.compiledMainSha256 = sha(compiled);
  evidence.runtimeSourceSha256 = sha(Buffer.from(runtimeSource));
  evidence.webAssets = [];
  async function inventory(directory, prefix = '') {
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      assert.ok(!entry.isSymbolicLink(), 'Built web assets must not be symlinks.');
      if (entry.isDirectory()) await inventory(join(directory, entry.name), prefix + entry.name + '/');
      else { const bytes = await readFile(join(directory, entry.name)); evidence.webAssets.push({ path: prefix + entry.name, bytes: bytes.length, sha256: sha(bytes) }); }
    }
  }
  await inventory(join(root, 'apps/web/dist'));
  application = await _electron.launch({ executablePath: join(root, 'node_modules/electron/dist/electron'), args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', join(root, 'apps/desktop')], env: { ...process.env, AMP_DESKTOP_DATA_DIR: profile }, timeout: 30_000 });
  launcherPid = application.process().pid;
  assert.ok(Number.isSafeInteger(launcherPid) && launcherPid > 0, 'The harness must retain its exact owned launcher PID.');
  page = await application.firstWindow({ timeout: 30_000 });
  const native = await application.evaluate(({ app, BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window?.setSize(1500, 1000); window?.show(); window?.focus(); return { version: app.getVersion(), pid: process.pid }; });
  evidence.nativeProcessIdentity = { ownedLauncherHostPid: launcherPid, mainReportedPid: native.pid };
  evidence.applicationVersion = native.version;
  check(native.version === expectedVersion, `Actual Electron application reports selected source version ${expectedVersion}`);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  page.on('pageerror', () => { evidence.rendererErrorCount++; });
  page.on('request', request => {
    const url = new URL(request.url());
    if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method())) return;
    const entry = { method: request.method(), path: url.pathname };
    if (['/api/desktop/login', '/api/desktop/connections'].includes(url.pathname)) {
      try { const provider = request.postDataJSON()?.provider; entry.provider = ['codex', 'claude-code', 'ollama'].includes(provider) ? provider : 'unknown'; } catch { entry.provider = 'unknown'; }
    }
    evidence.requests.push(entry);
    if (request.method() !== 'POST' || !['/api/projects', '/api/desktop/connections', '/api/desktop/login'].includes(url.pathname) || url.pathname === '/api/desktop/login' && entry.provider !== 'claude-code' || url.pathname === '/api/desktop/connections' && !['codex', 'claude-code'].includes(entry.provider)) evidence.unexpectedRequests.push(entry);
  });
  await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor({ timeout: 30_000 });
  const before = await api('/api/desktop/status');
  check(before.status === 200 && before.data.mode === 'desktop', 'Actual protected desktop status is available through its real native session');
  const codex = before.data.providers.find(provider => provider.provider === 'codex');
  // Stop before any connection/login endpoint if the environment is different.
  check(codex?.installed === true && codex.authenticated === false && codex.authMode === 'none' && codex.status === 'error' && codex.models.length === 0 && !codex.account && codex.message === expectedMessage, 'Observed Codex account remains unidentified and blocked; no authenticated-owner success is claimed');
  const claude = before.data.providers.find(provider => provider.provider === 'claude-code');
  check(claude?.requiresProviderApproval === true && claude.authenticated === false && claude.models.length === 0 && !claude.account, 'Actual Claude integration reports the provider-approval gate without a usable account or models');
  evidence.codex = { installed: true, authenticated: false, authMode: 'none', status: 'error', modelCount: 0, accountPresent: false, fixedMessage: expectedMessage };
  evidence.claude = { requiresProviderApproval: true, authenticated: false, modelCount: 0, accountPresent: false };
  check(before.data.permissions.length === 0 && before.data.downloads.length === 0, 'Fresh actual native state contains no permissions or downloads');
  const initialConnections = await api('/api/connections');
  check(initialConnections.status === 200 && initialConnections.data.connections.length === 0, 'Fresh QA profile starts without provider connections');
  const created = await api('/api/projects', 'POST', { name: 'NATIVE ACCOUNT NEGATIVE PATH QA', template: 'blank' });
  check(created.status === 201, 'A separate QA office is created without starting model work');
  const projectId = created.data.project.id;
  await page.evaluate(id => { location.hash = `/office/${id}/agents`; }, projectId);
  await page.getByRole('heading', { name: 'Agents', exact: true }).waitFor();
  await clickNavigation(page.getByRole('button', { name: 'Settings', exact: true }), 'Settings');
  await clickNavigation(page.getByRole('button', { name: 'AI Integration', exact: true }), 'AI Integration');
  const codexCard = page.locator('.desktop-provider-codex'), claudeCard = page.locator('.desktop-provider-claude-code');
  await codexCard.getByText(expectedMessage, { exact: true }).waitFor();
  check(await codexCard.getByText('Needs attention', { exact: true }).isVisible(), 'Actual AI Integration shows Codex needs attention with its precise native identity message');
  check(await codexCard.getByRole('button', { name: 'Use in my offices', exact: true }).count() === 0, 'Unidentified Codex cannot be added through the actual UI');
  check(await claudeCard.getByText('Requires Anthropic approval', { exact: true }).isVisible(), 'Actual Claude card displays the provider-approval requirement');
  check(await claudeCard.getByRole('button', { name: /Use in my offices|Sign in to/ }).count() === 0, 'Actual Claude card offers no subscription connection or sign-in action');
  await codexCard.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, 'actual-native-account-gates.png') });
  evidence.screenshot = 'actual-native-account-gates.png';
  const codexConnection = await api('/api/desktop/connections', 'POST', { provider: 'codex' });
  check(codexConnection.status === 409 && codexConnection.data.error?.code === 'desktop_sign_in_required', 'Actual API rejects the unidentified Codex connection without creating a provider');
  const claudeConnection = await api('/api/desktop/connections', 'POST', { provider: 'claude-code' });
  check(claudeConnection.status === 409 && claudeConnection.data.error?.code === 'provider_approval_required', 'Actual API rejects Claude connection at the provider-approval gate');
  // The production guard above throws before any auth browser/CLI callback.
  // This rejected endpoint check is not a native login attempt or sign-in proof.
  const claudeLogin = await api('/api/desktop/login', 'POST', { provider: 'claude-code' });
  check(claudeLogin.status === 503 && claudeLogin.data.error?.code === 'desktop_operation_failed', 'Actual gated Claude login endpoint rejects before external authentication');
  evidence.rejections = { codexConnection: { status: codexConnection.status, code: codexConnection.data.error.code }, claudeConnection: { status: claudeConnection.status, code: claudeConnection.data.error.code }, claudeLogin: { status: claudeLogin.status, code: claudeLogin.data.error.code } };
  const afterConnections = await api('/api/connections'), afterStatus = await api('/api/desktop/status'), detail = await api(`/api/projects/${projectId}`);
  check(afterConnections.data.connections.length === 0, 'Rejected native actions leave the actual provider connection list empty');
  check(afterStatus.data.permissions.length === 0 && afterStatus.data.downloads.length === 0, 'Rejected actions create no native permissions or downloads');
  check(detail.data.runs.length === 0 && detail.data.tasks.length === 0 && detail.data.approvals.length === 0, 'The QA office has no runs, tasks or approvals after negative-path checks');
  check(evidence.unexpectedRequests.length === 0 && evidence.rendererErrorCount === 0, 'No inference/mutation endpoint or unexpected renderer error occurred');
  evidence.gatesPassed = true;
} catch {
  evidence.failureClassification = 'actual-native-account-negative-path-not-accepted';
  process.exitCode = 1;
} finally {
  const owned = launcherPid ? await ownedProcessTree(launcherPid) : [];
  evidence.cleanup.captureMethod = 'numeric-proc-stat-parent-chain-from-owned-launcher';
  evidence.cleanup.ownedIdentities = owned.map(({ pid, started }) => ({ pid, started }));
  if (application) {
    try { await application.close(); evidence.cleanup.normalApplicationClose = true; }
    catch { evidence.cleanup.normalApplicationClose = false; process.exitCode = 1; }
  }
  const deadline = Date.now() + 5000;
  let remaining = [];
  do {
    remaining = [];
    for (const original of owned) { const current = await processIdentity(original.pid); if (current?.started === original.started && !['Z', 'X'].includes(current.state)) remaining.push(original.pid); }
    if (!remaining.length) break;
    await new Promise(done => setTimeout(done, 100));
  } while (Date.now() < deadline);
  evidence.cleanup.capturedOwnedProcesses = owned.length;
  evidence.cleanup.remainingOwnedProcesses = remaining.length;
  if (remaining.length) process.exitCode = 1;
  if (evidence.cleanup.normalApplicationClose) {
    const database = new DatabaseSync(join(profile, 'office.sqlite'), { readOnly: true });
    try {
      check(owned.some(identity => identity.pid === launcherPid) && owned.length > 1 && remaining.length === 0, 'Normal application close stops the exact owned host launcher and its captured native descendants');
      check(sha(await readFile(join(root, 'apps/desktop/dist/main.cjs'))) === evidence.compiledMainSha256, 'Actual compiled application bytes remain unchanged through this native diagnostic');
      evidence.persistedCounts = Object.fromEntries(['runs', 'external_test_runs', 'provider_connections', 'desktop_connections', 'approvals'].map(table => [table, Number(database.prepare(`SELECT count(*) AS count FROM ${table}`).get().count)]));
      check(Object.values(evidence.persistedCounts).every(count => count === 0), 'Closed QA SQLite confirms no provider connections, Office runs, external test replies or approvals');
      evidence.cleanup.databaseCountsVerified = true;
    } catch { evidence.cleanup.databaseCountsVerified = false; process.exitCode = 1; }
    finally { database.close(); }
  }
  evidence.acceptedNegativePath = evidence.gatesPassed === true && evidence.cleanup.normalApplicationClose === true && remaining.length === 0 && evidence.cleanup.databaseCountsVerified === true && process.exitCode !== 1;
  evidence.finishedAt = new Date().toISOString();
  evidence.profile = profile;
  await writeFile(join(output, 'sanitized-evidence.json'), JSON.stringify(evidence, null, 2) + '\n', { mode: 0o600 });
  console.info(JSON.stringify({ output, assertions: evidence.assertions.length, acceptedNegativePath: evidence.acceptedNegativePath === true, cleanup: evidence.cleanup, positiveOwnerAuthenticationTested: false, modelInferenceTested: false }));
}
