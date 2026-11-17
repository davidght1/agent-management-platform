import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { _electron } from 'playwright-core';
import { focusDesktopQaPreview } from './desktop-qa-focus.mjs';
import { genuineQualityCases } from './desktop-genuine-quality-cases.mjs';

// Real protected Office UI/API/SQLite/runtime and isolated browser verification.
// Every provider response is forwarded unchanged from a real local model.
// Only a fresh synthetic owner/profile is used; no provider account login.
// Separate owner acceptance runs after model-selected checks, with failures kept.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = process.env.AMP_WORKFLOW_TEST_OUTPUT ? resolve(process.env.AMP_WORKFLOW_TEST_OUTPUT) : await mkdtemp(join(tmpdir(), 'office-build-workflow-'));
await mkdir(output, { recursive: true });
assert.deepEqual(await readdir(output), [], 'Use a fresh quality evidence directory; earlier failures must never be overwritten');
const profile = await mkdtemp(join(output, 'profile-'));
const liveBase = process.env.AMP_WORKFLOW_LIVE_OLLAMA_URL || null;
const liveModel = process.env.AMP_WORKFLOW_LIVE_MODEL;
assert.ok(liveModel, 'Select an exact actual installed model for genuine quality QA');
if (liveBase) { const url = new URL(liveBase); assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash, 'A genuine provider test accepts only a private loopback Ollama origin.'); }
assert.ok(liveBase, 'Genuine product quality QA requires an actual isolated Ollama endpoint');
const productCase = process.env.AMP_QUALITY_CASE || 'taskboard';
const contract = genuineQualityCases[productCase];
assert.ok(contract, 'Unknown independent product acceptance case');
const taskTitle = contract.title;
let repair;
if(process.env.AMP_QUALITY_REPAIR_REQUEST) {
  const requestPath=resolve(process.env.AMP_QUALITY_REPAIR_REQUEST), allowed=dirname(output)+sep;
  assert.ok(requestPath.startsWith(allowed)&&basename(requestPath).startsWith('repair-request-')&&requestPath.endsWith('.json'),'Repair request must be an owned QA request file');
  const input=JSON.parse(await readFile(requestPath,'utf8'));const sourcePath=resolve(dirname(output),input.sourcePath);
  assert.ok(sourcePath.startsWith(allowed)&&['failed-genuine-product.html','genuine-product.html'].includes(basename(sourcePath)),'Only a preserved genuine QA artifact may seed a repair');
  const bytes=await readFile(sourcePath);const sha256=createHash('sha256').update(bytes).digest('hex');
  const originalEvidencePath=join(dirname(sourcePath),'evidence.json'),original=JSON.parse(await readFile(originalEvidencePath,'utf8'));
  assert.ok(bytes.length<=80_000&&sha256===input.sourceSha256&&original.modelInferenceTested&&original.syntheticOwnerOnly,'Repair must preserve actual archived model bytes');
  const recorded=original.failedArtifact?.sha256||original.ownerAcceptance?.sourceSha256;
  assert.equal(recorded,sha256,'The original genuine run receipt must bind this source');
  assert.ok(Array.isArray(input.feedback)&&input.feedback.length>0&&input.feedback.length<=12&&input.feedback.every(item=>typeof item==='string'&&item.length<=2000),'Use concrete bounded owner feedback');
  repair={sourcePath,sourceSha256:sha256,originalEvidencePath,feedback:input.feedback,bytes};
}
const taskGoal=repair?contract.goal.replace('No implementation source is supplied.','')+' Owner feedback on the existing prior model-built index.html: '+repair.feedback.join(' ')+' Read the existing file with the real tool, repair the observed defects, and write/verify the actual file. Preserve working features; do not redesign unrelated features. Finish with a concise factual summary. The existing source was copied byte-for-byte from the earlier recorded model output, not authored by the QA operator.':contract.goal;

const imports = Object.fromEntries(['office', 'database', 'runtimes', 'server', 'browser-check', 'preview-navigation', 'local-ollama-http'].map(name => [name, join(root, 'apps/desktop/src', name + '.ts')]));
const harness = `
import { app, BrowserWindow } from 'electron';
import { createServer } from 'node:http';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDesktopOffice } from ${JSON.stringify(imports.office)};
import { openDesktopDatabase } from ${JSON.stringify(imports.database)};
import { createDesktopRuntimes } from ${JSON.stringify(imports.runtimes)};
import { createDesktopHttpServer } from ${JSON.stringify(imports.server)};
import { runBrowserCheck } from ${JSON.stringify(imports['browser-check'])};
import { installDesktopNavigationPolicy } from ${JSON.stringify(imports['preview-navigation'])};
import { fetchLocalOllama } from ${JSON.stringify(imports['local-ollama-http'])};
app.setPath('userData', ${JSON.stringify(profile)});
app.on('window-all-closed', () => {});
const profile = ${JSON.stringify(profile)}, model = ${JSON.stringify(liveModel)}, liveBase = ${JSON.stringify(liveBase)};
const fixture = { runtimeVersions: {electron:process.versions.electron,chrome:process.versions.chrome,node:process.versions.node}, toolTurns: 0, plainTurns: 0, toolNames: [], browserChecks: [], providerExchanges: [], unexpectedRequests: [], genuineProvider: !!liveBase, model };
let protocol, database, runtimes, office, server, mainWindow, closing;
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
        const turn = request.url === '/api/chat' ? fixture.toolTurns + fixture.plainTurns : null;
        if (turn) writeFileSync(${JSON.stringify(join(output, 'provider-request-'))}+turn+'.json',Buffer.concat(chunks));
        const upstream = await fetchLocalOllama(new URL(request.url,liveBase),{method:request.method,redirect:'error',signal:controller.signal,...(chunks.length?{headers:{'content-type':'application/json'},body:Buffer.concat(chunks)}:{})});
        response.statusCode=upstream.status;response.setHeader('Content-Type',upstream.headers.get('content-type')||'application/json');
        const actualChunks=[]; const rawPath=${JSON.stringify(join(output, 'provider-response-'))}+turn+'.ndjson'; if(turn)writeFileSync(rawPath,Buffer.alloc(0)); let fullyForwarded=false;
        try { if(upstream.body)for await(const chunk of upstream.body){actualChunks.push(Buffer.from(chunk));if(turn)appendFileSync(rawPath,chunk);response.write(chunk);} fullyForwarded=true; }
        finally {if(turn){const actual=Buffer.concat(actualChunks);fixture.providerExchanges.push({turn,httpStatus:upstream.status,fullyForwarded,requestSha256:createHash('sha256').update(Buffer.concat(chunks)).digest('hex'),responseSha256:createHash('sha256').update(actual).digest('hex'),responseBytes:actual.length});}}
        return response.end();
      }
      throw new Error('Genuine QA requires actual provider forwarding');
    } catch(error) {fixture.transportErrors??=[];fixture.transportErrors.push({name:error?.name,causeCode:error?.cause?.code,code:error?.code}); if(response.headersSent)response.destroy();else {response.statusCode=502;response.end(JSON.stringify({ error:'The synthetic test forwarder could not complete the actual upstream request' }));} }
  });
  await new Promise(done => protocol.listen(0,'127.0.0.1',done));
  const base = 'http://127.0.0.1:' + protocol.address().port;
  database = openDesktopDatabase(join(profile,'office.sqlite'), ${JSON.stringify(join(root, 'apps/office-api/drizzle'))});
  runtimes = createDesktopRuntimes({ stateDirectory:join(profile,'runtime'), commands:{codex:null,'claude-code':null}, openExternal:async()=>{throw new Error('No native login is permitted in genuine synthetic QA');}, getOllamaBaseUrl:()=>base, browserCheck:async input=>{const result=await runBrowserCheck(input);fixture.browserChecks.push({passed:result.passed,checks:result.checks.length,sourceHash:createHash('sha256').update(input.html).digest('hex')});return result;} });
  const owner = randomUUID();
  office = createDesktopOffice({ database,runtimes,encryptionKey:randomBytes(32).toString('base64'),userId:owner,userName:'Synthetic workflow QA owner',dataDirectory:profile,version:'genuine-product-quality-qa',platform:process.platform });
  server = await createDesktopHttpServer({ webDirectory:${JSON.stringify(join(root, 'apps/web/dist'))}, office,identity:{id:owner,name:'Synthetic workflow QA owner'} });
  mainWindow = new BrowserWindow({width:1440,height:1000,show:true,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,webviewTag:false,partition:'qa-workflow-'+randomUUID()}});
  mainWindow.removeMenu();
  mainWindow.webContents.session.setPermissionRequestHandler((_c,_p,callback)=>callback(false));
  mainWindow.webContents.session.setPermissionCheckHandler(()=>false);
  installDesktopNavigationPolicy(mainWindow.webContents,server.origin,async()=>{throw new Error('External navigation is forbidden in genuine synthetic QA');});
  await mainWindow.webContents.session.cookies.set({url:server.origin,name:server.cookieName,value:server.sessionToken,path:'/',httpOnly:true,secure:false,sameSite:'strict'});
  globalThis.__officeWorkflowQa={
    state:()=>structuredClone(fixture),
    file:(projectId,workerId,name)=>{const path=join(profile,'workspaces',projectId,workerId,name);return {exists:existsSync(path),...(existsSync(path)?{sha256:createHash('sha256').update(readFileSync(path)).digest('hex')}: {})};},
    shutdown
  };
  await mainWindow.loadURL(server.url);
}).catch(error=>{console.error('Genuine workflow harness startup failed:',error.message);app.exit(1);});
`;
const entry = join(output, 'harness.ts'), bundled = join(output, 'harness.cjs');
async function sourceFiles(directory) {
  const entries = await readdir(join(root,directory), {withFileTypes:true}); const files=[];
  for(const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))) {
    const path=join(directory,entry.name); assert.ok(!entry.isSymbolicLink(),'Source fingerprint does not follow symlinks');
    if(entry.isDirectory())files.push(...await sourceFiles(path));else if(entry.isFile())files.push(path);
  }
  return files;
}
const getSourcePaths = async () => ['package-lock.json','apps/desktop/package.json','scripts/desktop-genuine-quality-cases.mjs','scripts/test-desktop-genuine-quality.mjs','scripts/desktop-qa-focus.mjs',...await sourceFiles('apps/desktop/src'),...await sourceFiles('apps/office-api/src'),...await sourceFiles('apps/office-api/drizzle'),...await sourceFiles('packages/office-contracts/src'),...await sourceFiles('apps/web/src'),...await sourceFiles('apps/web/dist')].sort();
const hashPaths = async paths => Object.fromEntries(await Promise.all(paths.map(async path => [path, await readFile(resolve(root,path)).then(data=>createHash('sha256').update(data).digest('hex')).catch(error=>'unreadable:'+error.code)])));
const fingerprint = async () => hashPaths(await getSourcePaths());
const sourceSHA256 = await fingerprint();
await writeFile(entry, harness);
const buildReceipt = await build({ absWorkingDir:root,entryPoints:[entry],outfile:bundled,bundle:true,platform:'node',format:'cjs',external:['electron'],packages:'bundle',metafile:true,tsconfig:join(root,'apps/desktop/tsconfig.json') });
assert.deepEqual(await fingerprint(),sourceSHA256,'Source changed during QA harness bundling. Use a stable source snapshot.');
const transitiveInputs = Object.keys(buildReceipt.metafile.inputs).map(path=>resolve(root,path)).sort();
const transitiveInputSHA256 = await hashPaths(transitiveInputs);
await writeFile(join(output,'bundle-metafile.json'),JSON.stringify(buildReceipt.metafile,null,2));
const compiledBundleSHA256 = createHash('sha256').update(await readFile(bundled)).digest('hex');

const evidence = { kind: 'actual-desktop-genuine-independent-product-quality-e2e', productCase, acceptanceGoal: contract.goal, actualTaskGoal:taskGoal, syntheticOwnerOnly: true, nativeProviderLoginTested: false, modelInferenceTested: !!liveBase, assertions: [], decisions: [], screenshots: [], errors: [], fixture: null };
evidence.sourceSHA256 = sourceSHA256;
if(repair)evidence.repairSeed={sourcePath:repair.sourcePath,sourceSha256:repair.sourceSha256,originalEvidencePath:repair.originalEvidencePath,feedback:repair.feedback,seedBy:'explicit synthetic owner adoption of archived genuine model source; not a new model write'};
evidence.transitiveInputSHA256 = transitiveInputSHA256;
evidence.compiledBundleSHA256 = compiledBundleSHA256;
evidence.fingerprintScope = 'All desktop/API/contracts/web source, runtime SQL migrations, independent driver/contracts/focus helper, every served web asset, actual esbuild transitive inputs, immutable compiled harness, root lock and desktop package';
evidence.startedAtUtc = new Date().toISOString();
const productDeadline = Date.parse(evidence.startedAtUtc) + 30 * 60_000;
const driverSource = await readFile(fileURLToPath(import.meta.url));
evidence.harnessSHA256 = createHash('sha256').update(driverSource).digest('hex');
await writeFile(join(output, 'driver-source.mjs'), driverSource);
await writeFile(join(output, 'owner-contract-source.mjs'), await readFile(join(root, 'scripts/desktop-genuine-quality-cases.mjs')));
let application, page, activeProject, activeTask, activeWorker, applicationIdentity;
function processIdentity(pid) { try {const raw=readFileSync('/proc/'+pid+'/stat','utf8');return {pid,startTimeTicks:raw.slice(raw.lastIndexOf(')')+2).trim().split(/\s+/)[19]};}catch{return null;} }
function stopOwnedApplication(reason) {
  const child=application?.process();if(!child || child.exitCode!==null)return;
  const current=processIdentity(child.pid);if(process.platform==='linux'&&(!current||current.startTimeTicks!==applicationIdentity?.startTimeTicks))return;
  evidence.forcedCleanup={reason,identity:current||{pid:child.pid},target:'exact ChildProcess created by this synthetic QA launch'};child.kill('SIGKILL');
}
async function bounded(operation,milliseconds,label) {let timer;try{return await Promise.race([operation,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Timed out: '+label)),milliseconds);})]);}finally{clearTimeout(timer);} }
const outerWatchdog=setTimeout(()=>{evidence.outerBudgetExceeded=true;stopOwnedApplication('35-minute overall synthetic QA watchdog');},35*60_000);outerWatchdog.unref();
const check = (condition, message) => { assert.ok(condition, message); evidence.assertions.push(message); console.log('PASS ' + message); };
const pause = milliseconds => new Promise(done => setTimeout(done, milliseconds));
async function api(path, method = 'GET', body, expected = 200) {
  const result = await bounded(page.evaluate(async ({ path, method, body }) => { const response = await fetch(path, { method, signal:AbortSignal.timeout(15_000), ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) }); return { status: response.status, body: await response.json() }; }, { path, method, body }),20_000,'protected synthetic Office API '+method+' '+path);
  assert.equal(result.status, expected, `${method} ${path}: ${result.body?.error?.message ?? 'unexpected status'}`);
  return result.body;
}
const fixtureState = () => bounded(application.evaluate(() => globalThis.__officeWorkflowQa.state()),10_000,'synthetic fixture state');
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
  await panel.getByRole('spinbutton', { name: 'Workflow attempt limit', exact: true }).fill(repair?'1':'3');
  await panel.getByRole('spinbutton', { name: 'Workflow time limit in minutes', exact: true }).fill('30');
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
  applicationIdentity=processIdentity(application.process().pid);evidence.applicationIdentity=applicationIdentity;
  page = await application.firstWindow();page.setDefaultTimeout(20_000);page.setDefaultNavigationTimeout(30_000);
  await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor();
  page.on('pageerror', error => evidence.errors.push(error.message.slice(0, 500)));
  const { project } = await api('/api/projects', 'POST', { name: 'Genuine ' + productCase + ' product QA', goal: 'Exercise actual bounded repair and visual result delivery', template: 'blank' }, 201);
  activeProject = project.id;
  const isolationCanary = 'PRIVATE_OTHER_OFFICE_' + crypto.randomUUID();
  if(process.env.AMP_QUALITY_MANAGER_BRIEFING === '1') await api('/api/projects','POST',{name:'Separate private synthetic office',goal:isolationCanary,template:'blank'},201);

  const { connection } = await api('/api/desktop/connections', 'POST', { provider: 'ollama' }, 201);
  const { worker } = await api(`/api/projects/${project.id}/workers`, 'POST', { name: 'Genuine local builder', role: 'Frontend engineer', runtime: 'ollama', model: liveModel, connectionId: connection.id }, 201);
  activeWorker = worker.id;
  if(repair) {
    const workspace=join(profile,'workspaces',project.id,worker.id);await mkdir(workspace,{recursive:true});await writeFile(join(workspace,'index.html'),repair.bytes);
    const originalTitle=taskTitle+' — prior model output';
    const {result:prior}=await api(`/api/projects/${project.id}/results`,'POST',{title:originalTitle,kind:'code',status:'changes_requested',content:repair.bytes.toString('utf8'),summary:'Archived original model source '+repair.sourceSha256+'; owner explicitly delegates a genuine repair to a new worker'},201);
    await officeTab(project.id,'results');
    await page.getByRole('textbox',{name:`Feedback on ${originalTitle}`,exact:true}).fill(repair.feedback.join(' '));
    await page.getByRole('button',{name:'Save feedback',exact:true}).click();
    await waitUntil(async()=>(await api(`/api/projects/${project.id}/results`)).feedback.some(item=>item.resultId===prior.id),'actual owner repair feedback saved');
    evidence.repairSeed.priorResultId=prior.id;evidence.repairSeed.handoff='Original imported artifact remains unassigned; new worker receives explicit repair task and tool-readable workspace copy. No prior worker/run identity is forged.';evidence.decisions.push({kind:'archived-source-adoption-and-feedback',decision:'changes-requested',owner:'synthetic-fixture-only',sourceSha256:repair.sourceSha256,resultId:prior.id});
  }
  const detail = await api(`/api/projects/${project.id}`), manager = detail.workers.find(item => item.isManager);
  check(!!manager, 'A new office contains its own Manager automatically');
  await api(`/api/projects/${project.id}/workers/${manager.id}`, 'PATCH', { runtime: 'ollama', model: liveModel, connectionId: connection.id });
  const { task } = await api(`/api/projects/${project.id}/tasks`, 'POST', { title: taskTitle, description: taskGoal, workerId: worker.id, requiresApproval: true }, 201);
  activeTask = task.id;
  // A direct unauthenticated client cannot use the protected listener.
  const location = await page.evaluate(() => location.origin);
  check((await fetch(location + '/api/projects')).status === 401, 'The real HTTP listener rejects requests without its protected cookie');
  let workflow = await selectAndStart(project.id, task.id);
  check(workflow.status === 'waiting_approval' && (await fixtureState()).toolTurns === 0, 'Starting the workflow asks for a task approval before any model turn');
  const approved = new Set(), allowed = new Set(); let lastStateKey;
  if (liveBase) {
    evidence.genuineModel = liveModel;
    workflow = await waitUntil(async () => {
      const current = (await api(`/api/desktop/projects/${project.id}/workflows`)).workflows.find(item => item.id === workflow.id);
      const stateKey = [current.status,current.phase,current.attempt,current.detail].join(':'); if(stateKey !== lastStateKey){lastStateKey=stateKey;console.log('WORKFLOW '+JSON.stringify({at:new Date().toISOString(),status:current.status,phase:current.phase,attempt:current.attempt,detail:current.detail}));await writeFile(join(output,'workflow-checkpoint.json'),JSON.stringify(current,null,2));}
      if (['ready_for_review', 'failed', 'blocked', 'cancelled', 'interrupted'].includes(current.status)) return current;
      const stopRequest = await readFile(join(output, 'stop-request.json'), 'utf8').then(JSON.parse).catch(() => null) || (Date.now() >= productDeadline ? {reason:'Independent QA reached its 30-minute product budget'} : null);
      if (stopRequest && !evidence.operatorCancellation) {
        evidence.operatorCancellation = { reason: String(stopRequest.reason || 'Operator stopped owned synthetic QA').slice(0,1000), decision: 'cancel-workflow', owner: 'synthetic-fixture-only' };
        await officeTab(project.id, 'tasks'); const panel = page.getByRole('region', { name: 'Build and verify workflows' });
        await panel.getByRole('button', { name: 'Refresh workflows', exact: true }).click();
        await panel.getByRole('article', { name: `Workflow for ${taskTitle}`, exact: true }).getByRole('button', { name: 'Cancel workflow', exact: true }).click();
        return null;
      }
      if (current.status === 'waiting_approval' && current.approvalId && !approved.has(current.approvalId)) { approved.add(current.approvalId); await approveTaskAndContinue(project.id, current, taskTitle); return null; }
      const status = await api('/api/desktop/status');
      const permission = status.permissions.find(item => item.projectId === project.id && item.workerId === worker.id && !allowed.has(item.id));
      if (permission) {
        assert.ok(allowed.size < 120, 'Genuine provider test permission budget exhausted');
        assert.ok(permission.paths?.every(path => path.startsWith(join(profile, 'workspaces', project.id, worker.id))), 'Only this synthetic worker workspace can be approved');
        const card = page.getByRole('region', { name: 'Local tool permission requests' }).getByRole('article').filter({ hasText: permission.title });
        await card.getByRole('button', { name: 'Allow once', exact: true }).waitFor();
        await card.getByRole('button', { name: 'Allow once', exact: true }).click();
        allowed.add(permission.id); evidence.decisions.push({ kind: permission.kind, jobId: permission.jobId, title: permission.title, decision: 'allow-once', owner: 'synthetic-fixture-only' });
      }
      return null;
    }, 'genuine local model task within its bounded work budget', 1_860_000);
    evidence.workflow = workflow;
    evidence.genuineOutcome = { status: workflow.status, detail: workflow.detail, attempts: workflow.attempt, checks: workflow.checks };
    const actualDetail = await api(`/api/projects/${project.id}`);
    evidence.genuineRuns = actualDetail.runs.filter(run => run.taskId === task.id).map(run => ({ id: run.id, status: run.status, error: run.error, output: run.output, desktopJob: run.desktopJob }));
    check(workflow.status === 'ready_for_review', 'Genuine local model produced a file that passed actual recorded browser checks');
    const results = await api(`/api/projects/${project.id}/results`), result = results.results.find(item => item.runId === workflow.runId);
    check(!!result?.content && result.status === 'ready_for_review', 'The genuine generated HTML is available in Results for owner review');
    await officeTab(project.id, 'results');
    const getFrame = () => waitUntil(async () => page.frames().find(candidate => candidate.url().includes(`/results/${result.id}/preview`)), 'genuine generated product preview');
    let frame = await getFrame();
    const click = async selector => { ({ frame } = await focusDesktopQaPreview(application, page, result.id)); const target=typeof selector==='string'?frame.locator(selector):selector; await target.focus(); await frame.evaluate(() => window.focus()); await frame.waitForFunction(() => document.hasFocus(),null,{timeout:5_000}); await target.click({ delay: 50 }); };
    const reload = async () => {
      const expected = await frame.evaluate(() => Object.fromEntries(Array.from({length:localStorage.length},(_,index)=>{const key=localStorage.key(index);return [key,localStorage.getItem(key)];})));
      await waitUntil(async()=>{const {state}=await api(`/api/projects/${project.id}/results/${result.id}/preview-state`); return state.sourceHash===createHash('sha256').update(result.content).digest('hex') && Object.keys(state.data).length===Object.keys(expected).length && Object.keys(expected).every(key=>state.data[key]===expected[key]);}, 'actual preview storage acknowledgement before reload');
      await page.locator('[data-preview-save-state="saved"]').waitFor(); await page.reload(); frame = await getFrame();
    };
    evidence.ownerAcceptance = { case: productCase, resultId: result.id, sourceSha256: createHash('sha256').update(result.content).digest('hex'), status: 'checking' };
    await writeFile(join(output, 'genuine-product.html'), result.content);
    try {
      const observations=await contract.accept({frame,getFrame,check,click,reload});if(observations)evidence.ownerAcceptance.observations=observations;
      check(await frame.locator('h1:visible').count() > 0, 'Product contains a visible primary heading');
      evidence.accessibilityScope='Visible native controls checked for labels/aria-label/aria-labelledby/title; selected naming heuristic, not a full WCAG audit';
      const unnamedControls = await frame.evaluate(() => [...document.querySelectorAll('input:not([type=hidden]),textarea,select,button')].filter(element=>element.checkVisibility({visibilityProperty:true,checkOpacity:true})).filter(element => !((element.getAttribute('aria-label') || (element.getAttribute('aria-labelledby')||'').split(/\s+/).map(id=>document.getElementById(id)?.textContent||'').join(' ') || element.getAttribute('title') || (element.tagName === 'BUTTON' ? element.textContent : '') || [...(element.labels || [])].map(label => label.textContent).join('')).trim())).map(element => element.id || element.className || element.tagName));
      check(unnamedControls.length === 0, 'Visible product inputs/buttons have labels or ARIA names in the selected naming check: ' + JSON.stringify(unnamedControls));
      await frame.locator('html').screenshot({ path: join(output, 'product-preview.png') }); evidence.screenshots.push('product-preview.png');
      evidence.ownerAcceptance.status = 'passed';
    } catch (error) {
      evidence.ownerAcceptance.status = 'failed'; evidence.ownerAcceptance.failure = error.message;
      throw error;
    } finally {
      const message = evidence.ownerAcceptance.status === 'passed' ? 'Synthetic owner independent acceptance passed: ' + productCase + '. Model checks are recorded separately. Product remains ready for review.' : 'Synthetic owner independent acceptance failed: ' + evidence.ownerAcceptance.failure;
      await page.getByRole('textbox', { name: `Feedback on ${taskTitle}`, exact: true }).fill(message);
      await page.getByRole('button', { name: 'Save feedback', exact: true }).click();
      await waitUntil(async () => (await api(`/api/projects/${project.id}/results`)).feedback.some(item => item.resultId === result.id), 'independent owner feedback saved');
      evidence.ownerAcceptance.feedbackSaved = true;
      await screenshot('genuine-generated-product.png');
    }
    check((await api(`/api/projects/${project.id}/results`)).results.find(item => item.id === result.id).status === 'ready_for_review', 'Independent review feedback does not silently accept the product');
    if(process.env.AMP_QUALITY_MANAGER_BRIEFING === '1' && productDeadline - Date.now() > 30_000) {
      const briefing = await api(`/api/projects/${project.id}/manager/briefing`, 'POST', {requestId:crypto.randomUUID()});
      const managerRun = await waitUntil(async () => {const item=(await api(`/api/projects/${project.id}/runs/${briefing.run.id}`)).run; return ['completed','failed','cancelled'].includes(item.status)?item:null;}, 'genuine Manager report on actual product state', Math.min(600_000, productDeadline-Date.now()));
      evidence.managerBriefing = {runId:managerRun.id,status:managerRun.status,error:managerRun.error,output:managerRun.output,semanticAccuracy:'requires review of actual report; completed provider response alone is not proof'};
      check(managerRun.status === 'completed' && managerRun.output.trim().length > 0,'Manager produced a genuine report using the actual selected local model');
      const state=await fixtureState(); const exchange=state.providerExchanges.at(-1); const raw=await readFile(join(output,`provider-request-${exchange.turn}.json`),'utf8'); const request=JSON.parse(raw);
      const instructions=request.messages.find(message=>message.role==='system')?.content||'';
      const line=instructions.split('\n').find(line=>line.startsWith('{')&&line.includes('"desktopWorkflowsExcerptFirst12"'));
      const scope=line?JSON.parse(line):null; evidence.managerBriefing.structuredScope=scope?{desktopWorkflowsExcerptFirst12:scope.desktopWorkflowsExcerptFirst12,resultsMetadataExcerptFirst12:scope.resultsMetadataExcerptFirst12,sharedResultFeedbackExcerptFirst8:scope.sharedResultFeedbackExcerptFirst8}:null;
      check(scope?.desktopWorkflowsExcerptFirst12?.some(item=>item.workflowId===workflow.id&&item.status==='ready_for_review'&&item.lastCheck?.passed),'Genuine Manager prompt receives actual workflow and passed verification scope');
      check(!raw.includes(isolationCanary),'The other office private goal is absent from the genuine Manager prompt');
      check((await api(`/api/projects/${project.id}/results`)).results.find(item=>item.id===result.id).status==='ready_for_review','Manager reporting does not silently accept the checked product');
    }
    evidence.fixture = await fixtureState();
    check(evidence.errors.length === 0, 'The Office renderer has no uncaught frontend error during genuine inference');
  }
} catch (error) {
  evidence.failure = error.message;
  if (activeProject && activeWorker) {
    const file = await readFile(join(profile, 'workspaces', activeProject, activeWorker, 'index.html')).catch(() => null);
    if (file && file.length <= 80_000) { await writeFile(join(output, 'failed-genuine-product.html'), file); evidence.failedArtifact = { path: 'failed-genuine-product.html', bytes: file.length, sha256: createHash('sha256').update(file).digest('hex'), source: 'exact synthetic worker workspace file; not supplied by QA' }; }
  }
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
  if(application) {
    evidence.cleanup={shutdown:'pending',closed:false};
    try {await bounded(application.evaluate(()=>globalThis.__officeWorkflowQa?.shutdown()),15_000,'owned Office shutdown');evidence.cleanup.shutdown='completed';}catch(error){evidence.cleanup.shutdown=error.message;}
    try {await bounded(application.close(),15_000,'owned Electron close');evidence.cleanup.closed=true;}catch(error){evidence.cleanup.closeError=error.message;stopOwnedApplication('owned Electron close exceeded finite grace');await pause(250);evidence.cleanup.closed=application.process().exitCode!==null;}
  }
  clearTimeout(outerWatchdog);
  evidence.finalSourceSHA256=await fingerprint();
  evidence.finalTransitiveInputSHA256=await hashPaths(transitiveInputs);
  evidence.sourceUnchangedDuringRun=JSON.stringify(evidence.finalSourceSHA256)===JSON.stringify(sourceSHA256)&&JSON.stringify(evidence.finalTransitiveInputSHA256)===JSON.stringify(transitiveInputSHA256);
  evidence.compiledBundleUnchanged=createHash('sha256').update(await readFile(bundled)).digest('hex')===compiledBundleSHA256;
  evidence.finishedAtUtc=new Date().toISOString();
  evidence.elapsedSeconds=(Date.parse(evidence.finishedAtUtc)-Date.parse(evidence.startedAtUtc))/1000;
  evidence.finalVerdict=!evidence.failure&&!evidence.outerBudgetExceeded&&evidence.ownerAcceptance?.status==='passed'&&evidence.sourceUnchangedDuringRun&&evidence.compiledBundleUnchanged&&evidence.errors.length===0&&evidence.cleanup?.closed&&evidence.cleanup.shutdown==='completed'&&!evidence.forcedCleanup?'passed':evidence.failure?'failed':'incomplete-or-source-changed';
  await writeFile(join(output,'evidence.json'),JSON.stringify(evidence,null,2));
}
const saved = JSON.parse(await readFile(join(output, 'evidence.json'), 'utf8'));
assert.equal(saved.failure, undefined);
assert.equal(saved.finalVerdict,'passed','Overall genuine QA requires successful product checks, stable full source/asset closure, no frontend errors and closed owned resources');
console.log(JSON.stringify({ output, assertions: saved.assertions.length, ownerFixtureDecisions: saved.decisions.length, screenshots: saved.screenshots.length, realModelInference: !!liveBase }));
