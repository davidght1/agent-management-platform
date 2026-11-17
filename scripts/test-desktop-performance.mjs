import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { cpus, freemem, loadavg, tmpdir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

// Real protected API/UI with a new disk database and synthetic history only.
// No native provider, real auth directory, downloads or inference is opened.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = process.env.AMP_PERFORMANCE_OUTPUT ? resolve(process.env.AMP_PERFORMANCE_OUTPUT) : await mkdtemp(join(tmpdir(), 'agent-office-performance-'));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(output, 'profile-'));
const bundle = join(profile, 'performance-adapter.mjs');
await build({ stdin: { contents: `export { openDesktopDatabase } from ${JSON.stringify(join(root, 'apps/desktop/src/database.ts'))}; export { createDesktopOffice } from ${JSON.stringify(join(root, 'apps/desktop/src/office.ts'))}; export { createDesktopHttpServer } from ${JSON.stringify(join(root, 'apps/desktop/src/server.ts'))}; export { OfficeStore } from ${JSON.stringify(join(root, 'apps/office-api/src/store.ts'))}; export { managerSnapshot, fitManagerSnapshot } from ${JSON.stringify(join(root, 'apps/office-api/src/manager.ts'))};`, resolveDir: root, loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', target: 'node24', outfile: bundle });
const { openDesktopDatabase, createDesktopOffice, createDesktopHttpServer, OfficeStore, managerSnapshot, fitManagerSnapshot } = await import(pathToFileURL(bundle).href);
const evidence = { mode: 'synthetic-history-protected-desktop-performance', providerInferenceTested: false, baselineCommit: '738481f6ecf3a0df53c6ba11e81dbd1ce802cd4e', startedAt: new Date().toISOString(), hardware: { cpu: cpus()[0]?.model, logicalCpus: cpus().length, totalMemoryBytes: totalmem(), freeMemoryBytes: freemem(), loadAverage: loadavg(), node: process.version }, sources: {}, startup: {}, datasets: [], assertions: [], errors: [], ui: [], limitations: ['Synthetic completed model responses and authored HTML; no inference or provider credentials.', 'Percentiles describe only this machine and sample counts; concurrent agents may compete for CPU after the initial API baseline.', 'The API and its loopback client share one Node process. Renderer heap is measured separately.'] };
for (const path of ['apps/desktop/src/database.ts', 'apps/desktop/src/server.ts', 'apps/desktop/src/office.ts', 'apps/office-api/src/store.ts', 'apps/office-api/src/manager.ts', 'apps/office-api/src/results.ts', 'apps/web/dist/index.html']) evidence.sources[path] = createHash('sha256').update(await readFile(join(root, path))).digest('hex');
const owner = 'synthetic-performance-owner', otherOwner = 'synthetic-other-owner';
const never = async () => { throw new Error('Performance fixture must not dispatch a provider or download'); };
const runtimes = { status: async () => [], refreshModels: async () => [], login: never, openOfficialTool: never, logout: never, pullModel: never, pullModels: never, cancelDownload: never, downloads: () => [], permissions: () => [], decidePermission: never, start: never, poll: never, jobInfo: () => undefined, isJobActive: () => false, hasActiveWork: () => false, dispose: async () => {} };
let database, office, server, browser;
const check = (condition, description) => { assert.ok(condition, description); evidence.assertions.push(description); console.info(`PASS ${description}`); };
const percentile = (values, fraction) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.ceil(values.length * fraction) - 1)] ?? 0;
const summary = (values) => ({ samples: values.length, p50Ms: percentile(values, .5), p95Ms: percentile(values, .95), maxMs: Math.max(...values, 0) });
async function api(path, method = 'GET', body, expected = 200) {
  const started = performance.now();
  const response = await fetch(server.origin + path, { method, headers: { cookie: `${server.cookieName}=${server.sessionToken}`, ...(method === 'GET' ? {} : { origin: server.origin, 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const raw = await response.text();
  assert.equal(response.status, expected, `${method} ${path}: ${raw.slice(0, 500)}`);
  return { ms: performance.now() - started, bytes: Buffer.byteLength(raw), data: JSON.parse(raw) };
}
async function measure(label, action, samples = 15) {
  await action(); // warm query plans and connection
  const times = [], sizes = [];
  for (let i = 0; i < samples; i++) { const value = await action(); times.push(value.ms); sizes.push(value.bytes ?? 0); }
  const result = { label, ...summary(times), maxResponseBytes: Math.max(...sizes, 0) };
  console.info(JSON.stringify(result)); return result;
}
const projects = [], workersByProject = new Map();
const html = '<!doctype html><html lang="en"><title>Synthetic result</title><body><h1>Fixture counter</h1><button id="increment">Add</button><output id="count">0</output><script>document.querySelector("button").onclick=()=>document.querySelector("output").textContent=Number(document.querySelector("output").textContent)+1</script></body></html>';
function seedHistory(historyPerOffice, resultBytes = 1_024) {
  const sql = database.sqlite;
  const taskInsert = sql.prepare('INSERT INTO tasks(id,project_id,worker_id,title,description,status,requires_approval,created_at,updated_at) VALUES(?,?,?,?,?,?,0,?,?)');
  const runInsert = sql.prepare("INSERT INTO runs(id,project_id,worker_id,task_id,request_id,provider,runtime,model,status,output,created_at,finished_at) VALUES(?,?,?,?,?,'ollama','ollama','synthetic:fixture','completed',?,?,?)");
  const resultInsert = sql.prepare("INSERT INTO project_results(id,project_id,title,kind,status,summary,content,worker_id,task_id,run_id,created_at,updated_at) VALUES(?,?,?,'code','ready_for_review',?,?,?,?,?,?,?)");
  const messageInsert = sql.prepare("INSERT INTO messages(id,project_id,worker_id,role,content,run_id,created_at) VALUES(?,?,?,'assistant',?,?,?)");
  const activityInsert = sql.prepare("INSERT INTO activity(id,project_id,worker_id,kind,title,detail,created_at) VALUES(?,?,?,'task','Synthetic completed task','No model inference',?)");
  const current = Number(sql.prepare('SELECT count(*) AS count FROM runs WHERE project_id=?').get(projects[0]).count);
  sql.exec('BEGIN IMMEDIATE');
  try {
    for (const project of projects) {
      const workers = workersByProject.get(project);
      for (let i = current; i < historyPerOffice; i++) {
        const worker = workers[1 + (i % (workers.length - 1))], task = randomUUID(), run = randomUUID();
        const timestamp = new Date(Date.UTC(2026, 0, 1) + i * 1_000).toISOString();
        taskInsert.run(task, project, worker, `Synthetic history ${i}`, 'Fixture-only completed work', 'done', timestamp, timestamp);
        runInsert.run(run, project, worker, task, randomUUID(), 'Synthetic model fixture output '.repeat(30), timestamp, timestamp);
        messageInsert.run(randomUUID(), project, worker, 'Synthetic completed answer '.repeat(30), run, timestamp);
        activityInsert.run(randomUUID(), project, worker, timestamp);
        if (i % 5 === 0) resultInsert.run(randomUUID(), project, `Synthetic result ${i}`, 'Authored performance fixture; no inference', html.padEnd(resultBytes, ' '), worker, task, run, timestamp, timestamp);
      }
    }
    sql.exec('COMMIT');
  } catch (error) { sql.exec('ROLLBACK'); throw error; }
}
async function resourceSnapshot() { return { memory: process.memoryUsage(), loadAverage: loadavg(), freeMemoryBytes: freemem(), databasePageBytes: Number(database.sqlite.prepare('PRAGMA page_count').get().page_count) * Number(database.sqlite.prepare('PRAGMA page_size').get().page_size) }; }
try {
  let mark = performance.now(); database = openDesktopDatabase(join(profile, 'performance.sqlite'), join(root, 'apps/office-api/drizzle')); evidence.startup.freshDatabaseMs = performance.now() - mark;
  mark = performance.now(); office = createDesktopOffice({ database, encryptionKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', userId: owner, userName: 'Synthetic performance owner', dataDirectory: profile, version: '0.8.0-performance-fixture', platform: process.platform, runtimes }); evidence.startup.officeMs = performance.now() - mark;
  mark = performance.now(); server = await createDesktopHttpServer({ office, webDirectory: join(root, 'apps/web/dist'), identity: { id: owner, name: 'Synthetic performance owner' } }); evidence.startup.serverMs = performance.now() - mark;
  const firstProtectedRequest = await api('/api/session'); evidence.startup.firstProtectedRequest = { ms: firstProtectedRequest.ms, responseBytes: firstProtectedRequest.bytes };
  for (let i = 0; i < 8; i++) {
    const response = await api('/api/projects', 'POST', { name: `Synthetic performance office ${i}`, template: 'blank' }, 201);
    const project = response.data.project?.id ?? response.data.id; assert.ok(project); projects.push(project);
    const detail = (await api(`/api/projects/${project}`)).data;
    const workers = [detail.workers[0].id];
    database.sqlite.exec('BEGIN IMMEDIATE');
    for (let w = 1; w < 30; w++) {
      const id = randomUUID(); workers.push(id);
      database.sqlite.prepare("INSERT INTO workers(id,project_id,name,role,runtime,model) VALUES(?,?,?,'Synthetic developer','ollama','synthetic:fixture')").run(id, project, `Synthetic worker ${w}`);
    }
    for (let t = 0; t < 80; t++) {
      const id = randomUUID(), worker = workers[1 + (t % 29)];
      database.sqlite.prepare("INSERT INTO tasks(id,project_id,worker_id,title,description,status) VALUES(?,?,?,?,'Synthetic unresolved work',?)").run(id, project, worker, `Unresolved synthetic task ${t}`, t < 20 ? 'needs_approval' : 'queued');
      if (t < 20) database.sqlite.prepare('INSERT INTO approvals(id,project_id,task_id,worker_id,title,description,proposal_hash) VALUES(?,?,?,?,?,?,?)').run(randomUUID(), project, id, worker, `Synthetic approval ${t}`, 'Synthetic fixture only; no provider action', 'a'.repeat(64));
    }
    database.sqlite.exec('COMMIT'); workersByProject.set(project, workers);
  }
  const otherProject = randomUUID(); database.sqlite.prepare('INSERT INTO projects(id,owner_id,name) VALUES(?,?,?)').run(otherProject, otherOwner, 'PRIVATE OTHER OWNER SENTINEL');
  const store = new OfficeStore(database.db, owner);
  for (const historyPerOffice of [100, 1_000, 3_000]) {
    const seedStart = performance.now(); seedHistory(historyPerOffice);
    const dataset = { historyPerOffice, offices: projects.length, workersPerOffice: 30, pendingTasksPerOffice: 80, pendingApprovalsPerOffice: 20, seedMs: performance.now() - seedStart, before: await resourceSnapshot(), metrics: [] };
    dataset.metrics.push(await measure('organizations', () => api('/api/projects')));
    dataset.metrics.push(await measure('office detail and actionable history', () => api(`/api/projects/${projects[0]}`)));
    dataset.metrics.push(await measure('results', () => api(`/api/projects/${projects[0]}/results`)));
    dataset.metrics.push(await measure('worker messages', () => api(`/api/projects/${projects[0]}/workers/${workersByProject.get(projects[0])[1]}/messages`)));
    dataset.metrics.push(await measure('manager snapshot (no inference)', async () => { const start = performance.now(); const project = await store.project(projects[0]), workers = await store.workers(projects[0]); const serialized = await managerSnapshot(store, projects[0], project, workers); assert.ok(fitManagerSnapshot(serialized, 16_000).length <= 16_000); return { ms: performance.now() - start, bytes: Buffer.byteLength(serialized) }; }, 5));
    check(true, `${historyPerOffice}: Manager snapshot respects 16,000-character context budget`);
    const detail = (await api(`/api/projects/${projects[0]}`)).data;
    check(detail.tasks.filter(task => ['queued', 'needs_approval'].includes(task.status)).length === 80, `${historyPerOffice}: every unresolved task survives bounded completed history`);
    check(detail.tasks.length === Math.min(historyPerOffice, 200) + 80 && detail.runs.length === Math.min(historyPerOffice, 80), `${historyPerOffice}: completed task/run histories stay capped`);
    check(detail.approvals.filter(approval => approval.status === 'pending').length === 20, `${historyPerOffice}: all pending approvals retained`);
    const list = await api('/api/projects'); check(list.data.projects.length === 8 && !JSON.stringify(list.data).includes('PRIVATE OTHER OWNER SENTINEL'), `${historyPerOffice}: organization list excludes other owner`);
    await api(`/api/projects/${otherProject}`, 'GET', undefined, 404);
    const delay = monitorEventLoopDelay({ resolution: 10 }); delay.enable();
    await new Promise(resolve => setTimeout(resolve, 20));
    const starts = performance.now(); const concurrent = await Promise.all(Array.from({ length: 24 }, (_, i) => api(i % 3 === 0 ? '/api/projects' : i % 3 === 1 ? `/api/projects/${projects[i % projects.length]}` : `/api/projects/${projects[i % projects.length]}/results`)));
    await new Promise(resolve => setTimeout(resolve, 10));
    delay.disable(); dataset.concurrent24 = { ...summary(concurrent.map(row => row.ms)), elapsedMs: performance.now() - starts, eventLoopDelaySamples: Number(delay.count), eventLoopDelayP95Ms: delay.count ? delay.percentile(95) / 1e6 : null, eventLoopDelayMaxMs: delay.max / 1e6 };
    dataset.after = await resourceSnapshot(); evidence.datasets.push(dataset);
    await writeFile(join(output, 'performance-evidence.json'), JSON.stringify(evidence, null, 2));
  }
  console.info('INITIAL_API_BASELINE_COMPLETE');
  // Exercise the legal worst case for the Results collection separately from
  // normal 1 KiB artifacts: 200 saved standalone pages near their per-item cap.
  database.sqlite.prepare('UPDATE project_results SET content=? WHERE id IN (SELECT id FROM project_results WHERE project_id=? ORDER BY updated_at DESC,id DESC LIMIT 200)').run(html.padEnd(79_900, ' '), projects[0]);
  evidence.largeResults = { artifactContentBytes: 79_900, itemCount: 200, metric: await measure('200 near-limit Results pages', () => api(`/api/projects/${projects[0]}/results`), 5), resources: await resourceSnapshot() };
  check((await api(`/api/projects/${projects[0]}/results`)).data.results.length === 200, 'Results legal maximum payload retains its 200-item cap');
  if (process.env.AMP_PERFORMANCE_SKIP_UI !== '1') {
    browser = await chromium.launch({ executablePath: process.env.AMP_CHROMIUM_EXECUTABLE ?? '/usr/bin/chromium', headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    await context.addCookies([{ name: server.cookieName, value: server.sessionToken, url: server.origin, httpOnly: true, sameSite: 'Strict' }]);
    const page = await context.newPage(); page.on('pageerror', error => evidence.errors.push(error.message));
    await page.addInitScript(() => { window.__performanceLongTasks = []; if (PerformanceObserver.supportedEntryTypes.includes('longtask')) new PerformanceObserver(list => window.__performanceLongTasks.push(...list.getEntries().map(entry => ({ start: entry.startTime, duration: entry.duration })))).observe({ type: 'longtask', buffered: true }); });
    for (const tab of ['organizations', 'agents', 'tasks', 'results', 'reports']) {
      const route = tab === 'organizations' ? '/' : `/#/office/${projects[0]}/${tab}`;
      const longTaskStartIndex = tab === 'organizations' ? 0 : await page.evaluate(() => window.__performanceLongTasks.length);
      const title = tab[0].toUpperCase() + tab.slice(1); mark = performance.now();
      await page.goto(server.origin + route); await page.getByRole('heading', { name: title, exact: true }).first().waitFor();
      if (tab === 'results') await page.locator('.result-card').first().waitFor();
      if (tab === 'tasks') await page.getByText('Unresolved synthetic task 0', { exact: true }).first().waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      evidence.ui.push({ tab, readyMs: performance.now() - mark, domNodes: await page.locator('*').count(), resultCards: await page.locator('.result-card').count(), ...(await page.evaluate(index => ({ longTasks: window.__performanceLongTasks.slice(index), heap: performance.memory ? { usedJsHeapSize: performance.memory.usedJSHeapSize, totalJSHeapSize: performance.memory.totalJSHeapSize } : null }), longTaskStartIndex)) });
      await page.screenshot({ path: join(output, `${tab}.png`) });
    }
    check(evidence.errors.length === 0, 'Headless rendered dashboard, agents, tasks, Results and reports have no page errors');
    await browser.close(); browser = undefined;
  }
  // Bounded repeated polling catches retention/regression without an hours-long
  // universal reliability claim. Collect before/after GC when run with --expose-gc.
  if (global.gc) global.gc(); const beforeSoak = await resourceSnapshot();
  const soakStart = performance.now(), soakTimes = [];
  const soakRequests = Number(process.env.AMP_PERFORMANCE_SOAK_REQUESTS ?? 200);
  for (let i = 0; i < soakRequests; i++) { const value = await api(`/api/projects/${projects[i % projects.length]}`); soakTimes.push(value.ms); }
  if (global.gc) global.gc(); evidence.soak = { requests: soakRequests, elapsedMs: performance.now() - soakStart, ...summary(soakTimes), before: beforeSoak, after: await resourceSnapshot(), fullGcAvailable: !!global.gc };
  check(database.sqlite.prepare('PRAGMA foreign_key_check').all().length === 0, 'Synthetic scale fixture preserves all relational scopes');
  await server.close(); server = undefined; await office.dispose(); office = undefined; database.close(); database = undefined;
  mark = performance.now(); database = openDesktopDatabase(join(profile, 'performance.sqlite'), join(root, 'apps/office-api/drizzle'));
  evidence.reopen = { existingScaledDatabaseMs: performance.now() - mark };
  mark = performance.now(); office = createDesktopOffice({ database, encryptionKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', userId: owner, userName: 'Synthetic performance owner', dataDirectory: profile, version: '0.8.0-performance-fixture', platform: process.platform, runtimes });
  server = await createDesktopHttpServer({ office, webDirectory: join(root, 'apps/web/dist'), identity: { id: owner, name: 'Synthetic performance owner' } });
  evidence.reopen.officeAndServerMs = performance.now() - mark;
  const reopened = await api(`/api/projects/${projects[0]}`); evidence.reopen.firstDetailMs = reopened.ms;
  check(reopened.data.tasks.length === 280 && reopened.data.approvals.filter(approval => approval.status === 'pending').length === 20, 'Scaled history and unresolved queues survive close/reopen unchanged');
} catch (error) { evidence.errors.push(error.stack ?? String(error)); throw error; }
finally {
  if (browser) await browser.close();
  if (server) await server.close();
  if (office) await office.dispose();
  if (database) database.close();
  evidence.finishedAt = new Date().toISOString();
  await writeFile(join(output, 'performance-evidence.json'), JSON.stringify(evidence, null, 2));
  await rm(profile, { recursive: true, force: true });
  console.info(`Performance evidence: ${join(output, 'performance-evidence.json')}`);
}
