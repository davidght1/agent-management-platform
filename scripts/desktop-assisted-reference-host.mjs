import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { loadDesktopConfiguration } from '../apps/desktop/src/config.ts';
import { openDesktopDatabase } from '../apps/desktop/src/database.ts';
import { createDesktopOffice } from '../apps/desktop/src/office.ts';
import { createDesktopHttpServer } from '../apps/desktop/src/server.ts';
import { callExternalTestTool, externalTestSchemas } from '../apps/office-api/src/external-test.ts';
import { OfficeStore } from '../apps/office-api/src/store.ts';
import { ApiFault } from '../apps/office-api/src/types.ts';

// QA composition only. Production never imports this file. No model runtime is
// constructed, and no provider credentials, normal provider runs or native MCP
// connection are supplied. Replies must come from the active conversation after
// a real assisted-test claim; startup checks never submit a reply.
const MODE = 'controlled-foreground-reference';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Signal 0 also succeeds for unreaped Linux zombies. This exception is only for
// a matching, gracefully stopped QA session; every live/unknown state still
// blocks recovery. Injectable observations support a side-effect-free check.
async function checkPriorHostLiveness(evidence, session, profile, { platform = process.platform, probe = pid => process.kill(pid, 0), read = readFile } = {}) {
  const pid = evidence.pid;
  assert.ok(Number.isSafeInteger(pid) && pid > 0, 'The prior QA host PID is invalid.');
  assert.equal(session.mode, MODE); assert.equal(session.profile, profile);
  assert.equal(session.pid, pid); assert.equal(session.origin, evidence.origin);
  const origin = new URL(evidence.origin);
  assert.ok(origin.protocol === 'http:' && origin.hostname === '127.0.0.1' && origin.port && origin.pathname === '/' && !origin.username && !origin.password && !origin.search && !origin.hash, 'The prior host must have an exact loopback origin.');
  try { probe(pid); }
  catch (error) {
    if (error.code === 'ESRCH') return { kind: 'absent', pid, checkedAt: new Date().toISOString() };
    throw new Error('The prior QA host liveness could not be verified.');
  }
  assert.equal(platform, 'linux', 'An existing prior process blocks resume on this platform.');
  assert.ok(evidence.running === false && evidence.ready === false && session.running === false && Number.isFinite(Date.parse(session.stoppedAt)) && !Object.hasOwn(session, 'sessionToken'), 'An existing prior process requires matching stopped evidence and a gracefully closed session.');
  const parseStat = value => {
    const text = String(value), end = text.lastIndexOf(')');
    assert.ok(text.startsWith(`${pid} (`) && end > 0, 'The prior Linux process state is unknown.');
    const fields = text.slice(end + 1).trim().split(/\s+/);
    assert.ok(['Z', 'X'].includes(fields[0]) && /^\d+$/.test(fields[1] ?? '') && /^\d+$/.test(fields[19] ?? ''), 'The previous host process is live or its state is unknown.');
    return { state: fields[0], parentPid: Number(fields[1]), startTime: fields[19] };
  };
  const first = parseStat(await read(`/proc/${pid}/stat`, 'utf8'));
  for (const path of ['/proc/net/tcp', '/proc/net/tcp6']) {
    const lines = String(await read(path, 'utf8')).trim().split(/\r?\n/);
    assert.ok(lines[0]?.includes('local_address'), 'The old listener state could not be verified.');
    for (const line of lines.slice(1)) {
      const match = /^\s*\d+:\s+([\da-f]+):([\da-f]{4})\s+\S+\s+([\da-f]{2})\s/i.exec(line);
      assert.ok(match && [8, 32].includes(match[1].length), 'The old listener state could not be verified.');
      assert.ok(!(match[3].toUpperCase() === '0A' && Number.parseInt(match[2], 16) === Number(origin.port)), 'A listener still occupies the prior host port; resume is blocked.');
    }
  }
  const second = parseStat(await read(`/proc/${pid}/stat`, 'utf8'));
  assert.equal(second.startTime, first.startTime, 'The prior PID changed while checking recovery.');
  return { kind: 'linux-non-live-after-graceful-close', pid, ...second, priorOrigin: origin.origin, priorStoppedAt: session.stoppedAt, oldPortHasNoListener: true, checkedAt: new Date().toISOString() };
}
const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index], value = process.argv[index + 1];
  assert.ok(['--mode', '--profile', '--web', '--provenance', '--resume', '--check-resume'].includes(key) && value && !args.has(key), 'Use --mode controlled-foreground-reference with optional --profile, --web, --provenance, --resume yes and --check-resume yes.');
  args.set(key, value);
}
assert.equal(args.get('--mode'), MODE, 'Explicit controlled-reference mode is required.');
if (args.has('--check-resume')) assert.ok(args.get('--check-resume') === 'yes' && args.get('--resume') === 'yes' && args.has('--profile'), 'A read-only resume check requires --resume yes and an existing QA profile.');
process.umask(0o077);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const inside = (base, path) => { const part = relative(base, path); return part === '' || !isAbsolute(part) && part !== '..' && !part.startsWith('../'); };
const webDirectory = await realpath(args.get('--web') ?? join(root, 'apps/web/dist'));
const receiptPath = await realpath(args.get('--provenance') ?? '/workspace/scratch/desktop-e2e/f933-build-provenance.json');
const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
assert.equal(receipt.mode, 'production-build-source-and-assets');
assert.equal(receipt.sourceCommit, 'f9338ad7eda844159e41674c125f88f9d11e7eec');
assert.equal(receipt.webTreeSha256, '1f12e4faa4883ce76330c3101ec06e6bae5b8e010c8b505a1d14d13ea297cda5');
async function inventory(directory, prefix = '') {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    assert.ok(!entry.isSymbolicLink(), 'Compiled assets must not contain symlinks.');
    const path = prefix + entry.name;
    if (entry.isDirectory()) found.push(...await inventory(join(directory, entry.name), path + '/'));
    else { assert.ok(entry.isFile(), 'Compiled assets must be regular files.'); found.push(path); }
  }
  return found.sort();
}
assert.deepEqual(await inventory(webDirectory), receipt.webAssets.map(asset => asset.path).sort(), 'The compiled f933 asset filenames must match the coordinator receipt exactly.');
for (const asset of receipt.webAssets) {
  assert.ok(!isAbsolute(asset.path) && inside(webDirectory, resolve(webDirectory, asset.path)));
  const bytes = await readFile(join(webDirectory, asset.path));
  assert.equal(bytes.length, asset.bytes, 'Compiled asset length changed.');
  assert.equal(sha256(bytes), asset.sha256, 'Compiled asset hash changed.');
}
let profile;
let resumedEvidence;
let resumeLiveness;
if (args.has('--profile')) {
  const wanted = resolve(args.get('--profile'));
  const parent = await realpath(dirname(wanted));
  assert.ok(!inside(root, join(parent, wanted.slice(dirname(wanted).length + 1))), 'The QA profile must be outside the repository.');
  if (args.has('--resume')) {
    assert.equal(args.get('--resume'), 'yes');
    const state = await lstat(wanted);
    assert.ok(state.isDirectory() && !state.isSymbolicLink() && (state.mode & 0o777) === 0o700, 'Resume only a private owned QA profile.');
    profile = await realpath(wanted);
    resumedEvidence = JSON.parse(await readFile(join(profile, 'host-evidence.json'), 'utf8'));
    assert.equal(resumedEvidence.mode, MODE);
    assert.equal(resumedEvidence.profile, profile);
    assert.equal(resumedEvidence.uiSourceCommit, receipt.sourceCommit);
    assert.ok(resumedEvidence.checks.length >= 18 && resumedEvidence.checks.every(check => check.passed), 'Resume requires the prior completed boundary evidence.');
    const priorSession = JSON.parse(await readFile(join(profile, 'private/session.json'), 'utf8'));
    resumeLiveness = await checkPriorHostLiveness(resumedEvidence, priorSession, profile);
    if (args.has('--check-resume')) {
      console.info(JSON.stringify({ mode: MODE, checkOnly: true, resumeGuardPassed: true, profile, resumeLiveness, hostSourceSha256: sha256(await readFile(fileURLToPath(import.meta.url))) }));
      process.exit(0);
    }
  } else {
    await mkdir(wanted, { mode: 0o700 }); // Existing profiles require explicit QA recovery.
    profile = await realpath(wanted);
  }
} else profile = await mkdtemp(join(tmpdir(), 'agent-office-assisted-reference-'));
assert.ok(!inside(root, profile), 'The QA profile must be outside the repository.');
await chmod(profile, 0o700);
const privateDirectory = join(profile, 'private');
if (!resumedEvidence) await mkdir(privateDirectory, { mode: 0o700 });
async function privateJson(path, value) {
  assert.ok(inside(profile, path), 'Private QA files must remain in their owned profile.');
  const temporary = path + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  await rename(temporary, path);
}
const configuration = loadDesktopConfiguration(profile);
const database = openDesktopDatabase(join(profile, 'office.sqlite'), join(root, 'apps/office-api/drizzle'));
const store = new OfficeStore(database.db, configuration.userId);
const blocked = () => { throw new Error('Provider execution and native runtime operations are unavailable in this controlled reference host.'); };
// This intentionally unavailable facade never imports/starts Codex, Claude or
// Ollama. The existing desktop UI can truthfully display an empty runtime list.
const unavailableRuntimes = {
  status: async () => [], refreshModels: async () => [], downloads: () => [], permissions: () => [],
  jobInfo: () => undefined, hasActiveWork: () => false, dispose: async () => {},
  start: blocked, poll: blocked, login: blocked, logout: blocked, openOfficialTool: blocked,
  pullModel: blocked, pullModels: blocked, cancelDownload: blocked, decidePermission: blocked,
};
const office = createDesktopOffice({ database, encryptionKey: configuration.encryptionKey, userId: configuration.userId, userName: 'Controlled foreground reference', dataDirectory: profile, version: '0.7.0-reference-qa', platform: process.platform, runtimes: unavailableRuntimes });
const envelope = z.object({ mode: z.literal(MODE), tool: z.enum(Object.keys(externalTestSchemas)), arguments: z.unknown().default({}) }).strict();
const control = z.object({ mode: z.literal(MODE), action: z.literal('shutdown') }).strict();
const checks = resumedEvidence?.checks ?? [];
const startedAt = resumedEvidence?.startedAt ?? new Date().toISOString();
const resumedAt = resumedEvidence ? new Date().toISOString() : null;
let server, ready = false, stopping = false;
const evidencePath = join(profile, 'host-evidence.json');
const sessionPath = join(privateDirectory, 'session.json');
const ownSourceSha256 = sha256(await readFile(fileURLToPath(import.meta.url)));
function integrity() {
  const count = sql => Number(database.sqlite.prepare(sql).get().n);
  const result = {
    providerConnections: count('SELECT count(*) AS n FROM provider_connections'),
    normalProviderRuns: count('SELECT count(*) AS n FROM runs'),
    ordinaryOffices: count('SELECT count(*) AS n FROM projects p WHERE NOT EXISTS(SELECT 1 FROM external_test_offices e WHERE e.project_id=p.id AND e.owner_id=p.owner_id)'),
    invalidExternalSources: count("SELECT count(*) AS n FROM external_test_offices WHERE execution_source<>'chatgpt_assisted_test'"),
    identifiedExternalModels: count('SELECT count(*) AS n FROM external_test_runs WHERE exact_model_id IS NOT NULL'),
    boundTestWorkers: count('SELECT count(*) AS n FROM workers WHERE connection_id IS NOT NULL'),
    testOffices: count('SELECT count(*) AS n FROM external_test_offices'),
    externalRuns: count('SELECT count(*) AS n FROM external_test_runs'),
    activeClaims: count("SELECT count(*) AS n FROM external_test_runs WHERE status='working'"),
    completedExternalReplies: count("SELECT count(*) AS n FROM external_test_runs WHERE status='completed'"),
  };
  for (const key of ['providerConnections', 'normalProviderRuns', 'ordinaryOffices', 'invalidExternalSources', 'identifiedExternalModels', 'boundTestWorkers']) assert.equal(result[key], 0, 'Controlled reference data boundary was violated.');
  assert.equal(count(`SELECT count(*) AS n FROM projects WHERE owner_id<>${JSON.stringify(configuration.userId).replaceAll('"', "'")}`), 0, 'A foreign local owner was introduced.');
  return result;
}
function safeState() {
  return { mode: MODE, ready, running: !stopping, pid: process.pid, origin: server?.origin ?? null, profile, startedAt, resumedAt, priorHostSourceSha256: resumedEvidence?.hostSourceSha256 ?? null, resumeLiveness: resumeLiveness ?? null, scope: 'Controlled foreground assisted-service and unchanged compiled UI reference only; not production MCP, native subscription E2E, an autonomous executor or evidence about Ollama outputs.', executionSource: 'chatgpt_assisted_test', modelId: null, uiSourceCommit: receipt.sourceCommit, uiWebTreeSha256: receipt.webTreeSha256, uiAssets: receipt.webAssets, hostSourceSha256: ownSourceSha256, checks, integrity: integrity() };
}
async function persistEvidence() { await privateJson(evidencePath, safeState()); }
function json(value, status = 200) { return Response.json(value, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } }); }
async function parse(request, schema) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new ApiFault(400, 'qa_invalid_request', 'Send a strict JSON controlled-reference request.');
  const raw = await request.text();
  if (Buffer.byteLength(raw) > 100_000) throw new ApiFault(413, 'qa_request_too_large', 'The reference request is too large.');
  let value;
  try { value = JSON.parse(raw); } catch { throw new ApiFault(400, 'qa_invalid_request', 'Send valid JSON.'); }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ApiFault(400, 'qa_invalid_request', 'The reference mode, tool or strict request fields are invalid.');
  return parsed.data;
}
async function shutdown() {
  if (stopping) return;
  stopping = true; ready = false;
  await persistEvidence();
  await privateJson(sessionPath, { mode: MODE, running: false, pid: process.pid, origin: server.origin, profile, stoppedAt: new Date().toISOString() });
  await server.close();
  await office.dispose();
  database.close();
}
server = await createDesktopHttpServer({ webDirectory, identity: { id: configuration.userId, name: 'Controlled foreground reference' }, office: {
  async fetch(request) {
    // Only the unchanged host calls this closure, after authenticating the real
    // process capability and replacing client-supplied identity headers.
    try {
      assert.equal(request.headers.get('oai-authenticated-user-id'), configuration.userId, 'Trusted desktop identity is required.');
      const path = new URL(request.url).pathname;
      if (path === '/api/qa-assisted') {
        if (request.method === 'GET') return json(safeState());
        if (request.method !== 'POST') return json({ error: { code: 'method_not_allowed', message: 'Use GET or POST.' } }, 405);
        const input = await parse(request, envelope);
        const result = await callExternalTestTool(store, input.tool, input.arguments);
        integrity(); await persistEvidence();
        return json({ mode: MODE, result });
      }
      if (path === '/api/qa-assisted/control' && request.method === 'POST') {
        await parse(request, control);
        setTimeout(() => { void shutdown().catch(() => { process.exitCode = 1; }); }, 100);
        return json({ mode: MODE, shutdownRequested: true });
      }
      if (path.startsWith('/api/qa-assisted')) throw new ApiFault(404, 'qa_not_found', 'Unknown controlled-reference operation.');
      if (path === '/api/projects' && request.method === 'POST' || path === '/api/connections' && request.method !== 'GET' || path.startsWith('/api/desktop/') && !(request.method === 'GET' && ['/api/desktop/status', '/api/desktop/models/catalog'].includes(path))) throw new ApiFault(403, 'qa_provider_disabled', 'This reference host permits only immutable assisted-test offices and no provider or runtime setup.');
      const response = await office.fetch(request);
      integrity();
      return response;
    } catch (error) {
      if (error instanceof ApiFault) return json({ error: { code: error.code, message: error.message } }, error.status);
      return json({ error: { code: 'qa_operation_failed', message: 'The controlled reference operation failed; no successful work is claimed.' } }, 500);
    }
  },
} });
assert.equal(new URL(server.origin).hostname, '127.0.0.1');
await privateJson(sessionPath, { mode: MODE, running: true, pid: process.pid, origin: server.origin, profile, cookieName: server.cookieName, sessionToken: server.sessionToken });
async function boundaryChecks() {
  const headers = { cookie: `${server.cookieName}=${server.sessionToken}`, origin: server.origin, 'content-type': 'application/json' };
  const request = (path, options = {}) => fetch(server.origin + path, { redirect: 'error', ...options });
  const post = (body, extra = {}) => request('/api/qa-assisted', { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) });
  const payload = (tool, arguments_ = {}) => ({ mode: MODE, tool, arguments: arguments_ });
  const expect = (condition, label) => { assert.ok(condition, label); checks.push({ label, passed: true }); };
  expect((await request('/api/session')).status === 401, 'Missing capability is rejected');
  expect((await request('/api/session', { headers: { 'oai-authenticated-user-id': configuration.userId } })).status === 401, 'An identity header cannot replace the capability');
  expect((await post(payload('office_test_list'), { origin: 'https://foreign.invalid' })).status === 403, 'Foreign Origin is rejected');
  expect((await post(payload('office_test_list'), { origin: 'null' })).status === 403, 'Opaque Origin is rejected');
  const { origin: unusedOrigin, ...withoutOrigin } = headers;
  void unusedOrigin;
  expect((await request('/api/qa-assisted', { method: 'POST', headers: withoutOrigin, body: JSON.stringify(payload('office_test_list')) })).status === 403, 'Mutation without Origin is rejected');
  const spoofed = await request('/api/session', { headers: { ...headers, 'oai-authenticated-user-id': 'client-spoof-must-never-become-owner' } });
  expect((await spoofed.json()).user.id === configuration.userId, 'Authenticated client identity spoof is stripped by the unchanged host');
  expect((await request('/mcp', { method: 'POST', headers, body: '{}' })).status === 404, 'Public desktop MCP remains unavailable');
  expect((await post({ ...payload('office_test_list'), mode: 'production-native-e2e' })).status === 400, 'Incorrect reference mode is rejected');
  expect((await post({ ...payload('office_test_list'), ownerId: configuration.userId })).status === 400, 'Client owner fields are rejected');
  expect((await post(payload('office_test_approve'))).status === 400, 'Unknown tools and model-created approval decisions are rejected');
  const action = async (tool, input) => { const response = await post(payload(tool, input)); assert.equal(response.status, 200, 'Boundary setup must use the protected service.'); return (await response.json()).result; };
  const first = await action('office_test_create', { name: '[Boundary check] Scope A', requestId: randomUUID() });
  const second = await action('office_test_create', { name: '[Boundary check] Scope B', requestId: randomUUID() });
  const worker = first.workers.find(value => !value.isManager);
  const task = await action('office_test_create_task', { projectId: first.project.id, workerId: worker.id, title: '[Boundary check] No reply or inference is performed', requiresApproval: false });
  expect((await post(payload('office_test_read_worker_context', { projectId: second.project.id, workerId: worker.id }))).status === 404, 'Cross-office worker context is rejected');
  expect((await post(payload('office_test_claim_task', { projectId: second.project.id, taskId: task.task.id, requestId: randomUUID() }))).status === 404, 'Cross-office task claim is rejected');
  expect((await post(payload('office_test_get_status', { projectId: randomUUID() }))).status === 404, 'Unknown office scope is rejected');
  expect((await post(payload('office_test_submit_reply', { projectId: first.project.id, runId: randomUUID(), leaseToken: randomUUID(), status: 'completed', content: 'REJECTED SCHEMA INPUT; never saved as a reply.', exactModelId: 'forbidden-fabricated-model' }))).status === 400, 'Fabricated exact-model identity fields are rejected before submission');
  expect((await request('/api/projects', { method: 'POST', headers, body: JSON.stringify({ name: 'Forbidden normal office' }) })).status === 403, 'Normal-office creation is unavailable in this host');
  expect((await request('/api/desktop/login', { method: 'POST', headers, body: JSON.stringify({ provider: 'codex' }) })).status === 403, 'Native provider setup is unavailable in this host');
  for (const created of [first, second]) await action('office_test_finish', { projectId: created.project.id });
  const state = integrity();
  expect(state.providerConnections === 0 && state.normalProviderRuns === 0 && state.externalRuns === 0 && state.completedExternalReplies === 0, 'Boundary validation created no provider records, claims or completed fixture replies');
  expect((await lstat(sessionPath)).mode % 0o1000 === 0o600 && (await lstat(profile)).mode % 0o1000 === 0o700, 'Capability file and owned profile have private permissions');
}
try {
  if (!resumedEvidence) await boundaryChecks();
  integrity(); ready = true; await persistEvidence();
  console.info(JSON.stringify({ mode: MODE, ready, pid: process.pid, origin: server.origin, profile, sessionFile: sessionPath, evidenceFile: evidencePath, boundaryChecks: checks.length, uiSourceCommit: receipt.sourceCommit, hostSourceSha256: ownSourceSha256 }));
} catch (error) {
  await shutdown();
  throw error;
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => { void shutdown().catch(() => { process.exitCode = 1; }); });
