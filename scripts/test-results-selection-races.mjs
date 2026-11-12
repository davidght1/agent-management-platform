import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

// Production ResultsPage with explicitly controlled GET timing and QA documents.
// No Office database, native/provider account, inference, model or app build.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = process.env.AMP_RESULTS_RACE_OUTPUT ? resolve(process.env.AMP_RESULTS_RACE_OUTPUT) : await mkdtemp(join(tmpdir(), 'office-results-selection-'));
await mkdir(output, { recursive: true });
const sourcePath = join(root, 'apps/web/src/components/ResultsPage.tsx');
const source = await readFile(sourcePath, 'utf8');
const candidates = [process.env.AMP_PREVIEW_BROWSER_EXECUTABLE,
  ...(process.platform === 'win32' ? [join(process.env.ProgramFiles || 'C:\\Program Files', 'Google/Chrome/Application/chrome.exe'), join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google/Chrome/Application/chrome.exe')] : process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'] : ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/opt/google/chrome/chrome'])];
const executablePath = candidates.find(candidate => candidate && existsSync(candidate));
assert.ok(executablePath, 'An existing Chrome/Chromium is required. This test never downloads one.');
const common = { projectId: 'project-a', kind: 'document', status: 'draft', summary: 'Explicit QA fixture, not model output.', url: null, workerId: null, taskId: null, runId: null, fileId: null, createdAt: '2026-11-12T00:00:00.000Z' };
const a = { ...common, id: 'result-a', title: 'QA result A', content: 'QA current document A.', supersedesResultId: 'result-history', updatedAt: '2026-11-12T00:00:02.000Z' };
const b = { ...common, id: 'result-b', title: 'QA result B', content: 'QA current document B.', updatedAt: '2026-11-12T00:00:01.000Z' };
const history = { ...common, id: 'result-history', title: 'QA historical result', content: 'QA historical document.', updatedAt: '2026-11-12T00:00:00.000Z' };
const evidence = { mode: 'production-results-component-with-controlled-GET-transport', sourceSha256: createHash('sha256').update(source).digest('hex'), providerCalls: 0, assertions: [], rendererErrors: [], mutationRequests: [], unexpectedRequests: [] };
const check = (condition, message) => { assert.ok(condition, message); evidence.assertions.push(message); console.info(`PASS ${message}`); };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
let results = [a, b], gate = null, browser, page;
const bundle = await build({
  stdin: { contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {ResultsPage} from ${JSON.stringify(sourcePath)};const detail={project:{id:'project-a',goal:'',archived:false,isTestOffice:false},workers:[],tasks:[],runs:[],files:[],approvals:[]};createRoot(document.getElementById('root')).render(React.createElement(ResultsPage,{detail,busy:false,mutate:async work=>{await work();return true;},onOpenWorker:()=>{},onOpenTasks:()=>{},onOpenKnowledge:()=>{}}));`, resolveDir: root, loader: 'jsx' },
  plugins: [{ name: 'captured-production-source', setup(builder) { builder.onLoad({ filter: /\/ResultsPage\.tsx$/ }, () => ({ contents: source, loader: 'tsx', resolveDir: dirname(sourcePath) })); } }],
  bundle: true, write: false, format: 'esm', jsx: 'automatic',
});
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  if (request.method !== 'GET') { if (evidence.mutationRequests.length < 20) evidence.mutationRequests.push({ path, method: request.method }); response.writeHead(405); response.end(); return; }
  if (path === '/') { response.setHeader('content-type', 'text/html; charset=utf-8'); response.end('<!doctype html><html><body><div id="root"></div><script type="module" src="/harness.js"></script></body></html>'); return; }
  if (path === '/harness.js') { response.setHeader('content-type', 'text/javascript; charset=utf-8'); response.end(bundle.outputFiles[0].text); return; }
  if (path === '/api/projects/project-a/results') { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ results, feedback: [] })); return; }
  const result = path === '/api/projects/project-a/results/result-a' ? a : path === '/api/projects/project-a/results/result-history' ? history : null;
  if (result) {
    const held = gate?.path === path ? gate : null;
    if (held) { held.started.resolve(); await held.release.promise; }
    response.setHeader('content-type', 'application/json'); response.statusCode = held?.status ?? 200;
    response.end(JSON.stringify(response.statusCode === 200 ? { result } : { error: { message: 'Controlled late historical lookup failure.' } })); return;
  }
  response.writeHead(404); response.end();
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;
async function freshPage() {
  await page?.close(); results = [a, b]; gate = null;
  page = await browser.newPage(); page.setDefaultTimeout(10000);
  page.on('pageerror', error => { if (evidence.rendererErrors.length < 20) evidence.rendererErrors.push(error.message.slice(0, 1000)); });
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    if (evidence.unexpectedRequests.length < 20) evidence.unexpectedRequests.push(new URL(route.request().url()).origin);
    return route.abort();
  });
  await page.goto(origin);
  await page.locator('.result-workspace h2').filter({ hasText: a.title }).waitFor();
}
function hold(path, status = 200) { gate = { path, status, started: deferred(), release: deferred() }; return gate; }
async function waitStarted(held) {
  let timer;
  try { await Promise.race([held.started.promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The controlled delayed GET was not requested.')), 5000); })]); }
  finally { clearTimeout(timer); }
}
async function release(held) {
  const response = page.waitForResponse(candidate => new URL(candidate.url()).pathname === held.path);
  held.release.resolve(); await (await response).finished();
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  gate = null;
}
async function selectB() {
  await page.locator('.result-card').filter({ has: page.getByRole('heading', { name: b.title, exact: true }) }).click();
  await page.locator('.result-workspace h2').filter({ hasText: b.title }).waitFor();
}
try {
  browser = await chromium.launch({ executablePath, headless: true, args: process.platform === 'linux' ? ['--no-sandbox'] : [] });
  await freshPage();
  const retained = hold('/api/projects/project-a/results/result-a'); results = [];
  await page.getByRole('button', { name: 'Refresh', exact: true }).click(); await waitStarted(retained);
  await selectB(); await release(retained);
  check(await page.locator('.result-workspace h2').innerText() === b.title, 'A late bounded-list fallback for A cannot replace the newer explicit selection B');
  await page.screenshot({ path: join(output, 'bounded-list-selection-preserved.png') });

  await freshPage();
  const historical = hold('/api/projects/project-a/results/result-history');
  await page.getByRole('button', { name: 'View previous version', exact: true }).click(); await waitStarted(historical);
  await selectB(); await release(historical);
  check(await page.locator('.result-workspace h2').innerText() === b.title && await page.locator('.result-card').filter({ hasText: history.title }).count() === 0, 'A late historical GET cannot override a newer result selection or insert an unrequested historical card');

  await freshPage();
  const outputs = hold('/api/projects/project-a/results/result-history');
  await page.getByRole('button', { name: 'View previous version', exact: true }).click(); await waitStarted(outputs);
  await page.getByRole('group', { name: 'Result views', exact: true }).getByRole('button', { name: /^Agent outputs/ }).click(); await release(outputs);
  check(await page.getByRole('heading', { name: 'Completed agent outputs', exact: true }).count() === 1 && await page.locator('.result-workspace').count() === 0, 'A late historical GET cannot switch back from the newer Agent outputs tab');

  await freshPage();
  const failed = hold('/api/projects/project-a/results/result-history', 404);
  await page.getByRole('button', { name: 'View previous version', exact: true }).click(); await waitStarted(failed);
  await selectB(); await release(failed);
  check(await page.locator('.result-workspace h2').innerText() === b.title && await page.locator('.results-load-error').count() === 0, 'A stale historical lookup error cannot replace or attach an obsolete error to the current result');
  check(evidence.rendererErrors.length === 0 && evidence.mutationRequests.length === 0 && evidence.unexpectedRequests.length === 0, 'Selection race fixtures produce no renderer exception, API mutation, provider call or external network request');
  evidence.passed = true;
} catch (error) {
  evidence.passed = false; evidence.failure = error.stack?.slice(0, 4000);
  await page?.screenshot({ path: join(output, 'failure.png') }).catch(() => {}); throw error;
} finally {
  gate?.release.resolve(); await browser?.close(); server.closeAllConnections(); await new Promise(done => server.close(done));
  await writeFile(join(output, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`);
  console.info(`Results selection evidence: ${join(output, 'evidence.json')}`);
}
