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
import { productControlNames } from './desktop-qa-accessibility.mjs';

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
assert.ok(process.env.AMP_QUALITY_ARCHIVE_REQUEST,'Select an exact archived genuine artifact for owner replay');
let repair;
if(process.env.AMP_QUALITY_ARCHIVE_REQUEST) {
  const requestPath=resolve(process.env.AMP_QUALITY_ARCHIVE_REQUEST), allowed=dirname(output)+sep;
  assert.ok(requestPath.startsWith(allowed)&&basename(requestPath).startsWith('archive-request-')&&requestPath.endsWith('.json'),'Repair request must be an owned QA request file');
  const input=JSON.parse(await readFile(requestPath,'utf8'));const sourcePath=resolve(dirname(output),input.sourcePath);
  assert.ok(sourcePath.startsWith(allowed)&&['failed-genuine-product.html','genuine-product.html'].includes(basename(sourcePath)),'Only a preserved genuine QA artifact may seed a repair');
  const bytes=await readFile(sourcePath);const sha256=createHash('sha256').update(bytes).digest('hex');
  const originalEvidencePath=join(dirname(sourcePath),'evidence.json'),original=JSON.parse(await readFile(originalEvidencePath,'utf8'));
  assert.ok(bytes.length<=80_000&&sha256===input.sourceSha256&&original.modelInferenceTested&&original.syntheticOwnerOnly,'Repair must preserve actual archived model bytes');
  const recorded=original.failedArtifact?.sha256||original.ownerAcceptance?.sourceSha256;
  assert.equal(recorded,sha256,'The original genuine run receipt must bind this source');
  assert.ok(Array.isArray(input.feedback)&&input.feedback.length>0&&input.feedback.length<=12&&input.feedback.every(item=>typeof item==='string'&&item.length<=2000),'Use concrete bounded owner feedback');
  repair={sourcePath,sourceSha256:sha256,originalEvidencePath,originalModel:original.genuineModel,feedback:input.feedback,bytes};
}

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
        if(request.url==='/api/chat'){fixture.unexpectedRequests.push('inference-forbidden-in-owner-replay');response.statusCode=409;return response.end('{}');}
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
  office = createDesktopOffice({ database,runtimes,encryptionKey:randomBytes(32).toString('base64'),userId:owner,userName:'Synthetic archived-artifact QA owner',dataDirectory:profile,version:'archived-owner-replay-qa',platform:process.platform });
  server = await createDesktopHttpServer({ webDirectory:${JSON.stringify(join(root, 'apps/web/dist'))}, office,identity:{id:owner,name:'Synthetic archived-artifact QA owner'} });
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
const getSourcePaths = async () => ['package-lock.json','apps/desktop/package.json','scripts/desktop-genuine-quality-cases.mjs','scripts/test-desktop-genuine-quality.mjs','scripts/test-desktop-archived-owner-replay.mjs','scripts/desktop-qa-focus.mjs','scripts/desktop-qa-accessibility.mjs',...await sourceFiles('apps/desktop/src'),...await sourceFiles('apps/office-api/src'),...await sourceFiles('apps/office-api/drizzle'),...await sourceFiles('packages/office-contracts/src'),...await sourceFiles('apps/web/src'),...await sourceFiles('apps/web/dist')].sort();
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

const evidence = { kind: 'actual-desktop-archived-genuine-artifact-owner-replay', productCase, acceptanceGoal: contract.goal, actualTaskGoal:'No provider task: explicit owner imports and independently reviews an archived model artifact', syntheticOwnerOnly: true, nativeProviderLoginTested: false, modelInferenceTested: false, notModelRunCompletionProof:true, assertions: [], decisions: [], screenshots: [], errors: [], fixture: null };
evidence.sourceSHA256 = sourceSHA256;
if(repair)evidence.archivedSource={sourcePath:repair.sourcePath,sourceSha256:repair.sourceSha256,originalEvidencePath:repair.originalEvidencePath,feedback:repair.feedback,originalModel:repair.originalModel,seedBy:'explicit synthetic owner import of archived genuine model source; no new generation or provider run'};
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

try {
  application = await _electron.launch({ executablePath: process.env.AMP_WORKFLOW_TEST_EXECUTABLE ?? createRequire(import.meta.url)('electron'), args: [bundled], env: { ...process.env }, timeout: 30_000 });
  applicationIdentity=processIdentity(application.process().pid);evidence.applicationIdentity=applicationIdentity;
  page = await application.firstWindow();page.setDefaultTimeout(20_000);page.setDefaultNavigationTimeout(30_000);
  await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor();
  page.on('pageerror', error => evidence.errors.push(error.message.slice(0, 500)));
  const {project}=await api('/api/projects','POST',{name:'Archived genuine '+productCase+' — independent owner replay',goal:'Review exact model-built artifact; no new model inference or run completion is claimed',template:'blank'},201);
  activeProject=project.id;
  check((await api(`/api/projects/${project.id}`)).workers.some(item=>item.isManager),'Independent replay office contains its own Manager');
  const {result}=await api(`/api/projects/${project.id}/results`,'POST',{title:taskTitle,kind:'code',status:'draft',content:repair.bytes.toString('utf8'),summary:'Byte-exact archived model artifact '+repair.sourceSha256+' imported by the synthetic owner for independent UI review; no provider completion or browser-check receipt is fabricated'},201);
  evidence.decisions.push({kind:'archived-source-adoption',decision:'import-draft-for-independent-review',owner:'synthetic-fixture-only',sourceSha256:repair.sourceSha256,resultId:result.id});
  check(createHash('sha256').update(result.content).digest('hex')===repair.sourceSha256,'Actual draft Result preserves the archived genuine source byte-for-byte');
  await officeTab(project.id,'results');
    const getFrame = () => waitUntil(async () => page.frames().find(candidate => candidate.url().includes(`/results/${result.id}/preview`)), 'genuine generated product preview');
    let frame = await getFrame();
    const previewSourceHash=new URL(frame.url()).searchParams.get('sourceHash');assert.match(previewSourceHash||'',/^[a-f0-9]{64}$/,'Preview must identify its actual server-bound source revision');
    const click = async selector => { ({ frame } = await focusDesktopQaPreview(application, page, result.id)); const target=typeof selector==='string'?frame.locator(selector):selector; await target.focus(); await frame.evaluate(() => window.focus()); await frame.waitForFunction(() => document.hasFocus(),null,{timeout:5_000}); await target.click({ delay: 50 }); };
    const reload = async () => {
      const expected = await frame.evaluate(() => Object.fromEntries(Array.from({length:localStorage.length},(_,index)=>{const key=localStorage.key(index);return [key,localStorage.getItem(key)];})));
      await waitUntil(async()=>{const {state}=await api(`/api/projects/${project.id}/results/${result.id}/preview-state`); return state.sourceHash===previewSourceHash && Object.keys(state.data).length===Object.keys(expected).length && Object.keys(expected).every(key=>state.data[key]===expected[key]);}, 'actual preview storage acknowledgement before reload');
      await page.locator('[data-preview-save-state="saved"]').waitFor(); await page.reload(); frame = await getFrame();
    };
    evidence.ownerAcceptance = { case: productCase, resultId: result.id, sourceSha256: createHash('sha256').update(result.content).digest('hex'), previewSourceHash, status: 'checking' };
    await writeFile(join(output, 'genuine-product.html'), result.content);
    evidence.initialControlAriaSnapshots=await productControlNames(frame,productDeadline);
    try {
      const observations=await contract.accept({frame,getFrame,check,click,reload});if(observations)evidence.ownerAcceptance.observations=observations;
      check(await frame.locator('h1:visible').count() > 0, 'Product contains a visible primary heading');
      evidence.accessibilityScope='Public Playwright computed ARIA JSON naming; not a complete WCAG audit';
      evidence.controlAriaSnapshots=await productControlNames(frame,productDeadline);
      check(evidence.controlAriaSnapshots.every(item=>item.name),'Visible controls have computed accessible names');
      await frame.locator('html').screenshot({ path: join(output, 'product-preview.png') }); evidence.screenshots.push('product-preview.png');
      evidence.ownerAcceptance.status = 'passed';
    } catch (error) {
      evidence.ownerAcceptance.status = 'failed'; evidence.ownerAcceptance.failure = error.message;
      throw error;
    } finally {
      evidence.finalControlAriaSnapshots=await productControlNames(frame,productDeadline).catch(error=>({error:error.message}));
      const message = evidence.ownerAcceptance.status === 'passed' ? 'Synthetic owner independent acceptance passed: ' + productCase + '. Model checks are recorded separately. Draft remains unaccepted; this is archived-source replay, not provider completion proof.' : 'Synthetic owner independent acceptance failed: ' + evidence.ownerAcceptance.failure;
      await page.getByRole('textbox', { name: `Feedback on ${taskTitle}`, exact: true }).fill(message);
      await page.getByRole('button', { name: 'Save feedback', exact: true }).click();
      await waitUntil(async () => (await api(`/api/projects/${project.id}/results`)).feedback.some(item => item.resultId === result.id), 'independent owner feedback saved');
      evidence.ownerAcceptance.feedbackSaved = true;
      await screenshot('genuine-generated-product.png');
    }
    check((await api(`/api/projects/${project.id}/results`)).results.find(item => item.id === result.id).status === 'draft', 'Independent replay feedback preserves draft status without forged completion or acceptance');
    evidence.fixture = await fixtureState();
    check(evidence.fixture.toolTurns===0&&evidence.fixture.plainTurns===0&&evidence.fixture.unexpectedRequests.length===0,'Independent owner replay performed no model inference or native tool run');
    check(evidence.errors.length === 0, 'The Office renderer has no uncaught error during independent archive replay');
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
console.log(JSON.stringify({ output, assertions: saved.assertions.length, ownerFixtureDecisions: saved.decisions.length, screenshots: saved.screenshots.length, realModelInference: false }));
