import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

// Explicit QA-only previous-version profile. No configuration/auth files are read.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const profile = process.env.AMP_DESKTOP_TEST_UPGRADE_PROFILE ? resolve(process.env.AMP_DESKTOP_TEST_UPGRADE_PROFILE) : null;
const output = process.env.AMP_DESKTOP_TEST_OUTPUT ? resolve(process.env.AMP_DESKTOP_TEST_OUTPUT) : join(root, 'outputs', 'upgrade-qa');
await mkdir(output, { recursive: true });
const evidence = { mode: 'actual-previous-desktop-profile-upgrade', assertions: [], providerInferenceTested: false, errors: [] };
if (!profile) { evidence.skipped = true; evidence.skipReason = 'An explicit previous-version QA profile is required.'; await writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2)); console.info(`SKIP ${evidence.skipReason}`); process.exit(0); }
assert.ok(profile.includes(`${sep}desktop-e2e${sep}`) && /[\\/]profile-[A-Za-z0-9_-]+$/.test(profile), 'Use a dedicated desktop-e2e QA profile, never the normal user workspace.');
const check = (value, description) => { assert.ok(value, description); evidence.assertions.push(description); console.info(`PASS ${description}`); };
const tables = ['projects', 'workers', 'tasks', 'runs', 'messages', 'approvals', 'project_results', 'result_feedback', 'project_memory', 'files'];
let originalColumns;
function snapshot() {
  const db = new DatabaseSync(join(profile, 'office.sqlite'), { readOnly: true });
  try {
    const data = {};
    const columns = Object.fromEntries(tables.map(table => [table, db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name)]));
    originalColumns ??= columns;
    for (const table of tables) {
      // Compare every original field exactly; additive migration defaults are
      // checked separately rather than silently dropped from the before data.
      const selected = originalColumns[table].map(name => `"${name.replaceAll('"', '""')}"`).join(', ');
      const rows = db.prepare(`SELECT ${selected} FROM ${table}`).all().map(row => Object.fromEntries(Object.entries(row).sort(([a], [b]) => a.localeCompare(b))));
      rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
      data[table] = { count: rows.length, sha256: createHash('sha256').update(JSON.stringify(rows)).digest('hex') };
    }
    const hasReceipts = !!db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='task_run_requests'").get();
    const foreignKeys = db.prepare('PRAGMA foreign_key_check').all();
    const hasWorkerRevision = columns.workers.includes('edit_revision');
    const nonzeroWorkerRevisions = hasWorkerRevision ? Number(db.prepare('SELECT count(*) AS count FROM workers WHERE edit_revision != 0 OR edit_revision IS NULL').get().count) : null;
    return { tables: data, columns, hasReceipts, hasWorkerRevision, nonzeroWorkerRevisions, foreignKeys };
  } finally { db.close(); }
}
let application, page;
try {
  evidence.before = snapshot();
  check(!evidence.before.hasWorkerRevision, 'The existing QA workspace predates the worker edit-revision migration');
  check(evidence.before.tables.projects.count > 0 && evidence.before.tables.project_results.count > 0, 'The old application profile contains real previously saved QA offices and deliverables');
  application = await _electron.launch({ executablePath: process.env.AMP_DESKTOP_TEST_EXECUTABLE ?? resolve(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron'), args: [...(process.env.AMP_DESKTOP_TEST_SOFTWARE_GL === '1' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []), ...(process.env.AMP_DESKTOP_TEST_EXECUTABLE ? [] : [resolve(root, 'apps/desktop')])], env: { ...process.env, AMP_DESKTOP_DATA_DIR: profile }, timeout: 30000 });
  page = await application.firstWindow({ timeout: 30000 });
  page.on('pageerror', error => evidence.errors.push(error.message));
  await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor({ timeout: 30000 });
  const desktop = await page.evaluate(async () => (await fetch('/api/desktop/status')).json());
  evidence.applicationVersion = desktop.version;
  check(desktop.version === JSON.parse(await readFile(join(root, 'apps/desktop/package.json'), 'utf8')).version, 'The actual new desktop application opens the previous-version workspace');
  const projects = await page.evaluate(async () => (await fetch('/api/projects')).json());
  check(projects.projects.length === evidence.before.tables.projects.count, 'All old offices remain visible through the upgraded app API');
  await application.close(); application = undefined;
  evidence.after = snapshot();
  check(evidence.after.hasReceipts && evidence.after.foreignKeys.length === 0, 'The new migration is applied with valid cross-table ownership references');
  check(evidence.after.hasWorkerRevision && evidence.after.nonzeroWorkerRevisions === 0, 'Every existing worker receives the initial edit revision without changing its definition');
  for (const table of tables) check(JSON.stringify(evidence.after.tables[table]) === JSON.stringify(evidence.before.tables[table]), `Upgrade preserves every existing ${table} record exactly`);
  check(evidence.errors.length === 0, 'The actual workspace upgrade produces no uncaught renderer exception');
  evidence.passed = true;
} catch (error) {
  evidence.passed = false; evidence.failure = error.stack;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await application?.close();
  await writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
  console.info(`Actual workspace upgrade evidence: ${join(output, 'evidence.json')}`);
}
