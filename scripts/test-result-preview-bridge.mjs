import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { buildPreviewDocument } from '../apps/office-api/src/preview-bootstrap.ts';
// Controlled browser/component fixtures only: no provider calls, account sign-in,
// user profile, app database, model download or native-machine execution.
// Run: node --import tsx scripts/test-result-preview-bridge.mjs
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = process.env.AMP_PREVIEW_BRIDGE_OUTPUT ? resolve(process.env.AMP_PREVIEW_BRIDGE_OUTPUT) : await mkdtemp(join(tmpdir(), 'office-preview-bridge-'));
await mkdir(output, { recursive: true });
const candidates = [process.env.AMP_PREVIEW_BROWSER_EXECUTABLE,
  ...(process.platform === 'win32' ? [join(process.env.ProgramFiles || 'C:\\Program Files', 'Google/Chrome/Application/chrome.exe'), join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google/Chrome/Application/chrome.exe')] : process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'] : ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/opt/google/chrome/chrome'])];
const browserExecutable = candidates.find(candidate => candidate && existsSync(candidate));
assert.ok(browserExecutable, 'An existing Chrome/Chromium executable is required. Set AMP_PREVIEW_BROWSER_EXECUTABLE; this script never downloads a browser.');
const policy="sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const result={id:'result-a',projectId:'project-a',title:'Persistent product fixture',kind:'code',status:'draft',summary:'',content:'source-a',url:null,workerId:null,taskId:null,runId:null,fileId:null,createdAt:'2026-11-12T00:00:00.000Z',updatedAt:'2026-11-12T00:00:00.000Z'};
let state={resultId:result.id,revision:5,sourceHash:'a'.repeat(64),data:JSON.parse('{"count":"2","safe":"</script><script>window.hacked=1</script>"}')};
const requests=[], assertions=[], errors=[];let lostAck=false, holdPut=false, heldPut=null;
let fixtureResults = [], retainedFixture = null;
const bundle=await build({stdin:{contents:`
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {ResultPreview} from ${JSON.stringify(join(root,'apps/web/src/components/ResultPreview.tsx'))};
  import {ResultMaterial,ResultsPage} from ${JSON.stringify(join(root,'apps/web/src/components/ResultsPage.tsx'))};
  import {bindPreviewUnloadGuard} from ${JSON.stringify(join(root,'apps/web/src/preview-unsaved.ts'))};
  let current=${JSON.stringify(result)},mode='bridge';
  const root=createRoot(document.getElementById('root'));
  const detail={project:{id:current.projectId,goal:'',archived:false,isTestOffice:false},workers:[],tasks:[],runs:[],files:[],approvals:[]};
  function render(){
    root.render(mode==='results' ? React.createElement(ResultsPage,{detail,busy:false,mutate:async work=>{await work();return true;},onOpenWorker:()=>{},onOpenTasks:()=>{},onOpenKnowledge:()=>{}}) : React.createElement(mode==='material'?ResultMaterial:ResultPreview,{result:current}));
  }
  window.updateResult=next=>{current={...current,...next};render();};
  window.showMaterial=content=>{mode='material';current={...current,kind:'code',content};render();};
  window.showResults=()=>{mode='results';render();};
  bindPreviewUnloadGuard(window);
  window.previewExitCheck=(action,expectedToken)=>{const detail={action,expectedToken};window.dispatchEvent(new CustomEvent('office-preview-exit-check',{cancelable:true,detail}));return detail;};
  render();
`,resolveDir:root,loader:'jsx'},bundle:true,write:false,format:'esm',jsx:'automatic'});
const html=()=>`<!doctype html><html><body><output id="count"></output><input aria-label="Unsaved input"><button id="add">Add</button><script>const count=document.getElementById('count');count.textContent=localStorage.getItem('count')||'0';document.getElementById('add').onclick=()=>{const next=Number(count.textContent)+${state.sourceHash[0]==='a'?1:2};localStorage.setItem('count',String(next));count.textContent=next;};</script></body></html>`;
const server=createServer(async(req,res)=>{
const url=new URL(req.url,'http://localhost');
if(url.pathname==='/'){res.setHeader('content-type','text/html; charset=utf-8');res.end('<!doctype html><html><body><div id="root"></div><script type="module" src="/harness.js"></script></body></html>');return;}
if(url.pathname==='/harness.js'){res.setHeader('content-type','text/javascript; charset=utf-8');res.end(bundle.outputFiles[0].text);return;}
if(url.pathname==='/api/projects/project-a/results'){res.setHeader('content-type','application/json');res.end(JSON.stringify({results:fixtureResults,feedback:[]}));return;}
if(url.pathname==='/api/projects/project-a/results/result-a'&&retainedFixture){res.setHeader('content-type','application/json');res.end(JSON.stringify({result:retainedFixture}));return;}
if(url.pathname.endsWith('/preview-state')){
if(req.method==='PUT'){let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);requests.push(body);
if(body.sourceHash!==state.sourceHash||body.expectedRevision!==state.revision){res.writeHead(409,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:'Controlled state conflict'}}));return;}
if(holdPut)await new Promise(done=>{heldPut=done;});state={...state,revision:state.revision+1,data:body.data};if(lostAck){lostAck=false;res.writeHead(503,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:'Controlled lost acknowledgement'}}));return;}}
res.setHeader('content-type','application/json');res.end(JSON.stringify({state}));return;}
if(url.pathname.endsWith('/preview')){res.setHeader('content-type','text/html; charset=utf-8');res.setHeader('content-security-policy',policy);res.end(buildPreviewDocument(html(),{...state,nonce:url.searchParams.get('previewNonce'),parentOrigin:`http://127.0.0.1:${server.address().port}`}));return;}
res.writeHead(404);res.end();
});await new Promise(done=>server.listen(0,'127.0.0.1',done));
let browser, page;
const check=(value,message)=>{assert.ok(value,message);assertions.push(message);console.info('PASS '+message);};
const frame=()=>page.frames().find(item=>item.url().includes('/preview?'));
async function saved(){await page.locator('[data-preview-save-state="saved"]').waitFor();}
async function reload(){const previous=await page.locator('iframe').getAttribute('src');await page.getByRole('button',{name:'Load saved preview and discard unsaved input',exact:true}).click();await page.waitForFunction(old=>document.querySelector('iframe')?.getAttribute('src')!==old&&document.querySelector('iframe')&&document.querySelector('[data-preview-save-state="saved"]'),previous);}
try{
browser=await chromium.launch({executablePath:browserExecutable,headless:true,args:process.platform==='linux'?['--no-sandbox']:[]});page=await browser.newPage();await page.addInitScript(()=>window.addEventListener('message',event=>{if(event.data?.channel==='office-result-preview-v1'&&event.data.type==='ready')window.__lastPreviewReady=event.data;}));page.on('pageerror',error=>errors.push(error.message));
await page.goto(`http://127.0.0.1:${server.address().port}`);await saved();
check(await frame().locator('#count').innerText()==='2','Storage is hydrated synchronously before generated code reads it');
check(await frame().evaluate(()=>typeof window.hacked)==='undefined','Saved HTML-like storage values cannot escape the trusted bootstrap script');
await frame().locator('#add').click();await saved();check(state.data.count==='3'&&state.revision===6,'A real generated-product click persists its scoped localStorage through the parent CAS endpoint');
await frame().evaluate(()=>{localStorage.setItem('foo','temporary');localStorage.bar='עברית';delete localStorage.foo;localStorage.setItem('__proto__','own data');});await saved();
check(state.data.bar==='עברית'&&!Object.hasOwn(state.data,'foo')&&state.data.__proto__==='own data','Rapid mutations, property access/deletion and prototype-named keys persist without prototype pollution');
await reload();check(await frame().locator('#count').innerText()==='3'&&await frame().evaluate(()=>localStorage.getItem('bar'))==='עברית','An explicit preview reload restores saved UTF-8 product data');
check(await frame().evaluate(()=>('bar' in localStorage)&&Object.keys(localStorage).includes('bar')&&localStorage.bar==='עברית'),'Native Storage property existence and enumeration survive a saved reload');const oldDocument=await page.evaluate(()=>window.__lastPreviewReady);const oldTime=await frame().evaluate(()=>performance.timeOrigin);await frame().evaluate(()=>location.reload());await frame().waitForLoadState('domcontentloaded');await saved();await frame().waitForFunction(old=>performance.timeOrigin!==old,oldTime);await frame().locator('#add').click();await saved();check(state.data.count==='4','A generated document self-reload resets its sequence and subsequent edits still persist');const oldMessageWrites=requests.length;await page.evaluate(old=>window.dispatchEvent(new MessageEvent('message',{origin:'null',source:document.querySelector('iframe').contentWindow,data:{...old,type:'state',sequence:999,data:{stale:'must not persist'}}})),oldDocument);await page.waitForTimeout(50);check(requests.length===oldMessageWrites,'Messages from the prior document cannot write after a same-URL iframe reload');
state={...state,revision:state.revision+1,data:{...state.data,count:'99'}};await frame().locator('#add').click();await page.locator('[data-preview-save-state="error"]').waitFor();
check(state.data.count==='99'&&await frame().locator('#count').innerText()==='5','A stale frame save preserves both the newer server state and the unsaved current product state');
await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
const dirtyExit=await page.evaluate(()=>window.previewExitCheck());
check(dirtyExit.dirty&&dirtyExit.token&&(await page.evaluate(()=>window.previewExitCheck())).token===dirtyExit.token,'The trusted exit contract gives an unchanged dirty preview a stable opaque snapshot token');
const noMoreWrites=requests.length;await frame().locator('#add').click();await page.waitForTimeout(50);check(requests.length===noMoreWrites&&await frame().locator('#count').innerText()==='6','Further edits after a save conflict remain local and do not overwrite server data');const pendingDownload=page.waitForEvent('download');await page.getByRole('button',{name:'Export preview data',exact:true}).click();const download=await pendingDownload;let text='';for await(const chunk of await download.createReadStream())text+=chunk;check(JSON.parse(text).count==='6','The owner can export unsaved preview data before deciding to reload');
const editedExit=await page.evaluate(()=>window.previewExitCheck());
check(editedExit.dirty&&editedExit.token!==dirtyExit.token,'A newer local storage edit invalidates an earlier native discard snapshot');
check((await page.evaluate(token=>window.previewExitCheck('arm-close',token),editedExit.token)).armed,'The owner-approved current dirty snapshot can arm one trusted close');
const syntheticExit=await page.evaluate(()=>{const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event);return event.defaultPrevented;});
check(syntheticExit,'A synthetic beforeunload probe still reports unsaved data instead of consuming an owner approval');
await frame().getByLabel('Unsaved input').fill('new input during owner prompt');
await page.waitForFunction(old=>window.previewExitCheck().token!==old,editedExit.token);
const inputExit=await page.evaluate(token=>window.previewExitCheck('arm-close',token),editedExit.token);
check(inputExit.dirty&&!inputExit.armed&&inputExit.token!==editedExit.token,'UI-only input during a pending native discard prompt invalidates its older snapshot approval');
await reload();check(await frame().locator('#count').innerText()==='99','Explicit conflict reload restores the other writer’s current saved data');
await frame().getByLabel('Unsaved input').fill('keep this draft');let origin=await frame().evaluate(()=>performance.timeOrigin);await page.evaluate(()=>window.updateResult({updatedAt:'2026-11-12T00:00:01.000Z',status:'accepted'}));await page.waitForTimeout(100);
check(await frame().evaluate(()=>performance.timeOrigin)===origin&&await frame().getByLabel('Unsaved input').inputValue()==='keep this draft','Feedback/status metadata changes do not reload the frame or discard unsaved input');
state={...state,sourceHash:'b'.repeat(64),data:{}};await page.evaluate(()=>window.updateResult({updatedAt:'2026-11-12T00:00:02.000Z',content:'source-b'}));await page.locator('[data-preview-save-state="error"]').waitFor();
check(await frame().evaluate(()=>performance.timeOrigin)===origin&&await frame().getByLabel('Unsaved input').inputValue()==='keep this draft','A changed artifact preserves the interactive old preview until explicit replacement');
await reload();check(await frame().locator('#count').innerText()==='0','Loading a new artifact generation resets source-bound data instead of leaking old-version state');
origin=await frame().evaluate(()=>performance.timeOrigin);await page.evaluate(()=>window.updateResult({updatedAt:'2026-11-12T00:00:03.000Z',status:'draft'}));await page.waitForTimeout(100);check(await frame().evaluate(()=>performance.timeOrigin)===origin,'Metadata updates stay non-destructive after an explicit reload too');
const before=requests.length;await frame().evaluate(()=>parent.postMessage({channel:'office-result-preview-v1',type:'state',nonce:'wrong-nonce',sourceHash:'b'.repeat(64),resultId:'result-a',sequence:999,data:{injected:'foreign'}},'*'));await page.waitForTimeout(50);check(requests.length===before,'A message with a different frame nonce cannot trigger an authenticated state write');
check(await frame().evaluate(()=>{try{return parent.document.body.textContent==='';}catch{return true;}}),'The storage bridge preserves the opaque parent DOM boundary');
check(await frame().evaluate(()=>typeof window.require)==='undefined','The generated product never receives Node access');
lostAck=true;await frame().locator('#add').click();await page.locator('[data-preview-save-state="error"]').waitFor();check(state.data.count==='2','A lost acknowledgement never masquerades as a confirmed save');await reload();check(await frame().locator('#count').innerText()==='2','Explicit reload can recover the actual committed data after a lost acknowledgement');
holdPut=true;await frame().locator('#add').click();const putDeadline=Date.now()+10000;while(!heldPut&&Date.now()<putDeadline)await new Promise(done=>setTimeout(done,10));assert.ok(heldPut,'The controlled pending save must reach the state endpoint within ten seconds.');await frame().evaluate(()=>location.reload());await frame().waitForLoadState('domcontentloaded');await page.locator('[data-preview-save-state="error"]').waitFor();const recoveryDownloadPromise=page.waitForEvent('download');await page.getByRole('button',{name:'Export previous unsaved preview data',exact:true}).click();const recoveryDownload=await recoveryDownloadPromise;let recoveryText='';for await(const chunk of await recoveryDownload.createReadStream())recoveryText+=chunk;check(JSON.parse(recoveryText).previousUnconfirmedStates.some(item=>item.data.count==='4'),'A self-reload during an unacknowledged PUT preserves the previous unsaved state for explicit recovery export');heldPut();holdPut=false;heldPut=null;await page.waitForTimeout(50);await reload();check(await frame().locator('#count').innerText()==='4','Explicit reload recovers the eventually committed state after a pending-write document reload');const validReady=await page.evaluate(()=>window.__lastPreviewReady);const writesBeforeForged=requests.length;await page.evaluate(value=>window.dispatchEvent(new MessageEvent('message',{origin:'null',source:document.querySelector('iframe').contentWindow,data:{...value,documentId:'forged-document-123456',data:{count:'999'}}})),validReady);await page.locator('[data-preview-save-state="error"]').waitFor();check(requests.length===writesBeforeForged&&state.data.count==='4','A forged ready message cannot claim unknown data was saved without a real PUT acknowledgement');await reload();
await frame().evaluate(()=>setTimeout(()=>{throw new Error('Intentional generated-product fixture failure');},0));await page.getByRole('alert').waitFor();check((await page.getByRole('alert').innerText()).includes('Intentional generated-product fixture failure'),'Actual generated-product runtime exceptions become visible in the parent review surface');
await page.screenshot({path:output+'/preview-conflict-runtime.png'});
// Exercise the full trusted material wrapper through HTML → document → the same
// HTML. An old dismissal must never suppress recovery for a later generation.
const materialSource=html();
await page.evaluate(content=>window.showMaterial(content),materialSource);
await page.getByRole('group',{name:'Deliverable view',exact:true}).waitFor();await saved();
await frame().getByLabel('Unsaved input').fill('first retained draft');
let materialOrigin=await frame().evaluate(()=>performance.timeOrigin);
await page.evaluate(()=>window.updateResult({kind:'document',content:'A controlled replacement report',updatedAt:'2026-11-12T00:00:04.000Z'}));
await page.locator('[data-preview-save-state="error"]').waitFor();
check(await frame().evaluate(()=>performance.timeOrigin)===materialOrigin&&await frame().getByLabel('Unsaved input').inputValue()==='first retained draft','The full Results material preserves the old HTML frame when a remote update becomes a document');
await page.getByRole('button',{name:'Dismiss previous preview and discard unsaved input',exact:true}).click();
await page.locator('iframe').waitFor({state:'detached'});
check(await page.locator('iframe').count()===0,'Only an explicit dismissal removes a retained previous HTML preview');
await page.evaluate(content=>window.updateResult({kind:'code',content,updatedAt:'2026-11-12T00:00:05.000Z'}),materialSource);await saved();
await frame().getByLabel('Unsaved input').fill('second retained draft');materialOrigin=await frame().evaluate(()=>performance.timeOrigin);
await page.evaluate(()=>window.updateResult({kind:'document',content:'A second controlled replacement report',updatedAt:'2026-11-12T00:00:06.000Z'}));
await page.locator('[data-preview-save-state="error"]').waitFor();
check(await frame().evaluate(()=>performance.timeOrigin)===materialOrigin&&await frame().getByLabel('Unsaved input').inputValue()==='second retained draft','Returning to identical HTML resets dismissal so a later kind change preserves the new interactive draft');

// The default result is a durable UI selection. Background activity and the
// bounded result list must not replace a live product that the owner is using.
retainedFixture={...result,content:materialSource,updatedAt:'2026-11-12T00:00:07.000Z'};fixtureResults=[retainedFixture];
await page.evaluate(()=>window.showResults());await page.getByRole('heading',{name:'Results',exact:true}).waitFor();await saved();
await frame().getByLabel('Unsaved input').fill('pinned product draft');const pinnedOrigin=await frame().evaluate(()=>performance.timeOrigin);
const newerFixture={...retainedFixture,id:'result-b',title:'Newer QA result',updatedAt:'2026-11-12T00:00:08.000Z'};
fixtureResults=[newerFixture,retainedFixture];
await page.getByRole('button',{name:'Refresh',exact:true}).click();await page.getByRole('heading',{name:'Newer QA result',exact:true}).waitFor();
check(await page.locator('.result-workspace h2').innerText()===result.title&&await frame().evaluate(()=>performance.timeOrigin)===pinnedOrigin&&await frame().getByLabel('Unsaved input').inputValue()==='pinned product draft','A newer result on background refresh cannot replace the initially selected interactive product');
fixtureResults=[newerFixture];const retainedLookup=page.waitForResponse(response=>response.url().endsWith('/api/projects/project-a/results/result-a'));
await page.getByRole('button',{name:'Refresh',exact:true}).click();await retainedLookup;await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
check(await page.locator('.result-workspace h2').innerText()===result.title&&await frame().evaluate(()=>performance.timeOrigin)===pinnedOrigin&&await frame().getByLabel('Unsaved input').inputValue()==='pinned product draft','A selected result omitted by the bounded list is revalidated and retained without discarding its preview');
await page.screenshot({path:output+'/preview-retention.png'});
assert.ok(errors.every(message=>message.includes('Intentional generated-product fixture failure')), 'Unexpected generated or parent runtime errors must fail this fixture suite.');
await writeFile(output+'/evidence.json',JSON.stringify({mode:'production-preview-component-with-controlled-state-transport',nativeProviderLoginTested:false,browserExecutable,assertions,requests,expectedGeneratedErrors:errors,providerCalls:0,passed:true},null,2));
}catch(error){if(page)await page.screenshot({path:output+'/failure.png'}).catch(()=>{});await writeFile(output+'/evidence.json',JSON.stringify({mode:'production-preview-component-with-controlled-state-transport',assertions,requests,expectedGeneratedErrors:errors,providerCalls:0,passed:false,failure:error.stack},null,2));throw error;}
finally{if(heldPut)heldPut();await browser?.close();server.closeAllConnections();await new Promise(done=>server.close(done));console.info('Controlled preview proof: '+output+'/evidence.json');}
