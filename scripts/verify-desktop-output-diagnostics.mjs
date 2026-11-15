import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { tsImport } from 'tsx/esm/api';

// Controlled protocol regression, not model inference or native sign-in proof.
// Run after desktop:build: node scripts/verify-desktop-output-diagnostics.mjs
// Every office, native job, configuration, cookie and SQLite file is newly made.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = process.env.AMP_DIAGNOSTICS_OUTPUT ? resolve(process.env.AMP_DIAGNOSTICS_OUTPUT) : await mkdtemp(join(tmpdir(), 'office-output-diagnostics-'));
const inside = relative(root, output);
assert.ok(isAbsolute(inside) || inside === '..' || inside.startsWith('../'), 'QA output must be outside the source checkout.');
process.umask(0o077);
await mkdir(output, { recursive: true, mode: 0o700 });
const profile = await mkdtemp(join(output, 'profile-'));
const metadataFile = join(profile, 'fixture-metadata.json'), logFile = join(profile, 'fixture-protocol.jsonl');
await writeFile(metadataFile, JSON.stringify({ completeText: '' }), { mode: 0o600 });
await writeFile(logFile, '', { mode: 0o600 });
const [{ loadDesktopConfiguration }, { openDesktopDatabase }, { createDesktopOffice }, { createDesktopHttpServer }, { createDesktopRuntimes }, { OfficeStore }, { managerSnapshot }] = await Promise.all([
  tsImport('../apps/desktop/src/config.ts', import.meta.url),
  tsImport('../apps/desktop/src/database.ts', import.meta.url),
  tsImport('../apps/desktop/src/office.ts', import.meta.url),
  tsImport('../apps/desktop/src/server.ts', import.meta.url),
  tsImport('../apps/desktop/src/runtimes.ts', import.meta.url),
  tsImport('../apps/office-api/src/store.ts', import.meta.url),
  tsImport('../apps/office-api/src/manager.ts', import.meta.url),
]);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const evidence = {
  mode: 'controlled-native-protocol-real-desktop-ui-sqlite', startedAt: new Date().toISOString(),
  nativeSignInTested: false, realModelInferenceTested: false, paidProviderInferenceTested: false,
  outputIsAuthoredFixture: true, ownerApprovalsDecided: 0, providerPermissionsDecided: 0,
  sourceCommitObserved: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  compiledWebSourceCommitProvidedByCoordinator: process.env.AMP_DIAGNOSTICS_BUILD_COMMIT ?? null,
  assertions: [], rendererErrors: [], forbiddenRequests: [], cleanup: {},
};
const check = (condition, name) => { assert.ok(condition, name); evidence.assertions.push(name); console.info(`PASS ${name}`); };
const webDirectory = join(root, 'apps/web/dist');
evidence.webAssets = [];
async function inventory(directory, prefix = '') {
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    assert.ok(!entry.isSymbolicLink(), 'Built web assets must not be symlinks.');
    const path = prefix + entry.name;
    if (entry.isDirectory()) await inventory(join(directory, entry.name), path + '/');
    else { assert.ok(entry.isFile()); const bytes = await readFile(join(directory, entry.name)); evidence.webAssets.push({ path, bytes: bytes.length, sha256: sha(bytes) }); }
  }
}
await inventory(webDirectory);
const configuration = loadDesktopConfiguration(profile);
const database = openDesktopDatabase(join(profile, 'office.sqlite'), join(root, 'apps/office-api/drizzle'));
const runtimes = createDesktopRuntimes({
  stateDirectory: join(profile, 'runtime'),
  commands: { codex: { command: process.execPath, args: [join(root, 'apps/desktop/src/runtimes/fixtures/native-protocol.mjs')] }, 'claude-code': null },
  baseEnvironment: { ...process.env, FIXTURE_METADATA: metadataFile, FIXTURE_LOG: logFile },
  openExternal: async () => { throw new Error('This regression must not open sign-in or external tools.'); },
  fetcher: async () => { throw new Error('This protocol regression does not connect to Ollama or model APIs.'); },
});
const version = JSON.parse(await readFile(join(root, 'apps/desktop/package.json'), 'utf8')).version;
const office = createDesktopOffice({ database, encryptionKey: configuration.encryptionKey, userId: configuration.userId, userName: 'Protocol QA owner', dataDirectory: profile, version, platform: process.platform, runtimes });
let server, browser, page;
async function api(path, method = 'GET', body) {
  const reply = await page.evaluate(async ({ path, method, body }) => {
    const response = await fetch(path, { method, credentials: 'same-origin', signal: AbortSignal.timeout(30_000), ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  }, { path, method, body });
  assert.ok(reply.status >= 200 && reply.status < 300, `${method} ${path} returned HTTP ${reply.status}.`);
  return reply.data;
}
async function finished(projectId, runId) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const { run } = await api(`/api/projects/${projectId}/runs/${runId}`);
    if (['completed', 'failed', 'cancelled'].includes(run.status)) return run;
    await page.waitForTimeout(50);
  }
  throw new Error('The exact protocol-fixture run did not finish.');
}
async function managerState(projectId) {
  const store = new OfficeStore(database.db, configuration.userId);
  return JSON.parse(await managerSnapshot(store, projectId, await store.project(projectId), await store.workers(projectId)));
}
try {
  server = await createDesktopHttpServer({ webDirectory, office, identity: { id: configuration.userId, name: 'Protocol QA owner' } });
  check((await fetch(server.origin + '/api/session')).status === 401, 'Unauthenticated API access remains blocked');
  const executablePath = process.env.AMP_DIAGNOSTICS_BROWSER ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  evidence.browser = browser.version();
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, reducedMotion: 'reduce' });
  // Same trusted native-host bootstrap as Electron: a generated HttpOnly cookie.
  await context.addCookies([{ name: server.cookieName, value: server.sessionToken, url: server.origin, httpOnly: true, sameSite: 'Strict' }]);
  page = await context.newPage();
  page.on('pageerror', error => evidence.rendererErrors.push(error.message.slice(0, 500)));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === server.origin) return route.continue();
    evidence.forbiddenRequests.push({ protocol: url.protocol, host: url.host }); return route.abort();
  });
  await page.goto(server.url);
  await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor();
  const status = await api('/api/desktop/status');
  check(status.version === version, 'Actual desktop API reports the current application version');
  evidence.applicationVersion = status.version;
  const { connection } = await api('/api/desktop/connections', 'POST', { provider: 'codex' });
  check(connection.models.includes('fixture-codex'), 'Explicit injected protocol fixture supplies its declared fixture catalog');
  const { project } = await api('/api/projects', 'POST', { name: 'OUTPUT DIAGNOSTICS PROTOCOL QA', template: 'blank' });
  const { worker } = await api(`/api/projects/${project.id}/workers`, 'POST', { name: 'Fixture Builder', role: 'Authored protocol regression', connectionId: connection.id, runtime: 'desktop-codex', model: 'fixture-codex' });
  evidence.projectId = project.id; evidence.workerId = worker.id;
  const { task: initialTask } = await api(`/api/projects/${project.id}/tasks`, 'POST', { title: 'no-permission authored empty-response fixture', workerId: worker.id, requiresApproval: false });
  const started = await api(`/api/projects/${project.id}/tasks/${initialTask.id}/run`, 'POST', { requestId: randomUUID() });
  const initial = await finished(project.id, started.run.id);
  check(initial.status === 'completed' && initial.output === '' && initial.error?.startsWith('Output incomplete:'), 'Real runtime-to-Office lifecycle records a completed empty response with its incomplete warning');
  const firstDetail = await api(`/api/projects/${project.id}`);
  check(firstDetail.tasks.find(item => item.id === initialTask.id)?.status === 'done', 'Response completion remains task done, distinct from product verification');
  check(firstDetail.workers.find(item => item.id === worker.id)?.status === 'idle', 'Diagnostics do not fabricate a failed worker status');
  evidence.initialRun = { id: initial.id, status: initial.status, outputBytes: Buffer.byteLength(initial.output), warning: initial.error };
  const before = await managerState(project.id);
  check(before.incompleteOutputCurrentWorkerCount === 1 && before.workersNeedingAttentionExcerptFirst12.some(item => item.workerId === worker.id && item.reasons.includes('output_incomplete')), 'Actual Manager snapshot identifies the exact worker with incomplete output');
  await page.goto(`${server.origin}/#/office/${project.id}`);
  // Setup used the authenticated API; reload the UI's original connection list.
  await page.reload();
  await page.getByRole('button', { name: '1 need attention', exact: true }).click();
  const modal = page.getByRole('dialog');
  await modal.getByRole('heading', { name: 'Response incomplete', exact: true }).waitFor();
  check(await modal.getByText(initial.error, { exact: true }).isVisible(), 'Actual office attention displays the recorded incomplete response warning');
  await modal.getByRole('button', { name: 'Open agent', exact: true }).click();
  const drawer = page.getByRole('complementary', { name: 'Fixture Builder workspace', exact: true });
  const badge = drawer.locator('.agent-profile-badges .agent-state');
  await badge.filter({ hasText: 'Response incomplete' }).waitFor();
  check(await badge.getAttribute('class') === 'agent-state agent-state-incomplete' && await badge.evaluate(node => getComputedStyle(node).color) === 'rgb(138, 91, 10)', 'Actual built UI displays the incomplete-only warning badge and color');
  check(!(await drawer.locator('.agent-profile-model').textContent()).includes('No provider connection'), 'UI reload recognizes the actual saved protocol-fixture connection');
  const warning = drawer.getByText(initial.error, { exact: true });
  check(await warning.isVisible(), 'Actual worker drawer retains the exact runtime warning');
  // Native job paths can make the bounded activity card scroll. Verify the
  // warning can actually be brought into its visible viewport, not just its DOM.
  await warning.scrollIntoViewIfNeeded();
  check(await warning.evaluate(node => {
    const text = node.getBoundingClientRect(), card = node.closest('.agent-activity-card').getBoundingClientRect();
    return text.top >= card.top && text.bottom <= card.bottom;
  }), 'The recorded warning is readable inside the actual scrollable activity card');
  await page.screenshot({ path: join(output, 'incomplete-runtime-warning.png') });
  await drawer.getByRole('button', { name: 'Close worker workspace', exact: true }).click();
  const { task } = await api(`/api/projects/${project.id}/tasks`, 'POST', { title: 'Leave this authored owner proposal undecided', workerId: worker.id, requiresApproval: true });
  const proposed = await api(`/api/projects/${project.id}/tasks/${task.id}/run`, 'POST', { requestId: randomUUID() });
  check(proposed.approval?.status === 'pending' && !proposed.run, 'Owner approval proposal remains pending and starts no run');
  evidence.pendingApprovalId = proposed.approval.id;
  const pending = await managerState(project.id);
  check(pending.pendingApprovalCount === 1 && pending.incompleteOutputCurrentWorkerCount === 1, 'Manager distinguishes pending owner approval from incomplete prior output');
  const cleanText = 'Authored protocol-fixture complete visible reply. This is not a model-produced product.';
  await writeFile(metadataFile, JSON.stringify({ completeText: cleanText }), { mode: 0o600 });
  const next = await api(`/api/projects/${project.id}/workers/${worker.id}/messages`, 'POST', { content: 'no-permission authored clean-response fixture', requestId: randomUUID() });
  const clean = await finished(project.id, next.run.id);
  check(clean.status === 'completed' && clean.output === cleanText && clean.error === null, 'A subsequent real lifecycle completion saves the exact authored clean reply without a warning');
  evidence.cleanRun = { id: clean.id, status: clean.status, outputBytes: Buffer.byteLength(clean.output), sha256: sha(clean.output), error: clean.error };
  const after = await managerState(project.id);
  check(after.incompleteOutputCurrentWorkerCount === 0 && after.incompleteOutputHistoryCount === 1 && after.pendingApprovalCount === 1, 'Manager clears current incomplete attention while retaining historical evidence and the undecided owner proposal');
  const { result } = await api(`/api/projects/${project.id}/results`, 'POST', { title: 'Explicit authored protocol reply copy', kind: 'document', status: 'draft', runId: clean.id });
  check(result.status === 'draft' && result.content === cleanText && result.runId === clean.id, 'Explicit result adoption preserves the exact reply and stays a draft');
  await page.reload();
  await page.getByRole('button', { name: '1 need attention', exact: true }).click();
  await modal.getByRole('heading', { name: task.title, exact: true }).waitFor();
  check(await modal.getByRole('heading', { name: 'Response incomplete', exact: true }).count() === 0, 'Current office attention clears the old incomplete response and keeps the owner proposal');
  await modal.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await page.getByRole('navigation', { name: 'Office navigation', exact: true }).getByRole('button', { name: 'Agents', exact: true }).click();
  await page.getByRole('button', { name: 'Fixture Builder', exact: true }).click();
  check(await badge.textContent() === 'Awaiting your approval' && await drawer.getByText(initial.error, { exact: true }).count() === 0, 'Worker primary badge shows the actual pending proposal without a stale incomplete warning');
  const last = await api(`/api/projects/${project.id}`);
  check(last.approvals.find(item => item.id === proposed.approval.id)?.status === 'pending' && last.runs.length === 2, 'Only the two explicit fixture responses ran; the owner proposal remains undecided');
  check(runtimes.permissions().length === 0, 'No native permission request was approved or left pending');
  const protocol = (await readFile(logFile, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  check(protocol.filter(item => item.method === 'turn/start').length === 2 && !protocol.some(item => item.method === 'account/login/start'), 'Actual child protocol log contains two fixture turns and no login attempt');
  check(evidence.rendererErrors.length === 0 && evidence.forbiddenRequests.length === 0, 'Actual built UI has no renderer exception or external network request');
  evidence.resultId = result.id; evidence.finishedAt = new Date().toISOString(); evidence.accepted = true;
} catch (error) {
  evidence.accepted = false; evidence.failure = error instanceof Error ? error.message : 'Unknown diagnostics regression failure'; throw error;
} finally {
  if (browser) { await browser.close(); evidence.cleanup.browserClosed = true; }
  if (server) { await server.close(); evidence.cleanup.serverClosed = true; }
  await office.dispose(); evidence.cleanup.runtimeDisposed = true;
  database.close(); evidence.cleanup.databaseClosed = true;
  await chmod(metadataFile, 0o600); await chmod(logFile, 0o600);
  await writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n', { mode: 0o600 });
}
console.info(JSON.stringify({ mode: evidence.mode, accepted: evidence.accepted, assertions: evidence.assertions.length, output, realModelInferenceTested: false }));
