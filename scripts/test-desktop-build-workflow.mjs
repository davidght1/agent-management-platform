import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { _electron } from 'playwright-core';
import { focusDesktopQaPreview } from './desktop-qa-focus.mjs';

// Real protected Office UI/API/SQLite/runtime and isolated browser verification.
// Default model replies are explicitly authored fixtures. Optional LIVE_OLLAMA
// mode forwards unchanged real local-model replies. Both modes use only a fresh
// synthetic owner/profile and never authenticate to a provider account.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = process.env.AMP_WORKFLOW_TEST_OUTPUT ? resolve(process.env.AMP_WORKFLOW_TEST_OUTPUT) : await mkdtemp(join(tmpdir(), 'office-build-workflow-'));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(output, 'profile-'));
const liveBase = process.env.AMP_WORKFLOW_LIVE_OLLAMA_URL || null;
const liveModel = process.env.AMP_WORKFLOW_LIVE_MODEL || 'qwen3:0.6b';
if (liveBase) { const url = new URL(liveBase); assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash, 'A genuine provider test accepts only a private loopback Ollama origin.'); }
const taskTitle = liveBase ? 'Genuine local counter build — provider QA' : 'Authored task board — bounded repair QA';
const cancelTitle = 'Cancel pending file write — authored QA';
const steps = [{ action: 'fill', selector: '#task-input', value: 'Fixture task' }, { action: 'click', selector: '#add-task' }, { action: 'assert_text', selector: '#tasks', text: 'Fixture task' }, { action: 'assert_value', selector: '#task-input', value: '' }];
function taskboard(repaired) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Office task board</title><style>body{font:18px system-ui;background:#f5f3ff;color:#221844;margin:0;padding:36px}main{max-width:660px;margin:auto;background:white;padding:28px;border-radius:20px}form{display:flex;gap:12px;flex-wrap:wrap}input,button{font:inherit;padding:12px;border-radius:8px;border:1px solid #9b8bc7}button{background:#6d28d9;color:white;cursor:pointer}li{padding:12px;border-bottom:1px solid #ddd}input[type=checkbox]{margin-right:12px}</style></head><body><main><h1>Office task board</h1><form id="task-form"><label for="task-input">Task</label><input id="task-input" maxlength="120" required><button id="add-task">Add task</button></form><ul id="tasks"></ul><p id="status" role="status">Ready</p></main><script>let tasks=JSON.parse(localStorage.getItem('tasks')||'[]');const list=document.getElementById('tasks'),field=document.getElementById('task-input');function save(){localStorage.setItem('tasks',JSON.stringify(tasks));render()}function render(){list.replaceChildren();tasks.forEach((task,index)=>{const item=document.createElement('li'),box=document.createElement('input'),label=document.createElement('span');box.type='checkbox';box.checked=task.done;box.setAttribute('aria-label','Complete '+task.title);box.onchange=()=>{tasks[index].done=box.checked;save()};label.textContent=task.title;item.append(box,label);list.append(item)})}document.getElementById('task-form').onsubmit=event=>{event.preventDefault();${repaired ? "const title=field.value.trim();if(!title)return;tasks.push({title,done:false});field.value='';save();" : ''}document.getElementById('status').textContent='Task added'};render();</script></body></html>`;
}
const broken = taskboard(false), repaired = taskboard(true);
const imports = Object.fromEntries(['office', 'database', 'runtimes', 'server', 'browser-check', 'preview-navigation'].map(name => [name, join(root, 'apps/desktop/src', name + '.ts')]));
const harness = `
import { app, BrowserWindow } from 'electron';
import { createServer } from 'node:http';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDesktopOffice } from ${JSON.stringify(imports.office)};
import { openDesktopDatabase } from ${JSON.stringify(imports.database)};
import { createDesktopRuntimes } from ${JSON.stringify(imports.runtimes)};
import { createDesktopHttpServer } from ${JSON.stringify(imports.server)};
import { runBrowserCheck } from ${JSON.stringify(imports['browser-check'])};
import { installDesktopNavigationPolicy } from ${JSON.stringify(imports['preview-navigation'])};
app.setPath('userData', ${JSON.stringify(profile)});
app.on('window-all-closed', () => {});
const profile = ${JSON.stringify(profile)}, model = ${JSON.stringify(liveBase ? liveModel : 'qa-workflow-fixture:local')}, liveBase = ${JSON.stringify(liveBase)};
const broken = ${JSON.stringify(broken)}, repaired = ${JSON.stringify(repaired)}, steps = ${JSON.stringify(steps)};
const fixture = { toolTurns: 0, plainTurns: 0, toolNames: [], browserChecks: [], managerScopes: [], unexpectedRequests: [], genuineProvider: !!liveBase, model };
let protocol, database, runtimes, office, server, mainWindow, closing;
const completed = content => ({ message: { role: 'assistant', content }, done: true });
const call = (name, args) => ({ message: { role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] }, done: true });
const shutdown = () => closing ??= (async () => {
  await office?.dispose(); await server?.close(); database?.close();
  if (protocol) await new Promise(done => protocol.close(done));
})();
app.on('before-quit', event => { event.preventDefault(); void shutdown().finally(() => app.exit(0)); });
app.whenReady().then(async () => {
  protocol = createServer(async (request, response) => {
    try {
      const chunks = []; for await (const chunk of request) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      response.setHeader('Content-Type', 'application/json');
      if (liveBase) {
        if (!['/api/tags','/api/show','/api/chat'].includes(request.url)) { fixture.unexpectedRequests.push(String(request.url).slice(0,100)); response.statusCode=404;return response.end('{}'); }
        if (request.url === '/api/chat') { if (Array.isArray(body.tools)) fixture.toolTurns++; else fixture.plainTurns++; }
        const controller = new AbortController(); response.once('close',()=>{if(!response.writableEnded)controller.abort();});
        // Transparent forwarding only: preserve real model request/reply bytes.
        // No authored completion, tool call, source file or metadata is injected.
        const upstream = await fetch(new URL(request.url,liveBase),{method:request.method,signal:controller.signal,...(chunks.length?{headers:{'content-type':'application/json'},body:Buffer.concat(chunks)}:{})});
        response.statusCode=upstream.status;response.setHeader('Content-Type',upstream.headers.get('content-type')||'application/json');
        if(upstream.body)for await(const chunk of upstream.body)response.write(chunk);
        return response.end();
      }
      if (request.url === '/api/tags') return response.end(JSON.stringify({ models: [{ name: model, digest: 'a'.repeat(64) }] }));
      if (request.url === '/api/show') return response.end(JSON.stringify({ capabilities: ['completion','tools'], details: { family: 'authored-protocol-fixture' }, model_info: { 'fixture.context_length': 32768 } }));
      if (request.url !== '/api/chat') { fixture.unexpectedRequests.push(String(request.url).slice(0,100)); response.statusCode=404; return response.end('{}'); }
      let event;
      if (!Array.isArray(body.tools)) {
        fixture.plainTurns++;
        const instructions = body.messages?.find(message => message.role === 'system')?.content ?? '';
        const line = instructions.split('\\n').find(line => line.startsWith('{') && line.includes('"desktopWorkflowsExcerptFirst12"'));
        fixture.managerScopes.push(line ? JSON.parse(line).desktopWorkflowsExcerptFirst12 : null);
        event = completed('Controlled fixture Manager report: the recorded workflow checks are ready for owner review; no product has been accepted automatically.');
      } else {
        fixture.toolTurns++;
        const turn = fixture.toolTurns;
        if (turn === 1) event = call('write_file', { path: 'index.html', content: broken, expectedSha256: null });
        else if (turn === 2 || turn === 5) event = call('check_html', { path: 'index.html', checks: steps });
        else if (turn === 3) event = completed('The actual authored fixture browser assertion failed. The result still requires a repair attempt.');
        else if (turn === 4) event = call('write_file', { path: 'index.html', content: repaired });
        else if (turn === 6) event = completed('The actual named browser checks passed for index.html. Owner product review is still required.');
        else if (turn === 7) event = call('write_file', { path: 'cancelled.txt', content: 'This exact write must never be applied.' });
        else throw new Error('Unexpected controlled model turn');
        const name = event.message.tool_calls?.[0]?.function.name;
        if (name) fixture.toolNames.push(name);
      }
      response.setHeader('Content-Type', 'application/x-ndjson');
      response.end(JSON.stringify(event) + '\\n');
    } catch { response.statusCode=500; response.end(JSON.stringify({ error:'Controlled fixture protocol request failed' })); }
  });
  await new Promise(done => protocol.listen(0,'127.0.0.1',done));
  const base = 'http://127.0.0.1:' + protocol.address().port;
  database = openDesktopDatabase(join(profile,'office.sqlite'), ${JSON.stringify(join(root, 'apps/office-api/drizzle'))});
  runtimes = createDesktopRuntimes({ stateDirectory:join(profile,'runtime'), commands:{codex:null,'claude-code':null}, openExternal:async()=>{throw new Error('No native login is permitted in authored QA');}, getOllamaBaseUrl:()=>base, browserCheck:async input=>{const result=await runBrowserCheck(input);fixture.browserChecks.push({passed:result.passed,checks:result.checks.length,sourceHash:createHash('sha256').update(input.html).digest('hex')});return result;} });
  const owner = randomUUID();
  office = createDesktopOffice({ database,runtimes,encryptionKey:randomBytes(32).toString('base64'),userId:owner,userName:'Synthetic workflow QA owner',dataDirectory:profile,version:'authored-workflow-qa',platform:process.platform });
  server = await createDesktopHttpServer({ webDirectory:${JSON.stringify(join(root, 'apps/web/dist'))}, office,identity:{id:owner,name:'Synthetic workflow QA owner'} });
  mainWindow = new BrowserWindow({width:1440,height:1000,show:true,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,webviewTag:false,partition:'qa-workflow-'+randomUUID()}});
  mainWindow.removeMenu();
  mainWindow.webContents.session.setPermissionRequestHandler((_c,_p,callback)=>callback(false));
  mainWindow.webContents.session.setPermissionCheckHandler(()=>false);
  installDesktopNavigationPolicy(mainWindow.webContents,server.origin,async()=>{throw new Error('External navigation is forbidden in authored QA');});
  await mainWindow.webContents.session.cookies.set({url:server.origin,name:server.cookieName,value:server.sessionToken,path:'/',httpOnly:true,secure:false,sameSite:'strict'});
  globalThis.__officeWorkflowQa={
    state:()=>structuredClone(fixture),
    file:(projectId,workerId,name)=>{const path=join(profile,'workspaces',projectId,workerId,name);return {exists:existsSync(path),...(existsSync(path)?{sha256:createHash('sha256').update(readFileSync(path)).digest('hex')}: {})};},
    shutdown
  };
  await mainWindow.loadURL(server.url);
}).catch(error=>{console.error('Authored workflow harness startup failed:',error.message);app.exit(1);});
`;
const entry = join(output, 'harness.ts'), bundled = join(output, 'harness.cjs');
const sourcePaths = ['apps/desktop/src/office.ts', 'apps/desktop/src/runtimes.ts', 'apps/desktop/src/workflows.ts', 'apps/desktop/src/workspace-tools.ts', 'apps/desktop/src/browser-check.ts', 'apps/desktop/src/server.ts', 'apps/desktop/src/database.ts', 'apps/office-api/src/runs.ts', 'apps/office-api/src/manager.ts', 'packages/office-contracts/src/desktop.ts', 'apps/web/src/components/DesktopWorkflows.tsx', 'apps/web/dist/index.html'];
const fingerprint = async () => Object.fromEntries(await Promise.all(sourcePaths.map(async path => [path, createHash('sha256').update(await readFile(join(root, path))).digest('hex')])));
const sourceSHA256 = await fingerprint();
await writeFile(entry, harness);
await build({ entryPoints: [entry], outfile: bundled, bundle: true, platform: 'node', format: 'cjs', external: ['electron'], packages: 'bundle', tsconfig: join(root, 'apps/desktop/tsconfig.json') });
assert.deepEqual(await fingerprint(), sourceSHA256, 'Source changed during QA harness bundling. Use a stable source snapshot.');

const evidence = { kind: liveBase ? 'actual-desktop-genuine-local-workflow-e2e' : 'actual-desktop-authored-workflow-e2e', syntheticOwnerOnly: true, nativeProviderLoginTested: false, modelInferenceTested: !!liveBase, assertions: [], decisions: [], screenshots: [], errors: [], fixture: null };
evidence.sourceSHA256 = sourceSHA256;
evidence.harnessSHA256 = createHash('sha256').update(await readFile(fileURLToPath(import.meta.url))).digest('hex');
let application, page, activeProject, activeTask;
const check = (condition, message) => { assert.ok(condition, message); evidence.assertions.push(message); console.log('PASS ' + message); };
const pause = milliseconds => new Promise(done => setTimeout(done, milliseconds));
async function api(path, method = 'GET', body, expected = 200) {
  const result = await page.evaluate(async ({ path, method, body }) => { const response = await fetch(path, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) }); return { status: response.status, body: await response.json() }; }, { path, method, body });
  assert.equal(result.status, expected, `${method} ${path}: ${result.body?.error?.message ?? 'unexpected status'}`);
  return result.body;
}
const fixtureState = () => application.evaluate(() => globalThis.__officeWorkflowQa.state());
async function officeTab(projectId, tab) {
  await page.evaluate(({ projectId, tab }) => { location.hash = `/office/${projectId}/${tab}`; }, { projectId, tab });
  await page.getByRole('heading', { name: tab === 'approvals' ? 'Approvals' : tab === 'tasks' ? 'Tasks' : 'Results', exact: true }).waitFor();
}
async function screenshot(name) { await page.screenshot({ path: join(output, name), fullPage: true }); evidence.screenshots.push(name); }
async function waitUntil(operation, description, milliseconds = 30_000) {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) { const result = await operation(); if (result) return result; await pause(250); }
  throw new Error('Timed out: ' + description);
}
async function selectAndStart(projectId, taskId) {
  await officeTab(projectId, 'tasks');
  const panel = page.getByRole('region', { name: 'Build and verify workflows' });
  await panel.getByRole('combobox', { name: 'Workflow task', exact: true }).selectOption(taskId);
  await panel.getByRole('spinbutton', { name: 'Workflow attempt limit', exact: true }).fill('2');
  await panel.getByRole('spinbutton', { name: 'Workflow time limit in minutes', exact: true }).fill(liveBase ? '10' : '3');
  await panel.getByRole('button', { name: 'Start build & verify', exact: true }).click();
  return waitUntil(async () => (await api(`/api/desktop/projects/${projectId}/workflows`)).workflows.find(item => item.taskId === taskId), 'workflow created by its UI');
}
async function approveTaskAndContinue(projectId, workflow, title) {
  await officeTab(projectId, 'approvals');
  const card = page.locator('.approval-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  await card.getByRole('button', { name: 'Approve task', exact: true }).waitFor();
  if (!evidence.screenshots.includes('task-approval.png')) await screenshot('task-approval.png');
  await card.getByRole('button', { name: 'Approve task', exact: true }).click();
  evidence.decisions.push({ kind: 'task', approvalId: workflow.approvalId, decision: 'approved', owner: 'synthetic-fixture-only' });
  await officeTab(projectId, 'tasks');
  const panel = page.getByRole('region', { name: 'Build and verify workflows' });
  await panel.getByRole('button', { name: 'Refresh workflows', exact: true }).click();
  const article = panel.getByRole('article', { name: `Workflow for ${title}`, exact: true });
  await article.getByRole('button', { name: 'Continue', exact: true }).click();
}
try {
  application = await _electron.launch({ executablePath: process.env.AMP_WORKFLOW_TEST_EXECUTABLE ?? createRequire(import.meta.url)('electron'), args: [bundled], env: { ...process.env }, timeout: 30_000 });
  page = await application.firstWindow();
  await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor();
  page.on('pageerror', error => evidence.errors.push(error.message.slice(0, 500)));
  const { project } = await api('/api/projects', 'POST', { name: liveBase ? 'Genuine local model workflow QA' : 'Authored local build workflow QA', goal: 'Exercise actual bounded repair and visual result delivery', template: 'blank' }, 201);
  activeProject = project.id;
  const { project: other } = await api('/api/projects', 'POST', { name: 'Isolated office QA', goal: 'Never see another office workflow', template: 'blank' }, 201);
  const { connection } = await api('/api/desktop/connections', 'POST', { provider: 'ollama' }, 201);
  const { worker } = await api(`/api/projects/${project.id}/workers`, 'POST', { name: liveBase ? 'Genuine local builder' : 'Authored local builder', role: 'Frontend engineer', runtime: 'ollama', model: liveBase ? liveModel : 'qa-workflow-fixture:local', connectionId: connection.id }, 201);
  const detail = await api(`/api/projects/${project.id}`), manager = detail.workers.find(item => item.isManager);
  check(!!manager, 'A new office contains its own Manager automatically');
  await api(`/api/projects/${project.id}/workers/${manager.id}`, 'PATCH', { runtime: 'ollama', model: liveBase ? liveModel : 'qa-workflow-fixture:local', connectionId: connection.id });
  const { task } = await api(`/api/projects/${project.id}/tasks`, 'POST', { title: taskTitle, description: liveBase ? 'Create a complete accessible standalone HTML counter app in index.html, with all CSS and JavaScript inline and no network/dependencies. The visible counter output has id="count" and begins at 0; the button labelled Increment has id="increment"; clicking it changes the count to 1 and continues incrementing. Use the real workspace write_file tool, then check_html with [{"action":"click","selector":"#increment"},{"action":"assert_text","selector":"#count","text":"1"}]. Inspect actual failures, repair and recheck. Finish only after saving and checking the actual HTML file; do not merely describe it. No source code is supplied; design and implement it yourself.' : 'Build an accessible standalone task board that adds and completes tasks with local preview persistence.', workerId: worker.id, requiresApproval: true }, 201);
  activeTask = task.id;
  // A direct unauthenticated client cannot use the protected listener.
  const location = await page.evaluate(() => location.origin);
  check((await fetch(location + '/api/projects')).status === 401, 'The real HTTP listener rejects requests without its protected cookie');
  let workflow = await selectAndStart(project.id, task.id);
  check(workflow.status === 'waiting_approval' && (await fixtureState()).toolTurns === 0, 'Starting the workflow asks for a task approval before any model turn');
  const approved = new Set(), allowed = new Set();
  if (liveBase) {
    evidence.genuineModel = liveModel;
    workflow = await waitUntil(async () => {
      const current = (await api(`/api/desktop/projects/${project.id}/workflows`)).workflows.find(item => item.id === workflow.id);
      if (['ready_for_review', 'failed', 'blocked', 'cancelled', 'interrupted'].includes(current.status)) return current;
      if (current.status === 'waiting_approval' && current.approvalId && !approved.has(current.approvalId)) { approved.add(current.approvalId); await approveTaskAndContinue(project.id, current, taskTitle); return null; }
      const status = await api('/api/desktop/status');
      const permission = status.permissions.find(item => item.projectId === project.id && item.workerId === worker.id && !allowed.has(item.id));
      if (permission) {
        assert.ok(allowed.size < 40, 'Genuine provider test permission budget exhausted');
        assert.ok(permission.paths?.every(path => path.startsWith(join(profile, 'workspaces', project.id, worker.id))), 'Only this synthetic worker workspace can be approved');
        const card = page.getByRole('region', { name: 'Local tool permission requests' }).getByRole('article').filter({ hasText: permission.title });
        await card.getByRole('button', { name: 'Allow once', exact: true }).waitFor();
        await card.getByRole('button', { name: 'Allow once', exact: true }).click();
        allowed.add(permission.id); evidence.decisions.push({ kind: permission.kind, jobId: permission.jobId, title: permission.title, decision: 'allow-once', owner: 'synthetic-fixture-only' });
      }
      return null;
    }, 'genuine local model task within its bounded work budget', 660_000);
    evidence.workflow = workflow;
    evidence.genuineOutcome = { status: workflow.status, detail: workflow.detail, attempts: workflow.attempt, checks: workflow.checks };
    const actualDetail = await api(`/api/projects/${project.id}`);
    evidence.genuineRuns = actualDetail.runs.filter(run => run.taskId === task.id).map(run => ({ id: run.id, status: run.status, error: run.error, output: run.output, desktopJob: run.desktopJob }));
    check(workflow.status === 'ready_for_review', 'Genuine local model produced a file that passed actual recorded browser checks');
    const results = await api(`/api/projects/${project.id}/results`), result = results.results.find(item => item.runId === workflow.runId);
    check(!!result?.content && result.status === 'ready_for_review', 'The genuine generated HTML is available in Results for owner review');
    await officeTab(project.id, 'results');
    let frame = await waitUntil(async () => page.frames().find(candidate => candidate.url().includes(`/results/${result.id}/preview`)), 'genuine generated counter preview');
    check((await frame.locator('#count').innerText()).trim() === '0', 'The genuine generated counter visibly starts at zero before interaction');
    ({ frame } = await focusDesktopQaPreview(application, page, result.id, 'increment'));
    await frame.locator('#increment').click({ delay: 50 });
    await waitUntil(async () => (await frame.locator('#count').innerText()).trim() === '1', 'genuine generated counter after trusted click');
    check(true, 'A trusted UI click operates the genuine model-generated counter in Results');
    await frame.locator('#increment').click({ delay: 50 });
    await waitUntil(async () => (await frame.locator('#count').innerText()).trim() === '2', 'genuine generated counter after a second trusted click');
    check(true, 'A second trusted click continues incrementing the genuine generated counter');
    await screenshot('genuine-generated-result.png');
    evidence.fixture = await fixtureState();
    check(evidence.errors.length === 0, 'The Office renderer has no uncaught frontend error during genuine inference');
  } else {
  workflow = await waitUntil(async () => {
    const current = (await api(`/api/desktop/projects/${project.id}/workflows`)).workflows.find(item => item.id === workflow.id);
    if (current.status === 'ready_for_review') return current;
    assert.ok(!['failed', 'blocked', 'cancelled', 'interrupted'].includes(current.status), 'Workflow stopped unexpectedly: ' + current.detail);
    if (current.status === 'waiting_approval' && current.approvalId && !approved.has(current.approvalId)) {
      approved.add(current.approvalId); await approveTaskAndContinue(project.id, current, taskTitle); return null;
    }
    const status = await api('/api/desktop/status');
    const permission = status.permissions.find(item => item.projectId === project.id && item.workerId === worker.id && !allowed.has(item.id));
    if (permission) {
      assert.equal(status.permissions.length, 1, 'Only the exact synthetic fixture action may be pending');
      assert.ok(permission.title.includes('index.html'), 'Fixture approvals name the exact intended artifact');
      const card = page.getByRole('region', { name: 'Local tool permission requests' }).getByRole('article').filter({ hasText: permission.title });
      await card.getByRole('button', { name: 'Allow once', exact: true }).waitFor();
      if (!evidence.screenshots.includes('file-permission.png')) { await card.getByText('Review exact proposed action', { exact: true }).click(); await screenshot('file-permission.png'); }
      await card.getByRole('button', { name: 'Allow once', exact: true }).click();
      allowed.add(permission.id); evidence.decisions.push({ kind: permission.kind, jobId: permission.jobId, title: permission.title, decision: 'allow-once', owner: 'synthetic-fixture-only' });
    }
    return null;
  }, 'failed first check, bounded manager repair and successful actual browser check', 180_000);
  check(workflow.attempt === 2 && workflow.maxAttempts === 2, 'Manager stopped at exactly the bounded second repair attempt');
  check(workflow.checks.length === 2 && !workflow.checks[0].passed && workflow.checks[1].passed, 'Failed first verification remains recorded beside the successful repair');
  check(approved.size === 2 && allowed.size === 4, 'Each attempt required its own task approval and exact write/check permissions');
  const observed = await fixtureState();
  check(observed.toolTurns === 6 && observed.browserChecks.length === 2 && !observed.browserChecks[0].passed && observed.browserChecks[1].passed, 'Real protected runtime executed two actual sandbox browser checks after authored model turns');
  check((await api(`/api/desktop/projects/${other.id}/workflows`)).workflows.length === 0, 'An unrelated office exposes no build workflow or check evidence');
  await api(`/api/desktop/projects/${other.id}/workflows/${workflow.id}/continue`, 'POST', {}, 404);
  check(true, 'Cross-office workflow continuation is rejected');
  await officeTab(project.id, 'tasks');
  await page.getByRole('button', { name: 'Refresh workflows', exact: true }).click();
  await page.getByText('Checks passed — review required', { exact: true }).waitFor();
  const readyTaskCard = page.locator('.column-review .task-card').filter({ has: page.getByRole('heading', { name: taskTitle, exact: true, level: 4 }) });
  await readyTaskCard.getByText('Checks passed · review result', { exact: true }).waitFor();
  check(await readyTaskCard.count() === 1 && await page.locator('.column-done .task-card').filter({ has: page.getByRole('heading', { name: taskTitle, exact: true, level: 4 }) }).count() === 0, 'A checked build stays in Taskboard Review until its exact result is accepted');
  await screenshot('workflow-checks.png');
  const results = await api(`/api/projects/${project.id}/results`), result = results.results.find(item => item.runId === workflow.runId);
  check(result?.status === 'ready_for_review' && result.content === repaired, 'Results contains the exact checked source and never accepts it automatically');
  const finalRun = (await api(`/api/projects/${project.id}/runs/${workflow.runId}`)).run;
  check(finalRun.desktopJob.toolEvidence.some(item => item.kind === 'html-browser' && item.status === 'passed' && item.sourceSha256 === workflow.checks[1].sourceHash), 'Saved result/run/browser evidence is bound to the exact source SHA-256');
  await officeTab(project.id, 'results');
  await page.getByRole('heading', { name: taskTitle, exact: true, level: 2 }).waitFor();
  let frame = await waitUntil(async () => page.frames().find(candidate => candidate.url().includes(`/results/${result.id}/preview`)), 'interactive result frame');
  await frame.getByLabel('Task', { exact: true }).fill('Owner preview task');
  ({ frame } = await focusDesktopQaPreview(application, page, result.id, 'add-task'));
  await frame.locator('#add-task').click({ delay: 50 });
  await frame.getByText('Owner preview task', { exact: true }).waitFor();
  ({ frame } = await focusDesktopQaPreview(application, page, result.id));
  await frame.getByRole('checkbox', { name: 'Complete Owner preview task', exact: true }).focus();
  await frame.evaluate(() => {
    window.focus(); window.__qaCompletionClick = null;
    document.querySelector('input[type=checkbox]').addEventListener('click', event => { window.__qaCompletionClick = { trusted: event.isTrusted, checked: event.target.checked }; }, { once: true });
  });
  await frame.getByRole('checkbox', { name: 'Complete Owner preview task', exact: true }).click({ delay: 50 });
  const completionClick = await frame.evaluate(() => window.__qaCompletionClick);
  check(completionClick?.trusted === true && completionClick.checked, 'The authored preview received exactly one trusted completion click');
  await page.locator('[data-preview-save-state="saved"]').waitFor();
  check(await frame.getByRole('checkbox', { name: 'Complete Owner preview task', exact: true }).isChecked(), 'A real trusted preview interaction adds and completes the generated product task');
  await page.reload();
  frame = await waitUntil(async () => { const found = page.frames().find(candidate => candidate.url().includes(`/results/${result.id}/preview`)); return found && await found.getByRole('checkbox', { name: 'Complete Owner preview task', exact: true }).count() ? found : null; }, 'saved product state after reload');
  check(await frame.getByRole('checkbox', { name: 'Complete Owner preview task', exact: true }).isChecked(), 'Result-scoped preview persistence restores the actual completed task after reload');
  await page.getByRole('textbox', { name: `Feedback on ${taskTitle}`, exact: true }).fill('Authored E2E owner: task creation, completion and preview persistence passed. Product review remains separate.');
  await page.getByRole('button', { name: 'Save feedback', exact: true }).click();
  await waitUntil(async () => (await api(`/api/projects/${project.id}/results`)).feedback.some(item => item.resultId === result.id), 'owner feedback saved');
  check((await api(`/api/projects/${project.id}/results`)).results.find(item => item.id === result.id).status === 'ready_for_review', 'Saving feedback preserves owner review status and does not autoaccept the product');
  await screenshot('interactive-result-feedback.png');
  const briefing = await api(`/api/projects/${project.id}/manager/briefing`, 'POST', { requestId: crypto.randomUUID() });
  await waitUntil(async () => (await api(`/api/projects/${project.id}/runs/${briefing.run.id}`)).run.status === 'completed', 'Manager fixture response');
  const managerState = await fixtureState(), scope = managerState.managerScopes.at(-1);
  check(scope?.some(item => item.workflowId === workflow.id && item.status === 'ready_for_review' && item.lastCheck?.passed), 'Manager receives actual workflow status and latest verification scope');
  check(scope.every(item => item.workflowId === workflow.id), 'Manager workflow reference contains only this office evidence');
  const { task: cancelTask } = await api(`/api/projects/${project.id}/tasks`, 'POST', { title: cancelTitle, description: 'Propose a file write and wait for cancellation. No owner permission will be granted.', workerId: worker.id, requiresApproval: false }, 201);
  const cancellation = await selectAndStart(project.id, cancelTask.id);
  const pending = await waitUntil(async () => (await api('/api/desktop/status')).permissions.find(item => item.projectId === project.id && item.workerId === worker.id), 'second workflow pending exact write');
  check(pending.title.includes('cancelled.txt'), 'Cancellation test waits on the concrete unapproved write');
  const cancelledCard = page.getByRole('region', { name: 'Build and verify workflows' }).getByRole('article', { name: `Workflow for ${cancelTitle}`, exact: true });
  await cancelledCard.getByRole('button', { name: 'Cancel workflow', exact: true }).click();
  const cancelled = await waitUntil(async () => { const item = (await api(`/api/desktop/projects/${project.id}/workflows`)).workflows.find(item => item.id === cancellation.id); return item.status === 'cancelled' ? item : null; }, 'workflow cancellation');
  check((await api('/api/desktop/status')).permissions.length === 0, 'Cancelling the workflow clears its pending one-time tool request');
  check(!(await application.evaluate((_electron, { projectId, workerId }) => globalThis.__officeWorkflowQa.file(projectId, workerId, 'cancelled.txt'), { projectId: project.id, workerId: worker.id })).exists, 'Cancellation never applies the unapproved file write');
  check((await api(`/api/projects/${project.id}/runs/${cancelled.runId}`)).run.status === 'cancelled', 'The exact local run is durably cancelled in the Office');
  const cancelledTaskCard = page.locator('.column-review .task-card').filter({ has: page.getByRole('heading', { name: cancelTitle, exact: true, level: 4 }) });
  await cancelledTaskCard.getByText('Build cancelled', { exact: true }).waitFor();
  check(await cancelledTaskCard.count() === 1 && await page.locator('.column-done .task-card').filter({ has: page.getByRole('heading', { name: cancelTitle, exact: true, level: 4 }) }).count() === 0, 'A cancelled build stays in Taskboard Review instead of appearing Done');
  await api(`/api/desktop/permissions/${pending.id}/decision`, 'POST', { decision: 'allow-once' }, 404);
  check(true, 'A late permission decision cannot revive the cancelled request');
  evidence.fixture = await fixtureState();
  check(evidence.fixture.unexpectedRequests.length === 0 && evidence.fixture.toolTurns === 7, 'No unexpected protocol route or extra model repair turn was used');
  check(evidence.errors.length === 0, 'The actual Office renderer reported no uncaught frontend error');
  evidence.workflow = workflow; evidence.cancelledWorkflow = cancelled;
  await screenshot('cancelled-workflow.png');
  }
} catch (error) {
  evidence.failure = error.message;
  if (liveBase && page && activeProject) {
    const detail = await api(`/api/projects/${activeProject}`).catch(() => null);
    if (detail) evidence.genuineRuns = detail.runs.filter(run => run.taskId === activeTask).map(run => ({ id: run.id, status: run.status, error: run.error, output: run.output, desktopJob: run.desktopJob }));
    const observed = await api(`/api/desktop/projects/${activeProject}/workflows`).catch(() => null);
    if (observed) evidence.genuineObservedWorkflows = observed.workflows;
  }
  if (page) await screenshot('failure.png').catch(() => {});
  if (application) evidence.fixture = await fixtureState().catch(() => null);
  throw error;
} finally {
  await writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
  if (application) { await application.evaluate(() => globalThis.__officeWorkflowQa?.shutdown()).catch(() => {}); await application.close().catch(() => {}); }
}
const saved = JSON.parse(await readFile(join(output, 'evidence.json'), 'utf8'));
assert.equal(saved.failure, undefined);
console.log(JSON.stringify({ output, assertions: saved.assertions.length, ownerFixtureDecisions: saved.decisions.length, screenshots: saved.screenshots.length, realModelInference: !!liveBase }));
