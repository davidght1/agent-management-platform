import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createOfflineGate, waitForOfflinePhase, writeOfflinePhase } from './desktop-qa-offline-gate.mjs';

// Windows-only, opt-in acceptance against a new RUNNER_TEMP model store. The
// previous managed-runtime test already performs production Authenticode checks.
// This helper reuses that actual receipt and hashes the executable again; it
// never performs another certificate query or adopts an existing Ollama service.
if (process.platform !== 'win32') throw new Error('This acceptance helper requires a native Windows runner.');
if (process.env.AMP_DESKTOP_TEST_WINDOWS_LOCAL !== '1') throw new Error('Set AMP_DESKTOP_TEST_WINDOWS_LOCAL=1 to authorize this real Windows QA model download and inference.');
if (!process.env.RUNNER_TEMP) throw new Error('RUNNER_TEMP is required for isolated Windows local acceptance.');
const { windowsPowerShellEnvironment } = await import('../apps/desktop/src/managed-ollama.ts');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temporary = await realpath(process.env.RUNNER_TEMP);
const managedOutput = await realpath(process.env.AMP_DESKTOP_TEST_MANAGED_OUTPUT ?? join(temporary, 'agent-office-managed-ollama'));
const output = process.env.AMP_DESKTOP_TEST_WINDOWS_LOCAL_OUTPUT ? resolve(process.env.AMP_DESKTOP_TEST_WINDOWS_LOCAL_OUTPUT) : join(temporary, 'agent-office-windows-local');
const model = 'qwen3:0.6b';
const endpoint = 'http://127.0.0.1:11434';
const execFileAsync = promisify(execFile);
const pause = milliseconds => new Promise(done => setTimeout(done, milliseconds));
const evidence = {
  mode: 'actual-windows-private-local-model-acceptance', sourceCommit: process.env.AMP_DESKTOP_INSTALLER_SOURCE_COMMIT ?? process.env.GITHUB_SHA ?? null,
  validationCommit: process.env.GITHUB_SHA ?? null,
  platform: process.platform, arch: process.arch, model, assertions: [], suites: [],
  nativeProviderLoginTested: false, paidProviderInferenceTested: false,
  repeatedAuthenticodeQuery: false, adoptedExistingService: false,
  runtime: null, ownServiceStopped: false,
};
const check = (condition, message) => { assert.ok(condition, message); evidence.assertions.push(message); console.info(`PASS ${message}`); };
const within = (parent, child) => { const path = relative(parent, child); return !!path && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path); };
function requireWithin(parent, child, message) { assert.ok(within(parent, child), message); }
function samePath(first, second) { return resolve(first).toLowerCase() === resolve(second).toLowerCase(); }
function safeFailure(error) { return String(error instanceof Error ? error.message : error).split(temporary).join('%RUNNER_TEMP%').split(root).join('%REPOSITORY%').slice(0, 4000); }
let serverRecord, activeSuite, ownedModels, installedExecutable, serviceLaunch;

requireWithin(temporary, managedOutput, 'The reusable managed runtime must belong to RUNNER_TEMP.');
requireWithin(temporary, output, 'Windows local QA output must belong to RUNNER_TEMP.');
await mkdir(output, { recursive: true });
const canonicalOutput = await realpath(output);
requireWithin(temporary, canonicalOutput, 'QA output must not resolve outside RUNNER_TEMP.');

async function qaJson(file) {
  const info = await lstat(file);
  assert.ok(info.isFile() && !info.isSymbolicLink() && info.size <= 1024 * 1024, 'QA metadata must be a bounded, ordinary local file.');
  requireWithin(temporary, await realpath(file), 'QA metadata must remain under RUNNER_TEMP.');
  return JSON.parse(await readFile(file, 'utf8'));
}

async function executableHash(file) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}

function nativeEnvironment(extra = {}) {
  const allowed = ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'COMSPEC', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'HOMEDRIVE', 'HOMEPATH', 'TEMP', 'TMP', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS'];
  const environment = {};
  for (const key of allowed) if (process.env[key] !== undefined) environment[key] = process.env[key];
  return { ...environment, ...extra };
}

async function powershell(script, extra = {}) {
  const environment = windowsPowerShellEnvironment(process.env, extra);
  const systemRootKey = Object.keys(environment).find(key => key.toLowerCase() === 'systemroot');
  const executable = join(environment[systemRootKey] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = await execFileAsync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, shell: false, env: environment, timeout: 20000, maxBuffer: 65536 });
  return result.stdout.trim().replace(/^\uFEFF/, '');
}

async function inspectOwned(record, requireListener = false) {
  const script = `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; $owned=Get-Process -Id ([int]$env:AMP_QA_PID) -ErrorAction Stop; if(![StringComparer]::OrdinalIgnoreCase.Equals($owned.Path,$env:AMP_QA_EXE)) { throw 'The QA process executable does not match its owned launch.' }; if($env:AMP_QA_REQUIRE_LISTENER -eq '1') { $listeners=@(Get-NetTCPConnection -State Listen -LocalPort 11434 -ErrorAction SilentlyContinue); if(!$listeners -or @($listeners | Where-Object { $_.LocalAddress -ne '127.0.0.1' -or $_.OwningProcess -ne [int]$env:AMP_QA_PID }).Count) { throw 'Port 11434 does not belong only to the QA loopback process.' } }; @{pid=$owned.Id;startedFileTime=$owned.StartTime.ToUniversalTime().ToFileTimeUtc().ToString()} | ConvertTo-Json -Compress`;
  const observed = JSON.parse(await powershell(script, { AMP_QA_PID: String(record.child.pid), AMP_QA_EXE: record.executable, AMP_QA_REQUIRE_LISTENER: requireListener ? '1' : '0' }));
  assert.equal(observed.pid, record.child.pid, 'The observed native process must be the child this helper launched.');
  if (record.startedFileTime) assert.equal(observed.startedFileTime, record.startedFileTime, 'The native PID must not have been reused.');
  record.startedFileTime = observed.startedFileTime;
}

async function stopOwned(record) {
  if (!record || record.child.exitCode !== null || record.child.signalCode !== null) return;
  if (record.executableSha256) assert.equal(await executableHash(record.executable), record.executableSha256, 'The exact owned QA engine executable hash must still match before stopping it.');
  // Only the previously launched PID tree is eligible. Validate its executable
  // and original start identity immediately before invoking PID-based taskkill.
  const script = `$ErrorActionPreference='Stop'; $owned=Get-Process -Id ([int]$env:AMP_QA_PID) -ErrorAction SilentlyContinue; if(!$owned) { exit 0 }; if(![StringComparer]::OrdinalIgnoreCase.Equals($owned.Path,$env:AMP_QA_EXE)) { throw 'Refusing to stop a process with a different executable.' }; if($env:AMP_QA_STARTED_FILETIME) { if($owned.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -ne $env:AMP_QA_STARTED_FILETIME) { throw 'Refusing to stop a reused PID.' } } elseif([Math]::Abs(($owned.StartTime.ToUniversalTime()-[DateTime]::Parse($env:AMP_QA_STARTED_AT).ToUniversalTime()).TotalSeconds) -gt 10) { throw 'The QA process start identity could not be verified.' }; & ([IO.Path]::Combine($env:SystemRoot,'System32','taskkill.exe')) /PID $env:AMP_QA_PID /T /F | Out-Null; if($LASTEXITCODE -ne 0 -and (Get-Process -Id ([int]$env:AMP_QA_PID) -ErrorAction SilentlyContinue)) { throw 'The owned QA process tree did not stop.' }`;
  await powershell(script, { AMP_QA_PID: String(record.child.pid), AMP_QA_EXE: record.executable, AMP_QA_STARTED_FILETIME: record.startedFileTime ?? '', AMP_QA_STARTED_AT: record.startedAt });
  const deadline = Date.now() + 10000;
  while (record.child.exitCode === null && record.child.signalCode === null && Date.now() < deadline) await pause(100);
  assert.ok(record.child.exitCode !== null || record.child.signalCode !== null, 'The owned QA child must stop before acceptance ends.');
}

async function requireVacantPort() {
  const listener = createServer();
  try { await new Promise((ready, reject) => { listener.once('error', reject); listener.listen(11434, '127.0.0.1', ready); }); }
  catch { throw new Error('An existing listener owns 127.0.0.1:11434. This QA helper will not adopt or stop it.'); }
  finally { if (listener.listening) await new Promise((done, reject) => listener.close(error => error ? reject(error) : done())); }
}

async function localJson(path) {
  const result = await fetch(`${endpoint}${path}`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  assert.equal(result.status, 200, `The actual QA model service must answer ${path}.`);
  return result.json();
}

async function startOwnedService(signal) {
  assert.ok(serviceLaunch && !signal?.aborted, 'Only a live QA coordinator may launch its exact verified engine.');
  assert.equal(await realpath(ownedModels), serviceLaunch.models, 'The fresh QA model directory must not change across restarts.');
  assert.ok((await lstat(ownedModels)).isDirectory() && !(await lstat(ownedModels)).isSymbolicLink(), 'The QA model store must remain an ordinary owned directory.');
  assert.equal(await realpath(serviceLaunch.executable), serviceLaunch.executable, 'The engine launch path must remain its exact verified canonical executable.');
  assert.equal(await executableHash(serviceLaunch.executable), serviceLaunch.executableSha256, 'The exact verified engine hash must match before each owned launch.');
  await requireVacantPort();
  assert.ok(!signal?.aborted, 'The owning QA suite must remain active before engine launch.');
  const controlled = { OLLAMA_HOST: '127.0.0.1:11434', OLLAMA_MODELS: ownedModels, OLLAMA_NO_CLOUD: '1', OLLAMA_CONTEXT_LENGTH: '8192', OLLAMA_MAX_LOADED_MODELS: '1', OLLAMA_NUM_PARALLEL: '1' };
  const child = spawn(serviceLaunch.executable, ['serve'], { cwd: dirname(serviceLaunch.executable), windowsHide: true, shell: false, stdio: 'ignore', env: nativeEnvironment(controlled) });
  // Register the new owned child before any awaited readiness/identity query.
  serverRecord = { child, executable: serviceLaunch.executable, executableSha256: serviceLaunch.executableSha256, startedAt: new Date().toISOString() };
  let startupError; child.once('error', error => { startupError = error; });
  const readyBy = Date.now() + 45000; let version;
  while (Date.now() < readyBy) {
    assert.ok(!signal?.aborted, 'The owning QA suite stopped during engine startup.');
    if (startupError) throw startupError;
    assert.ok(child.exitCode === null && child.signalCode === null, 'The owned QA Ollama process must remain alive during startup.');
    try { version = await localJson('/api/version'); break; } catch { await pause(250); }
  }
  assert.equal(version?.version, serviceLaunch.version, 'The owned QA engine must answer with its exact verified version.');
  await inspectOwned(serverRecord, true);
  assert.ok(!signal?.aborted, 'The owning QA suite must remain active after engine identity verification.');
  return serverRecord;
}

async function coordinateOffline(gate, suite, signal, timeout) {
  const active = () => suite.child.exitCode === null && suite.child.signalCode === null;
  const live = () => assert.ok(!signal.aborted && active(), 'The workflows child must remain active throughout owned-service coordination.');
  const ready = await waitForOfflinePhase(gate, 'ready', { timeoutMs: timeout, signal, active });
  assert.equal(ready.activeRuns, 0, 'The workflows child must attest zero active QA runs before a controlled outage.');
  live(); const original = serverRecord;
  assert.ok(original && original.child.exitCode === null && original.child.signalCode === null, 'A real outage requires the exact currently running owned QA engine.');
  assert.equal(original.executable, serviceLaunch.executable, 'The outage target must be the already verified QA executable.');
  assert.equal(await executableHash(original.executable), serviceLaunch.executableSha256, 'The owned outage target hash must remain unchanged.');
  await inspectOwned(original, true); live(); await stopOwned(original); await requireVacantPort(); live();
  await writeOfflinePhase(gate, 'stopped', { verifiedOwnedService: true });
  const observed = await waitForOfflinePhase(gate, 'observed', { timeoutMs: 120_000, signal, active });
  assert.equal(observed.noHiddenRuns, true, 'The child must observe the offline guard without hidden/fallback inference.');
  live(); await startOwnedService(signal); live();
  const tags = (await localJson('/api/tags')).models.map(item => item.name ?? item.model);
  assert.ok(tags.length === 1 && tags[0] === model, 'The restarted exact QA engine must preserve its one explicitly downloaded model.');
  await inspectOwned(serverRecord, true); live();
  await writeOfflinePhase(gate, 'restored', { verifiedOwnedService: true, sameModelStore: true });
  evidence.serviceOutage = { tested: true, coordinationNonce: gate.nonce, originalPid: original.child.pid, originalStartedFileTime: original.startedFileTime, restartedPid: serverRecord.child.pid, restartedStartedFileTime: serverRecord.startedFileTime, executableSha256: serviceLaunch.executableSha256, sameModelStore: true, adoptedExistingService: false };
}

async function runSuite(name, script, evidenceFile = 'evidence.json', extra = {}, timeout = 12 * 60_000) {
  const suiteOutput = join(output, name);
  await mkdir(suiteOutput, { recursive: true });
  const gate = name === 'workflows' ? await createOfflineGate(suiteOutput) : undefined;
  const environment = {
    ...process.env, AMP_DESKTOP_TEST_OUTPUT: suiteOutput, AMP_DESKTOP_CHAT_OUTPUT: suiteOutput,
    AMP_DESKTOP_TEST_EXECUTABLE: installedExecutable,
    AMP_DESKTOP_TEST_MODEL: model, AMP_DESKTOP_TEST_DOWNLOAD_MODEL: '',
    AMP_DESKTOP_TEST_SOFTWARE_GL: '1', ...extra,
    AMP_DESKTOP_WORKFLOW_OFFLINE_GATE: gate ? '1' : '0', AMP_DESKTOP_WORKFLOW_CONTROL_DIR: gate?.directory ?? '', AMP_DESKTOP_WORKFLOW_CONTROL_NONCE: gate?.nonce ?? '',
  };
  const executable = await realpath(process.execPath), startedAt = new Date().toISOString();
  const child = spawn(process.execPath, [join(root, script)], { cwd: root, shell: false, windowsHide: true, env: environment, stdio: 'inherit' });
  const exited = new Promise((done, reject) => { child.once('error', reject); child.once('exit', (code, signal) => done({ code, signal })); });
  // Capture early launch errors while the native ownership query is in flight.
  void exited.catch(() => {});
  const record = { child, executable, startedAt };
  activeSuite = record;
  const coordinatorAbort = new AbortController(); let coordination, deadline;
  try {
    if (child.exitCode === null && child.signalCode === null) await inspectOwned(record);
    coordination = gate ? coordinateOffline(gate, record, coordinatorAbort.signal, timeout) : Promise.resolve();
    void coordination.catch(() => {});
    await Promise.race([Promise.all([exited.then(outcome => { assert.equal(outcome.code, 0, `${name} must finish successfully (signal ${outcome.signal ?? 'none'}).`); }), coordination]), new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error(`${name} exceeded its isolated QA deadline.`)), timeout); })]);
  } finally { clearTimeout(deadline); coordinatorAbort.abort(); await coordination?.catch(() => {}); await stopOwned(record); activeSuite = undefined; }
  const result = await qaJson(join(suiteOutput, evidenceFile));
  assert.equal(result.passed, true, `${name} must save a passing evidence receipt.`);
  assert.ok(result.nativeProviderLoginTested !== true && result.nativeSignInTested !== true && result.paidProviderInferenceTested !== true && result.paidInferenceTested !== true, 'Local Windows acceptance must not perform native account sign-in or paid inference.');
  if (gate) assert.ok(result.offline?.tested === true && result.offline.coordinationNonce === gate.nonce && result.offline.recoveryRunId && evidence.serviceOutage?.coordinationNonce === gate.nonce, 'Windows workflow acceptance must complete genuine owned-service outage, restored inference and the matching coordination receipt.');
  const summary = { name, passed: true, assertionCount: result.assertions?.length ?? 0, evidenceFile: `${name}/${evidenceFile}` };
  evidence.suites.push(summary);
  console.info(`PASS Windows local ${name}: ${summary.assertionCount} assertions`);
  return result;
}

try {
  const location = await qaJson(join(managedOutput, 'runtime-location.json'));
  const source = await qaJson(join(managedOutput, 'evidence.json'));
  check(location.format === 1 && location.purpose === 'subsequent-private-windows-local-qa' && location.platform === 'win32' && location.arch === process.arch, 'Runtime reuse is explicitly scoped to the matching private Windows QA runner');
  check(source.passed === true && source.runtimeRetainedForAdditionalQa === true && source.assertions.length >= 18 && source.nativeSignature?.verified === true && source.nativeSignature.source === 'actual-production-Authenticode-verification' && source.nativeSignature.status === 'Valid', 'The already completed managed-runtime verification supplies its actual production signature evidence');
  assert.ok(source.sourceCommit === location.sourceCommit && (!process.env.GITHUB_SHA || location.sourceCommit === process.env.GITHUB_SHA), 'The retained runtime metadata must belong to this source verification run.');
  requireWithin(managedOutput, await realpath(location.scratchDirectory), 'The retained runtime scratch directory must belong to the managed QA output.');
  requireWithin(await realpath(location.scratchDirectory), await realpath(location.managedDirectory), 'The activated runtime must belong to its own retained QA scratch directory.');
  assert.ok(samePath(location.activationReceipt, join(location.managedDirectory, 'active.json')), 'Only the actual retained activation pointer may be read.');
  const activation = await qaJson(location.activationReceipt), revision = activation.current;
  const prefix = revision ? `${revision.version}-${process.arch}-` : '';
  assert.ok(activation.format === 1 && revision && /^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/.test(revision.version) && typeof revision.id === 'string' && revision.id.startsWith(prefix) && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(revision.id.slice(prefix.length)), 'The actual managed activation receipt must identify its exact architecture and UUID version directory.');
  const expectedExecutable = join(location.managedDirectory, 'versions', revision.id, 'ollama.exe');
  const versionReceipt = await qaJson(join(dirname(expectedExecutable), 'receipt.json'));
  const executable = await realpath(expectedExecutable), info = await lstat(expectedExecutable);
  check(samePath(executable, location.executable) && info.isFile() && !info.isSymbolicLink() && !(await lstat(dirname(expectedExecutable))).isSymbolicLink(), 'Only the ordinary executable from the actual activated QA version may be reused');
  requireWithin(await realpath(location.managedDirectory), executable, 'The executable must remain inside its private activated QA directory.');
  const actualHash = await executableHash(executable);
  check(revision.signatureVerified === true && versionReceipt.format === 1 && versionReceipt.signatureVerified === true && versionReceipt.id === revision.id && versionReceipt.executableSha256 === actualHash && revision.executableSha256 === actualHash && location.executableSha256 === actualHash && source.executableSha256 === actualHash, 'A fresh executable SHA-256 matches both activation receipts and the prior verified evidence');
  check(revision.version === location.version && source.version === location.version && versionReceipt.version === location.version && revision.archiveSha256 === location.archiveSha256 && versionReceipt.archiveSha256 === location.archiveSha256 && source.release.sha256 === location.archiveSha256, 'The reused runtime version and official archive hash agree across the real verification receipts');
  evidence.runtime = { version: location.version, executableSha256: actualHash, archiveSha256: location.archiveSha256, signatureSource: 'reused-actual-production-Authenticode-receipt-plus-independent-executable-hash' };
  assert.ok(process.env.AMP_DESKTOP_TEST_EXECUTABLE && isAbsolute(process.env.AMP_DESKTOP_TEST_EXECUTABLE), 'Set AMP_DESKTOP_TEST_EXECUTABLE to the already installed Windows application.');
  const installedInfo = await lstat(process.env.AMP_DESKTOP_TEST_EXECUTABLE);
  installedExecutable = await realpath(process.env.AMP_DESKTOP_TEST_EXECUTABLE);
  requireWithin(temporary, installedExecutable, 'The tested installed application must be the isolated RUNNER_TEMP QA installation.');
  assert.ok(installedInfo.isFile() && !installedInfo.isSymbolicLink(), 'The installed QA application must be an ordinary executable file.');
  await requireVacantPort();
  check(true, 'Port 11434 is vacant before this helper starts its own service');
  ownedModels = await mkdtemp(join(temporary, 'agent-office-windows-models-'));
  serviceLaunch = Object.freeze({ executable, executableSha256: actualHash, version: location.version, models: await realpath(ownedModels) });
  await startOwnedService();
  check((await localJson('/api/tags')).models.length === 0, 'The owned verified loopback runtime starts with a new empty QA model store');
  evidence.service = { loopback: '127.0.0.1:11434', cloudDisabled: true, contextLength: 8192, maxLoadedModels: 1, parallelRequests: 1 };
  const download = await runSuite('model-download', 'scripts/test-desktop-model-download.mjs', 'evidence.json', { AMP_DESKTOP_TEST_DOWNLOAD_MODEL: model });
  check(download.coldDownload === true && download.model === model && download.installedModelsAfter.includes(model), 'The desktop UI explicitly downloads the requested actual Qwen weights into the new QA store');
  evidence.modelDownload = { model, coldDownload: true, cancelAndResumeTested: download.cancelAndResumeTested === true, reportedBytes: download.catalog?.bytes ?? null, completedBytes: download.download?.completed ?? null };
  const tags = (await localJson('/api/tags')).models.map(item => item.name ?? item.model);
  check(tags.length === 1 && tags[0] === model, 'The isolated QA store contains only the explicitly selected model tag');
  await runSuite('desktop-ui', 'scripts/test-desktop-ui.mjs');
  await runSuite('knowledge', 'scripts/test-desktop-knowledge.mjs');
  await runSuite('edit-conflicts', 'scripts/test-desktop-edit-conflicts.mjs');
  await runSuite('chat', 'scripts/test-desktop-chat.mjs');
  // Independent UI/data checks finish before the destructive interruption case.
  // Workflow recovery remains mandatory; a failure still fails all acceptance.
  await runSuite('workflows', 'scripts/test-desktop-workflows.mjs', 'workflow-evidence.json');
  await inspectOwned(serverRecord, true);
  check((await localJson('/api/version')).version === location.version, 'All actual Windows local inference suites keep using the same verified owned runtime');
  evidence.passed = true;
} catch (error) {
  evidence.passed = false;
  evidence.failure = safeFailure(error);
  console.error(`Windows local acceptance failed: ${evidence.failure}`);
  process.exitCode = 1;
} finally {
  try { await stopOwned(activeSuite); }
  catch (error) { evidence.passed = false; evidence.suiteCleanupError = safeFailure(error); process.exitCode = 1; }
  try { await stopOwned(serverRecord); evidence.ownServiceStopped = !!serverRecord && (serverRecord.child.exitCode !== null || serverRecord.child.signalCode !== null); }
  catch (error) { evidence.passed = false; evidence.serviceCleanupError = safeFailure(error); process.exitCode = 1; }
  // Deliberately upload only this sanitized receipt and selected child evidence /
  // screenshots. Never upload runtime-location.json, profiles, databases or weights.
  await writeFile(join(output, 'windows-local-evidence.json'), JSON.stringify(evidence, null, 2));
  console.info(`Windows local acceptance: ${evidence.passed ? 'passed' : 'failed'}; ${evidence.suites.length} actual suites; own service stopped: ${evidence.ownServiceStopped}`);
}
