import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { _electron } from 'playwright-core';
import { windowsStartupObservationScript } from './desktop-startup-diagnostics.mjs';
import { validateOfflineGate, waitForOfflinePhase, writeOfflinePhase } from './desktop-qa-offline-gate.mjs';

// Every action belongs to a new QA owner/profile. The harness never directly
// reads or changes existing workspace, credential, engine or model-weight files.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = process.env.AMP_DESKTOP_TEST_OUTPUT ? resolve(process.env.AMP_DESKTOP_TEST_OUTPUT) : await mkdtemp(join(tmpdir(), 'agent-office-workflows-'));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(output, 'profile-'));
const model = process.env.AMP_DESKTOP_TEST_MODEL ?? '';
const offlineEnabled = process.env.AMP_DESKTOP_WORKFLOW_OFFLINE_GATE === '1';
const offlineGate = offlineEnabled ? await validateOfflineGate(output, process.env.AMP_DESKTOP_WORKFLOW_CONTROL_DIR ?? '', process.env.AMP_DESKTOP_WORKFLOW_CONTROL_NONCE ?? '') : undefined;
const control = offlineGate?.directory ?? await mkdtemp(join(output, 'control-'));
const evidence = {
  mode: 'fresh-local-desktop-workflow-qa', model: model || null, assertions: [], errors: [], skipped: [],
  nativeProviderLoginTested: false, paidProviderInferenceTested: false,
  modelPullRequests: [], engineMutationRequests: [], actualRuns: [], startups: [],
  windowsStopDiagnostics: [],
  explicitPerJobCancellationTested: false,
  cancellationCapability: 'There is no per-run Cancel control in the current product; isolated-process interruption and recovery are tested separately.',
  offline: { enabled: offlineEnabled, tested: false },
};
let application, page, windowsIdentity;
const delay = milliseconds => new Promise(done => setTimeout(done, milliseconds));
const check = (condition, description) => { assert.ok(condition, description); evidence.assertions.push(description); console.info(`PASS ${description}`); };
const execFileAsync = promisify(execFile);
// The harness normally runs as plain JavaScript. Load the existing production
// Windows environment helper through tsx only on Windows, preserving its
// Windows PowerShell module-path correction without changing Linux callers.
const windowsPowerShellEnvironment = process.platform === 'win32'
  ? (await (await import('tsx/esm/api')).tsImport('../apps/desktop/src/managed-ollama.ts', import.meta.url)).windowsPowerShellEnvironment
  : undefined;

// Pure QA crash-oracle helpers; controlled validation extracts only this block.
function crashOutputReceipt(output) {
  assert.equal(typeof output, 'string', 'The selected run output must be text.');
  return { bytes: Buffer.byteLength(output), sha256: createHash('sha256').update(output).digest('hex') };
}
function assertCrashRunBinding(run, scope) {
  assert.equal(run?.id, scope.runId, 'Recovery must inspect the exact selected Office run.');
  for (const field of ['projectId', 'workerId', 'taskId', 'provider', 'runtime', 'model']) assert.equal(run[field], scope[field], `The selected run must retain its ${field}.`);
  assert.equal(run.providerSessionId, scope.jobId, 'The run must retain its exact native job reference.');
  assert.equal(scope.jobId, `desktop_${scope.runId}`, 'The native job must be bound to this run request identity.');
}
function stoppedNativeJobReceipt(state, scope) {
  assert.equal(state?.version, 1, 'The stopped QA native state must have its known schema version.');
  assert.ok(Array.isArray(state.jobs), 'The stopped native state must contain its job list.');
  const matches = state.jobs.filter(job => job?.id === scope.jobId);
  assert.equal(matches.length, 1, 'Exactly one stopped native job must match the selected run.');
  const job = matches[0];
  for (const [native, expected] of [['id', 'jobId'], ['requestId', 'runId'], ['projectId', 'projectId'], ['workerId', 'workerId'], ['provider', 'provider']]) assert.equal(job[native], scope[expected], `The stopped native job must retain its ${native}.`);
  assert.ok(['running', 'completed'].includes(job.status), 'The selected stopped job must be active or genuinely completed, not an unrelated terminal failure.');
  assert.ok(job.error === null || typeof job.error === 'string', 'The stopped native error field must have its known type.');
  const output = crashOutputReceipt(job.output);
  if (job.status === 'completed') {
    assert.ok(output.bytes > 0, 'A completed native job must contain real output before restart.');
    assert.ok(job.error === null, 'A completed-before-stop claim must not hide a native error or incomplete-output warning.');
  }
  return { ...scope, status: job.status, output, hasError: !!job.error, taskBinding: 'Trusted Office run.taskId; native requestId equals that exact run.id.' };
}
function assertCrashReconciliation(stopped, restored, scope) {
  for (const field of ['jobId', 'runId', 'projectId', 'workerId', 'taskId', 'provider', 'runtime', 'model']) assert.equal(stopped[field], scope[field], `The stopped snapshot must retain its selected ${field}.`);
  assertCrashRunBinding(restored, scope);
  const output = crashOutputReceipt(restored.output);
  assert.deepEqual(output, stopped.output, 'Restart must preserve the exact selected durable native output bytes and SHA-256.');
  if (stopped.status === 'completed') {
    assert.ok(stopped.output.bytes > 0 && !stopped.hasError, 'Completion reconciliation needs real successful output saved before restart.');
    assert.equal(restored.status, 'completed', 'A genuinely completed native job must remain completed.');
    assert.ok(restored.error === null, 'Successful completion reconciliation must have no restored error.');
    return { kind: 'completed-native-job-before-restart', taskStatus: 'done', genuineInterruptionTested: false, restoredOutput: output };
  }
  assert.equal(stopped.status, 'running', 'Only a durably active native job establishes the interrupted branch.');
  assert.ok(['failed', 'cancelled'].includes(restored.status) && typeof restored.error === 'string' && restored.error.trim(), 'A genuinely interrupted native job must recover as an explained failed/cancelled outcome.');
  return { kind: 'interrupted-native-job', taskStatus: 'failed', genuineInterruptionTested: true, restoredOutput: output };
}
// End pure QA crash-oracle helpers.

async function captureStoppedNativeJob(run, scope) {
  assert.equal(application, undefined, 'Read the selected native state only after the owned QA application has stopped.');
  assertCrashRunBinding(run, scope);
  const directory = await realpath(profile), base = await realpath(output);
  assert.ok(dirname(directory) === base && /^profile-[A-Za-z0-9_-]+$/.test(basename(directory)), 'Only this newly created QA profile may be inspected.');
  const file = join(directory, 'runtime', 'jobs.json');
  assert.equal(await realpath(dirname(file)), join(directory, 'runtime'), 'The QA runtime directory must not redirect outside its profile.');
  const metadata = await lstat(file);
  assert.ok(metadata.isFile() && !metadata.isSymbolicLink() && metadata.size <= 8 * 1024 * 1024, 'The stopped QA native state must be an ordinary bounded file.');
  const bytes = await readFile(file);
  assert.equal(bytes.length, metadata.size, 'The stopped native state must stay unchanged while inspected.');
  let state;
  try { state = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('The stopped QA native state is not valid JSON.'); }
  return { ...stoppedNativeJobReceipt(state, scope), stateFileSha256: createHash('sha256').update(bytes).digest('hex') };
}

// Pure bounded stop-trace parser; stderr text is never retained in QA evidence.
function windowsStopTraceCollector(receipt, started) {
  const phases = new Set(['script-start', 'launcher-check', 'launcher-verified', 'main-check', 'main-verified', 'tree-enumeration', 'tree-enumerated', 'descendants-bound', 'main-recheck', 'main-verified-before-stop', 'taskkill', 'taskkill-finished', 'descendant-wait', 'descendants-gone', 'descendants-remain', 'complete']);
  const prefix = 'AMP_QA_STOP_PHASE ';
  let pending = '', dropping = false;
  const increment = key => { receipt[key] = Math.min(1000000, (receipt[key] ?? 0) + 1); };
  const line = value => {
    if (!value.startsWith(prefix)) { increment('ignoredStderrLines'); return; }
    let parsed;
    try { parsed = JSON.parse(value.slice(prefix.length)); } catch { increment('ignoredStderrLines'); return; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).some(key => !['phase', 'elapsedMs', 'count'].includes(key)) || !phases.has(parsed.phase) || !Number.isSafeInteger(parsed.elapsedMs) || parsed.elapsedMs < 0 || parsed.elapsedMs > 120000 || (parsed.count !== undefined && (!Number.isSafeInteger(parsed.count) || parsed.count < 0 || parsed.count > 1000000))) { increment('ignoredStderrLines'); return; }
    if (receipt.phases.length >= 24) { increment('droppedPhaseRecords'); return; }
    receipt.phases.push({ phase: parsed.phase, elapsedMs: parsed.elapsedMs, observedAfterMs: Math.max(0, Math.min(120000, Date.now() - started)), ...(parsed.count === undefined ? {} : { count: parsed.count }) });
  };
  return {
    feed(chunk) {
      // Bound even an unterminated or malicious stderr line. Node separately
      // bounds total subprocess output through maxBuffer.
      for (const part of String(chunk).split(/(?<=\n)/)) {
        if (!dropping) {
          if (pending.length + part.length > 2048) { pending = ''; dropping = true; increment('oversizedStderrLines'); }
          else pending += part;
        }
        if (part.endsWith('\n')) {
          if (!dropping) line(pending.trimEnd());
          pending = ''; dropping = false;
        }
      }
    },
    finish() { if (pending && !dropping) line(pending.trimEnd()); pending = ''; },
  };
}
// End pure bounded stop-trace parser.

async function powershell(script, extra, options = {}) {
  const environment = windowsPowerShellEnvironment(process.env, extra);
  const systemRootKey = Object.keys(environment).find(key => key.toLowerCase() === 'systemroot');
  const executable = join(environment[systemRootKey] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const started = Date.now(), trace = options.stopTrace;
  const collector = trace ? windowsStopTraceCollector(trace, started) : undefined;
  let result;
  try {
    const pending = execFileAsync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, shell: false, env: environment, timeout: options.timeout ?? 20000, maxBuffer: options.maxBuffer ?? 65536 });
    pending.child?.stderr?.on('data', chunk => collector?.feed(chunk));
    result = await pending;
  } catch (error) {
    if (!trace) throw error;
    trace.outcome = error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'helper-output-budget-exceeded' : error?.killed && error?.signal === 'SIGTERM' ? 'outer-time-budget-exceeded' : 'helper-process-failed';
    // execFile errors include the encoded command and arbitrary stderr. Only a
    // fixed classification escapes this stop-specific diagnostic boundary.
    throw new Error(`The owned Windows stop helper failed (${trace.outcome}).`);
  } finally {
    collector?.finish();
    if (trace) trace.elapsedMs = Math.max(0, Math.min(120000, Date.now() - started));
  }
  let parsed;
  try { parsed = JSON.parse(result.stdout.trim().replace(/^\uFEFF/, '')); } catch (error) {
    if (!trace) throw error;
    trace.outcome = 'invalid-helper-receipt';
    throw new Error('The owned Windows stop helper returned an invalid receipt.');
  }
  if (!trace) return parsed;
  if (parsed?.verifiedOwnedTree !== true || parsed.ownedTarget !== 'trusted-electron-main' || !Number.isSafeInteger(parsed.observedDescendants) || parsed.observedDescendants < 0 || parsed.observedDescendants > 1000000 || parsed.remainingOwnedProcesses !== 0) {
    trace.outcome = 'invalid-helper-receipt';
    throw new Error('The owned Windows stop helper returned an invalid receipt.');
  }
  trace.outcome = 'owned-tree-stopped';
  return { verifiedOwnedTree: true, ownedTarget: 'trusted-electron-main', observedDescendants: parsed.observedDescendants, remainingOwnedProcesses: 0 };
}

async function captureWindowsIdentity(child, executable) {
  // Playwright launches Electron through an owned cmd.exe wrapper on Windows.
  // Its process() PID is therefore not the native application's main PID.
  const main = await application.evaluate(() => ({ pid: process.pid, executable: process.execPath }));
  assert.ok(Number.isSafeInteger(main.pid) && main.pid > 0, 'The trusted Electron main process must report its native PID.');
  assert.equal((await realpath(main.executable)).toLowerCase(), executable.toLowerCase(), 'The trusted Electron main executable must match the selected QA application.');
  const launcherExecutable = await realpath(child.spawnfile);
  const observed = await powershell(`
$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
$launcher=Get-Process -Id ([int]$env:AMP_QA_LAUNCHER_PID) -ErrorAction Stop
if(![StringComparer]::OrdinalIgnoreCase.Equals($launcher.Path,$env:AMP_QA_LAUNCHER_EXE)) { throw 'The QA launcher does not match the exact child this harness created.' }
$owned=Get-Process -Id ([int]$env:AMP_QA_PID) -ErrorAction Stop
if(![StringComparer]::OrdinalIgnoreCase.Equals($owned.Path,$env:AMP_QA_EXE) -or $owned.StartTime.ToUniversalTime() -lt $launcher.StartTime.ToUniversalTime()) { throw 'The QA Electron executable does not match its owned launch.' }
$processes=@(Get-CimInstance Win32_Process); $ancestor=$owned.Id; $found=$false
for($depth=0;$depth -lt 32;$depth++) {
  $entry=$processes | Where-Object { $_.ProcessId -eq $ancestor } | Select-Object -First 1
  if(!$entry) { break }; $ancestor=[int]$entry.ParentProcessId
  if($ancestor -eq $launcher.Id) { $found=$true; break }
}
if(!$found) { throw 'The trusted Electron main process does not descend from its exact QA launcher.' }
@{pid=$owned.Id;startedFileTime=$owned.StartTime.ToUniversalTime().ToFileTimeUtc().ToString();launcherPid=$launcher.Id;launcherStartedFileTime=$launcher.StartTime.ToUniversalTime().ToFileTimeUtc().ToString()} | ConvertTo-Json -Compress
`, { AMP_QA_PID: String(main.pid), AMP_QA_EXE: executable, AMP_QA_LAUNCHER_PID: String(child.pid), AMP_QA_LAUNCHER_EXE: launcherExecutable });
  assert.equal(observed.pid, main.pid, 'The observed Windows main identity must match the trusted Electron process.');
  assert.equal(observed.launcherPid, child.pid, 'The observed launcher must be the exact child this harness created.');
  return { ...observed, executable, launcherExecutable };
}

async function stopWindowsTree(child, purpose) {
  assert.ok(windowsIdentity?.launcherPid === child.pid, 'A forced Windows stop requires the exact recorded QA launcher and Electron identities.');
  // SIGKILL on Windows terminates only the main PID. Chromium descendants can
  // retain profile handles and prevent a faithful single restart. Validate the
  // original executable and start identity before stopping only its PID tree;
  // then wait for every observed descendant identity to disappear.
  // This owned-tree operation gets a 60s outer budget for PowerShell/CIM cold
  // start and bounded enumeration. Other PowerShell calls keep their 20s default;
  // the actual descendant-gone wait remains 10s and there are no retries.
  const diagnostic = { purpose: purpose === 'crash-scenario' ? 'crash-scenario' : 'cleanup', invocation: evidence.windowsStopDiagnostics.length + 1, outerBudgetMs: 60000, cimOperationTimeoutSeconds: 15, descendantGoneBudgetMs: 10000, outcome: 'launching', phases: [{ phase: 'process-launch', elapsedMs: 0, observedAfterMs: 0 }] };
  evidence.windowsStopDiagnostics.push(diagnostic);
  const stopped = await powershell(`
$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
$clock=[Diagnostics.Stopwatch]::StartNew()
function Trace-StopPhase([string]$phase,[int]$count=-1) {
  $countField=if($count -ge 0) { ',"count":'+$count } else { '' }
  [Console]::Error.WriteLine('AMP_QA_STOP_PHASE {"phase":"'+$phase+'","elapsedMs":'+$clock.ElapsedMilliseconds+$countField+'}')
}
Trace-StopPhase 'script-start'
Trace-StopPhase 'launcher-check'
$launcher=Get-Process -Id ([int]$env:AMP_QA_LAUNCHER_PID) -ErrorAction Stop
if(![StringComparer]::OrdinalIgnoreCase.Equals($launcher.Path,$env:AMP_QA_LAUNCHER_EXE) -or $launcher.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -ne $env:AMP_QA_LAUNCHER_STARTED_FILETIME) { throw 'Refusing to stop an application with a different QA launcher identity.' }
Trace-StopPhase 'launcher-verified'
Trace-StopPhase 'main-check'
$owned=Get-Process -Id ([int]$env:AMP_QA_PID) -ErrorAction Stop
if(![StringComparer]::OrdinalIgnoreCase.Equals($owned.Path,$env:AMP_QA_EXE)) { throw 'Refusing to stop a different Electron executable.' }
if($owned.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -ne $env:AMP_QA_STARTED_FILETIME) { throw 'Refusing to stop a reused Electron PID.' }
Trace-StopPhase 'main-verified'
$members=@{}; $members[$owned.Id]=$env:AMP_QA_STARTED_FILETIME
Trace-StopPhase 'tree-enumeration'
$processes=@(Get-CimInstance Win32_Process -OperationTimeoutSec 15)
Trace-StopPhase 'tree-enumerated' $processes.Count
do {
  $added=$false
  foreach($candidate in $processes) {
    if($members.ContainsKey([int]$candidate.ParentProcessId) -and !$members.ContainsKey([int]$candidate.ProcessId)) {
      $childProcess=Get-Process -Id ([int]$candidate.ProcessId) -ErrorAction SilentlyContinue
      if($childProcess -and $childProcess.StartTime.ToUniversalTime() -ge $owned.StartTime.ToUniversalTime()) { $members[$childProcess.Id]=$childProcess.StartTime.ToUniversalTime().ToFileTimeUtc().ToString(); $added=$true }
    }
  }
} while($added)
Trace-StopPhase 'descendants-bound' ($members.Count-1)
Trace-StopPhase 'main-recheck'
$currentRoot=Get-Process -Id ([int]$env:AMP_QA_PID) -ErrorAction Stop
if(![StringComparer]::OrdinalIgnoreCase.Equals($currentRoot.Path,$env:AMP_QA_EXE) -or $currentRoot.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -ne $env:AMP_QA_STARTED_FILETIME) { throw 'The owned Electron identity changed before the forced stop.' }
Trace-StopPhase 'main-verified-before-stop'
Trace-StopPhase 'taskkill'
& ([IO.Path]::Combine($env:SystemRoot,'System32','taskkill.exe')) /PID $env:AMP_QA_PID /T /F | Out-Null
if($LASTEXITCODE -ne 0) { throw 'The owned QA Electron process tree could not be stopped.' }
Trace-StopPhase 'taskkill-finished'
Trace-StopPhase 'descendant-wait' $members.Count
$deadline=[DateTime]::UtcNow.AddSeconds(10)
do {
  $remaining=@($members.GetEnumerator() | Where-Object { $current=Get-Process -Id ([int]$_.Key) -ErrorAction SilentlyContinue; $current -and $current.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -eq $_.Value })
  if(!$remaining.Count) { break }
  Start-Sleep -Milliseconds 100
} while([DateTime]::UtcNow -lt $deadline)
if($remaining.Count) { Trace-StopPhase 'descendants-remain' $remaining.Count; throw 'An owned QA Electron process identity remained after the forced stop.' }
Trace-StopPhase 'descendants-gone' 0
Trace-StopPhase 'complete'
@{verifiedOwnedTree=$true;ownedTarget='trusted-electron-main';observedDescendants=($members.Count-1);remainingOwnedProcesses=0} | ConvertTo-Json -Compress
`, { AMP_QA_PID: String(windowsIdentity.pid), AMP_QA_EXE: windowsIdentity.executable, AMP_QA_STARTED_FILETIME: windowsIdentity.startedFileTime, AMP_QA_LAUNCHER_PID: String(child.pid), AMP_QA_LAUNCHER_EXE: windowsIdentity.launcherExecutable, AMP_QA_LAUNCHER_STARTED_FILETIME: windowsIdentity.launcherStartedFileTime }, { timeout: 60000, stopTrace: diagnostic });
  if (evidence.interruption && !evidence.interruption.processStop) evidence.interruption.processStop = stopped;
}

async function launch(phase = 'initial') {
  const executablePath = await realpath(process.env.AMP_DESKTOP_TEST_EXECUTABLE ?? resolve(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron'));
  const receipt = { phase, attempt: 1, automaticRetries: 0, startedAt: new Date().toISOString(), timeoutMs: process.platform === 'win32' && phase === 'post-crash-restart' ? 90000 : 30000, outcome: 'preparing', rootCause: 'unknown' };
  evidence.startups.push(receipt);
  if (phase === 'post-crash-restart') {
    // Read only this freshly-created, fully stopped QA profile. Hash packaged
    // migrations from the selected installer, never substitute repository SQL.
    const probeStarted = Date.now();
    try {
      const diagnostics = await execFileAsync(process.execPath, [join(root, 'scripts/desktop-startup-diagnostics.mjs'), JSON.stringify({
        profile, profileRoot: output, migrationSource: process.env.AMP_DESKTOP_TEST_EXECUTABLE ? 'exact-selected-application-resources' : 'development-source',
        migrationsDirectory: process.env.AMP_DESKTOP_TEST_EXECUTABLE ? join(dirname(executablePath), 'resources', 'drizzle') : join(root, 'apps', 'office-api', 'drizzle'),
      })], { timeout: 15000, maxBuffer: 262144, windowsHide: true, shell: false });
      receipt.preflight = JSON.parse(diagnostics.stdout);
      receipt.preflightDurationMs = Date.now() - probeStarted;
      const database = receipt.preflight.database, nativeJobs = receipt.preflight.nativeJobs;
      check(database?.snapshot?.originalsUnchanged, 'The pre-restart SQLite probe reads only a private snapshot and leaves every original database/WAL/SHM byte unchanged');
      check(database?.integrity?.ok && database?.foreignKeys?.ok, 'The stopped QA database passes actual read-only SQLite integrity and foreign-key checks before crash restart');
      check(database?.migrations?.allPackagedSourcesAppliedUnchanged && database.migrations.unknownHostedMigrationCount === 0 && database.migrations.localExtensionV1Matches, 'The crash profile migration journal matches the exact selected application migration files before restart');
      check(nativeJobs?.jsonParseable && nativeJobs?.productionSchemaValid, 'The stopped native-job file is parseable and passes the production startup schema before restart');
    } catch (error) {
      receipt.preflightDurationMs = Date.now() - probeStarted;
      receipt.failedPhase = 'read-only-preflight'; receipt.outcome = 'failed';
      receipt.errorType = 'PreflightCheckFailed';
      await writeFile(join(output, 'workflow-evidence.json'), JSON.stringify(evidence, null, 2));
      throw error;
    }
  }
  const started = Date.now(), deadline = started + receipt.timeoutMs;
  receipt.nativeLaunchStartedAt = new Date(started).toISOString();
  const remaining = () => Math.max(1, deadline - Date.now());
  let observer;
  const observerStop = join(control, `startup-${evidence.startups.length}-observer-stop`);
  if (process.platform === 'win32') {
    observer = powershell(windowsStartupObservationScript, {
      AMP_QA_OBSERVER_PARENT_PID: String(process.pid), AMP_QA_OBSERVER_PARENT_EXE: await realpath(process.execPath),
      AMP_QA_OBSERVER_EXE: executablePath, AMP_QA_OBSERVER_STARTED: new Date(started).toISOString(), AMP_QA_OBSERVER_STOP: observerStop,
    }, { timeout: 110000, maxBuffer: 262144 }).then(value => ({ value }), () => ({ failure: 'Owned native-window observations were unavailable; no other window was inspected.' }));
  }
  try {
    receipt.outcome = 'launching';
    application = await _electron.launch({
      executablePath,
      args: [...(process.platform === 'win32' ? ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion'] : []), ...(process.env.AMP_DESKTOP_TEST_SOFTWARE_GL === '1' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []), ...(process.env.AMP_DESKTOP_TEST_EXECUTABLE ? [] : [resolve(root, 'apps/desktop')])],
      env: { ...process.env, AMP_DESKTOP_DATA_DIR: profile }, timeout: remaining(),
    });
    receipt.electronConnectedAfterMs = Date.now() - started;
    windowsIdentity = process.platform === 'win32' ? await captureWindowsIdentity(application.process(), executablePath) : undefined;
    receipt.outcome = 'waiting-for-window';
    page = await application.firstWindow({ timeout: remaining() });
    await application.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window?.setSize(1280, 820); window?.show(); window?.focus(); });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    page.on('pageerror', error => evidence.errors.push(error.message));
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (request.method() === 'POST' && /^\/api\/desktop\/models\/pull(?:-batch)?$/.test(path)) evidence.modelPullRequests.push(path);
      if (request.method() === 'POST' && /^\/api\/desktop\/runtime\/(?:install|start|cancel)$/.test(path)) evidence.engineMutationRequests.push(path);
    });
    receipt.outcome = 'waiting-for-organizations';
    await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor({ timeout: remaining() });
    receipt.outcome = 'ready';
    receipt.rootCause = 'not-a-failed-startup';
    receipt.readyAfterMs = Date.now() - started;
    receipt.exceededOriginal30SecondBudget = receipt.readyAfterMs > 30000;
  } catch (error) {
    receipt.failedPhase = receipt.outcome; receipt.outcome = 'failed'; receipt.elapsedMs = Date.now() - started;
    receipt.errorType = error?.name === 'TimeoutError' ? 'TimeoutError' : 'StartupError';
    // Keep the first failed launch; do not silently retry or relaunch a clean profile.
    throw error;
  } finally {
    if (observer) {
      await writeFile(observerStop, 'stop');
      receipt.nativeWindows = await observer;
      const samples = receipt.nativeWindows.value?.samples ?? [];
      receipt.knownNativeStartupErrorDialogObserved = samples.some(sample => sample.ownedProcesses?.some(owned => owned.knownStartupErrorDialogCount > 0));
      if (receipt.outcome === 'failed' && receipt.knownNativeStartupErrorDialogObserved) receipt.rootCause = 'native-startup-error-dialog-observed; underlying startup exception unavailable';
    }
    await writeFile(join(output, 'workflow-evidence.json'), JSON.stringify(evidence, null, 2));
  }
}

async function stop(force = false, purpose = 'cleanup') {
  if (!application) return;
  const owned = application;
  if (!force) { await owned.close(); application = undefined; windowsIdentity = undefined; return; }
  const child = owned.process();
  if (child.exitCode === null && child.signalCode === null) {
    if (process.platform === 'win32') await stopWindowsTree(child, purpose);
    else assert.ok(child.kill('SIGKILL'), 'Only the Electron child created for this fresh QA profile may be terminated.');
    const deadline = Date.now() + 10000;
    while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) await delay(100);
    assert.ok(child.exitCode !== null || child.signalCode !== null, 'The isolated QA Electron process must exit before a single restart.');
    if (process.platform === 'win32' && evidence.interruption?.processStop) evidence.interruption.processStop.launcherExited = true;
  }
  application = undefined;
  windowsIdentity = undefined;
}

async function api(path, method = 'GET', body) {
  const response = await page.evaluate(async ({ path, method, body }) => {
    const result = await fetch(path, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    return { status: result.status, data: await result.json() };
  }, { path, method, body });
  assert.ok(response.status >= 200 && response.status < 300, `${method} ${path}: ${JSON.stringify(response)}`);
  return response.data;
}

async function detail(projectId) { return api(`/api/projects/${projectId}`); }
async function waitForDetail(projectId, predicate, description, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const data = await detail(projectId);
    if (predicate(data)) return data;
    await delay(200);
  }
  throw new Error(description);
}

async function selectOffice(projectId, tab = 'Agents') {
  await page.getByRole('combobox', { name: 'Choose organization', exact: true }).selectOption(projectId);
  await page.waitForFunction(id => location.hash.startsWith(`#/office/${id}`), projectId);
  await page.locator('.office-loading').waitFor({ state: 'hidden' });
  await (tab === 'Settings' ? page.getByRole('button', { name: 'Settings', exact: true }) : page.getByRole('navigation', { name: 'Office navigation', exact: true }).getByRole('button', { name: tab, exact: true })).click();
  await page.locator('.office-loading').waitFor({ state: 'hidden' });
}

async function createOffice(name) {
  await page.getByRole('button', { name: 'All organizations', exact: true }).click();
  await page.getByRole('heading', { name: 'Organizations', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Create New Organization', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Organization name', { exact: true }).fill(name);
  await dialog.getByRole('button', { name: 'Create organization', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  const project = (await api('/api/projects')).projects.find(item => item.name === name);
  check(!!project, `${name} is created through the actual organization UI`);
  return project;
}

function agentCard(worker) { return page.locator('.agent-card').filter({ has: page.getByRole('button', { name: worker.name, exact: true }) }); }
async function createWorker(projectId, name) {
  await selectOffice(projectId);
  await page.getByRole('button', { name: 'Add agent', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByRole('tab', { name: 'Instructions', exact: true }).click();
  await dialog.getByRole('textbox', { name: /^Instructions/ }).fill('This is an isolated local software QA office. Follow the current task instructions, do not use external tools, and never claim scripts or deployments were executed.');
  await dialog.getByRole('button', { name: 'Add agent', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  const data = await detail(projectId);
  const worker = data.workers.find(item => item.name === name);
  check(!!worker && worker.reportingManagerId === data.workers.find(item => item.isManager)?.id, `${name} keeps its own office Manager and reporting line`);
  return worker;
}

async function connectLocalModel(projectId, worker) {
  await selectOffice(projectId, 'Settings');
  await page.getByRole('button', { name: 'AI Integration', exact: true }).click();
  const status = await api('/api/desktop/status');
  const local = status.providers.find(provider => provider.provider === 'ollama');
  check(local?.status === 'ready' && local.models.includes(model), 'The requested workflow model is actually installed and chat-ready before any test run');
  const card = page.locator('.desktop-provider-ollama');
  await card.getByRole('button', { name: 'Use in my offices', exact: true }).click();
  await card.getByText('Added to your connections', { exact: true }).waitFor();
  const connection = (await api('/api/connections')).connections.find(item => item.desktopProvider === 'ollama');
  check(connection?.models.includes(model), 'The QA office uses its actual local model connection without an API key or download');
  await selectOffice(projectId);
  await agentCard(worker).getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('tab', { name: 'AI model', exact: true }).click();
  await editor.getByRole('combobox', { name: /^Provider connection/ }).selectOption(connection.id);
  await editor.getByRole('listbox', { name: 'Available models for this agent', exact: true }).selectOption(model);
  await editor.getByRole('button', { name: 'Save changes', exact: true }).click();
  await editor.waitFor({ state: 'detached' });
  const updated = (await detail(projectId)).workers.find(item => item.id === worker.id);
  check(updated.connectionId === connection.id && updated.runtime === 'ollama' && updated.model === model, 'The worker model assignment is persisted through the existing Agent editor');
  return { worker: updated, connection };
}

async function createTask(projectId, worker, title, instructions, requiresApproval = true) {
  await selectOffice(projectId, 'Tasks');
  await page.getByRole('button', { name: 'New task', exact: true }).last().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Task title', { exact: true }).fill(title);
  await dialog.getByRole('textbox', { name: 'Instructions', exact: false }).fill(instructions);
  await dialog.getByRole('combobox', { name: /^Assigned worker/ }).selectOption(worker.id);
  await dialog.getByRole('checkbox', { name: /^Request approval before running/ }).setChecked(requiresApproval);
  await dialog.getByRole('button', { name: 'Create task', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  const task = (await detail(projectId)).tasks.find(item => item.title === title);
  check(task?.workerId === worker.id, `${title} is saved with the correct office worker`);
  return task;
}

async function openTask(projectId, task) {
  await selectOffice(projectId, 'Tasks');
  const current = (await detail(projectId)).tasks.find(item => item.id === task.id);
  const labels = { queued: 'Queued', running: 'In progress', needs_approval: 'Needs approval', done: 'Done', failed: 'Needs attention' };
  const card = page.locator('.task-card').filter({ has: page.getByRole('heading', { name: task.title, exact: true }) });
  await card.getByText(labels[current.status], { exact: true }).waitFor();
  await card.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('heading', { name: 'Task details', exact: true }).waitFor();
  return dialog;
}

async function requestRun(projectId, task) {
  const dialog = await openTask(projectId, task);
  const response = page.waitForResponse(result => new URL(result.url()).pathname === `/api/projects/${projectId}/tasks/${task.id}/run` && result.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Run task', exact: true }).click();
  const result = await response;
  assert.ok(result.ok(), `UI Run task returned ${result.status()}: ${await result.text()}`);
  const payload = await result.json();
  await dialog.waitFor({ state: 'detached' });
  return payload;
}

async function decide(projectId, task, approvalId, decision) {
  const card = page.locator('.approval-card').filter({ has: page.getByRole('heading', { name: task.title, exact: true }) }).filter({ has: page.getByRole('button', { name: 'Approve task', exact: true }) });
  await card.waitFor();
  await card.getByRole('button', { name: decision === 'approved' ? 'Approve task' : 'Reject', exact: true }).click();
  const data = await waitForDetail(projectId, item => item.approvals.some(approval => approval.id === approvalId && approval.status === decision), `Approval was not ${decision}`);
  check(data.runs.length === 0, `${decision === 'approved' ? 'Approving' : 'Rejecting'} a proposal does not start inference`);
  return data;
}

async function editTask(projectId, task, instructions) {
  const dialog = await openTask(projectId, task);
  await dialog.getByRole('textbox', { name: 'Instructions', exact: false }).fill(instructions);
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  return (await detail(projectId)).tasks.find(item => item.id === task.id);
}

async function pauseResume(projectId, worker, task) {
  await selectOffice(projectId);
  await agentCard(worker).getByRole('button', { name: worker.name, exact: true }).click();
  let drawer = page.getByRole('complementary', { name: `${worker.name} workspace`, exact: true });
  await drawer.getByRole('button', { name: 'Pause', exact: true }).click();
  await waitForDetail(projectId, data => data.workers.some(item => item.id === worker.id && item.status === 'paused'), 'Worker did not pause');
  await drawer.getByRole('button', { name: 'Resume', exact: true }).waitFor();
  check(await drawer.getByRole('button', { name: 'Assign task', exact: true }).isDisabled(), 'A paused worker cannot receive a new assignment from its workspace');
  await drawer.getByRole('tab', { name: 'Chat', exact: true }).click();
  check(await drawer.getByRole('textbox', { name: `Message ${worker.name}`, exact: true }).isDisabled() && await drawer.getByRole('button', { name: 'Send message', exact: true }).isDisabled(), 'A paused worker cannot start a new conversation run');
  await drawer.getByRole('button', { name: 'Close worker workspace', exact: true }).click();
  const taskDialog = await openTask(projectId, task);
  check(await taskDialog.getByRole('button', { name: 'Run task', exact: true }).isDisabled(), 'A paused worker cannot start its approved task');
  await taskDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  const paused = await detail(projectId);
  check(paused.runs.length === 0, 'Pausing and inspecting blocked controls creates no hidden provider run');
  await selectOffice(projectId);
  await agentCard(worker).getByRole('button', { name: worker.name, exact: true }).click();
  drawer = page.getByRole('complementary', { name: `${worker.name} workspace`, exact: true });
  await drawer.getByRole('button', { name: 'Resume', exact: true }).click();
  await waitForDetail(projectId, data => data.workers.some(item => item.id === worker.id && item.status === 'idle'), 'Worker did not resume');
  await drawer.getByRole('button', { name: 'Pause', exact: true }).waitFor();
  check(await drawer.getByRole('button', { name: 'Assign task', exact: true }).isEnabled(), 'Resuming the worker restores new-work controls without changing its saved model');
  await drawer.getByRole('button', { name: 'Close worker workspace', exact: true }).click();
}

async function checkReports(projectId, worker) {
  const data = await detail(projectId);
  await selectOffice(projectId, 'Reports');
  const reports = page.locator('.report-page');
  const counts = { agents: data.workers.length, pending: data.project.pendingApprovalCount, tasksDone: data.tasks.filter(task => task.workerId === worker.id && task.status === 'done').length, completed: data.runs.filter(run => run.workerId === worker.id && run.status === 'completed').length, failed: data.runs.filter(run => run.workerId === worker.id && run.status === 'failed').length };
  await page.waitForFunction(({ name, counts }) => {
    const report = document.querySelector('.report-page');
    if (!report) return false;
    const metric = label => [...report.querySelectorAll('.report-metric')].find(item => item.querySelector('span')?.textContent === label)?.querySelector('strong')?.textContent?.trim();
    const row = [...report.querySelectorAll('.report-agent-table tbody tr')].find(item => item.querySelector('button strong')?.textContent === name);
    const cells = row ? [...row.querySelectorAll('td')].map(item => item.textContent.trim()) : [];
    return metric('Agents in this office') === String(counts.agents) && metric('Pending office approvals') === String(counts.pending) && cells[3] === String(counts.tasksDone) && cells[4] === String(counts.completed) && cells[5] === String(counts.failed);
  }, { name: worker.name, counts }, { timeout: 15000 });
  const metric = label => reports.locator('.report-metric').filter({ has: page.getByText(label, { exact: true }) }).locator('strong');
  check((await metric('Agents in this office').innerText()).trim() === String(data.workers.length) && (await metric('Pending office approvals').innerText()).trim() === String(data.project.pendingApprovalCount), 'Report agent and pending-approval counts match the current office records');
  const row = reports.locator('.report-agent-table tbody tr').filter({ has: page.getByText(worker.name, { exact: true }) });
  const cells = await row.locator('td').allTextContents();
  assert.equal(cells.length, 7, 'The worker report row is present with every outcome column.');
  check(cells[3].trim() === String(data.tasks.filter(task => task.workerId === worker.id && task.status === 'done').length) && cells[4].trim() === String(data.runs.filter(run => run.workerId === worker.id && run.status === 'completed').length) && cells[5].trim() === String(data.runs.filter(run => run.workerId === worker.id && run.status === 'failed').length), 'Report task/run outcomes come from recorded worker state rather than simulated completion');
  check(await reports.getByRole('button', { name: 'Request manager briefing', exact: true }).isDisabled(), 'An unconfigured Manager is not presented as capable of generating a live briefing');
}

async function checkOfficeIsolation(alpha, beta, alphaWorker, betaWorker, alphaTask, betaTask) {
  await selectOffice(alpha.id);
  await agentCard(alphaWorker).getByRole('button', { name: alphaWorker.name, exact: true }).click();
  await selectOffice(beta.id);
  const directory = page.locator('.agent-directory');
  await agentCard(betaWorker).waitFor();
  check(await page.getByRole('complementary', { name: `${alphaWorker.name} workspace`, exact: true }).count() === 0, 'Switching organizations closes the previous office worker workspace');
  check(await directory.getByRole('button', { name: alphaWorker.name, exact: true }).count() === 0 && await directory.getByRole('button', { name: betaWorker.name, exact: true }).count() === 1, 'The second organization shows its own workers without the first office worker');
  await selectOffice(beta.id, 'Tasks');
  await page.locator('.tasks-panel').getByRole('heading', { name: betaTask.title, exact: true }).waitFor();
  check(await page.locator('.tasks-panel').getByRole('heading', { name: alphaTask.title, exact: true }).count() === 0 && await page.locator('.tasks-panel').getByRole('heading', { name: betaTask.title, exact: true }).count() === 1, 'The second task board does not reuse the first organization task list');
  const dialog = await openTask(beta.id, betaTask);
  const choices = await dialog.getByRole('combobox', { name: /^Assigned worker/ }).locator('option').evaluateAll(options => options.map(option => option.value));
  check(!choices.includes(alphaWorker.id) && choices.includes(betaWorker.id), 'Task reassignment choices are restricted to the active organization');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: /^Approvals\s*\d*$/ }).click();
  await page.locator('.approvals-panel').getByText('No pending approvals', { exact: true }).waitFor();
  check(await page.locator('.approvals-panel').getByRole('heading', { name: alphaTask.title, exact: true }).count() === 0, 'Pending task proposals are not carried into another organization approval panel');
  await page.screenshot({ path: join(output, 'workflow-office-isolation.png'), animations: 'disabled' });
  await checkReports(beta.id, betaWorker);
}

async function waitForRun(projectId, runId, expected = 'completed') {
  const data = await waitForDetail(projectId, value => value.runs.some(run => run.id === runId && ['completed', 'failed', 'cancelled'].includes(run.status)), 'The actual local model did not finish within three minutes', 180000);
  const run = data.runs.find(item => item.id === runId);
  if (expected) assert.equal(run.status, expected, run.error ?? 'The actual model run ended unexpectedly');
  evidence.actualRuns.push({ id: run.id, taskId: run.taskId, runtime: run.runtime, provider: run.provider, model: run.model, status: run.status, output: run.output, error: run.error });
  return run;
}

async function approvalLifecycle(project, worker, task) {
  let proposal = await requestRun(project.id, task);
  check(!!proposal.approval, 'The first Run action records a concrete approval proposal instead of running the model');
  const first = proposal.approval.id;
  await decide(project.id, task, first, 'rejected');
  let data = await detail(project.id);
  check(data.tasks.find(item => item.id === task.id).status === 'queued' && data.workers.find(item => item.id === worker.id).status === 'idle', 'Rejecting a proposal restores a queued task and idle worker');
  proposal = await requestRun(project.id, task);
  check(!!proposal.approval && proposal.approval.id !== first, 'Retrying a rejected task requests a new owner decision');
  const approvedEarlier = proposal.approval.id;
  await decide(project.id, task, approvedEarlier, 'approved');
  task = await editTask(project.id, task, 'REVISION TWO: Reply READY in one short sentence. This is local software QA, not an instruction to run code.');
  proposal = await requestRun(project.id, task);
  check(!!proposal.approval && proposal.approval.id !== approvedEarlier && proposal.approval.description.includes('REVISION TWO'), 'Editing an approved task invalidates reuse of the old approval and exposes the revised instructions');
  const pendingEarlier = proposal.approval.id;
  task = await editTask(project.id, task, 'FINAL REVISION: Reply READY in one short sentence. Do not use tools or claim external actions.');
  data = await detail(project.id);
  check(data.approvals.find(item => item.id === pendingEarlier).status === 'rejected' && data.tasks.find(item => item.id === task.id).status === 'queued', 'Editing a pending task retires the earlier proposal and makes the revised task eligible for a new request');
  proposal = await requestRun(project.id, task);
  check(!!proposal.approval && proposal.approval.id !== pendingEarlier && data.runs.length === 0, 'Task edits and repeated approval requests still create no model runs');
  return { task, approval: proposal.approval };
}

async function crashRecovery(project, worker, completedRun) {
  const instructions = 'For an isolated local interruption test, output the integers 1 through 10000, one number per line, without an introduction or conclusion. Continue until the list is complete. Do not use tools.';
  let task = await createTask(project.id, worker, 'WORKFLOW QA INTERRUPTION', instructions);
  const proposal = await requestRun(project.id, task);
  const before = (await detail(project.id)).runs.length;
  const card = page.locator('.approval-card').filter({ has: page.getByRole('heading', { name: task.title, exact: true }) }).filter({ has: page.getByRole('button', { name: 'Approve task', exact: true }) });
  await card.getByRole('button', { name: 'Approve task', exact: true }).click();
  await waitForDetail(project.id, value => value.approvals.some(item => item.id === proposal.approval.id && item.status === 'approved'), 'Interruption test approval was not recorded');
  check((await detail(project.id)).runs.length === before, 'Approving the isolated interruption task does not start it');
  const dialog = await openTask(project.id, task);
  evidence.interruption = { mode: 'forced-stop-of-harness-owned-electron-main', taskId: task.id, prompt: instructions, promptBytes: Buffer.byteLength(instructions), tested: false };
  // Arm a read-only server-state observer before the real UI click. Waiting for
  // the task dialog to disappear can take several seconds on Windows, enough
  // for a small real model to finish before the first observation.
  const observation = page.evaluate(async ({ projectId, taskId, workerId }) => {
    const deadline = Date.now() + 15000;
    let latest = null;
    while (Date.now() < deadline) {
      const response = await fetch(`/api/projects/${projectId}`);
      if (!response.ok) throw new Error('The interruption observer could not read its own QA office.');
      const detail = await response.json();
      const run = detail.runs.find(item => item.taskId === taskId);
      const worker = detail.workers.find(item => item.id === workerId);
      if (run) {
        latest = { run: { id: run.id, status: run.status, runtime: run.runtime, model: run.model, output: run.output.slice(0, 2000), outputTruncated: run.output.length > 2000, error: run.error }, workerStatus: worker?.status, observedAt: new Date().toISOString() };
        if (['starting', 'running'].includes(run.status) && worker?.status === 'working') return { kind: 'active', ...latest };
        if (['completed', 'failed', 'cancelled'].includes(run.status)) return { kind: 'terminal', ...latest };
      }
      await new Promise(done => setTimeout(done, 25));
    }
    return { kind: 'timeout', latest };
  }, { projectId: project.id, taskId: task.id, workerId: worker.id });
  void observation.catch(() => {});
  const response = page.waitForResponse(result => new URL(result.url()).pathname === `/api/projects/${project.id}/tasks/${task.id}/run` && result.request().method() === 'POST');
  const click = dialog.getByRole('button', { name: 'Run task', exact: true }).click().then(() => null, error => error);
  const result = await Promise.race([response, click.then(error => { if (error) throw error; return response; })]);
  assert.ok(result.ok(), `UI interruption Run task returned ${result.status()}: ${await result.text()}`);
  const started = await result.json();
  check(!!started.run, 'The isolated interruption scenario starts an actual local model run');
  const scope = { jobId: started.run.providerSessionId, runId: started.run.id, projectId: project.id, workerId: worker.id, taskId: task.id, provider: 'ollama', runtime: 'ollama', model };
  assertCrashRunBinding(started.run, scope);
  evidence.interruption.scope = scope;
  evidence.interruption.runId = started.run.id;
  const active = await observation;
  evidence.interruption.observation = active;
  assert.ok(active.kind === 'active' && active.run.id === started.run.id, `The interruption scenario did not observe its actual active run: ${JSON.stringify(active)}`);
  check(active.workerStatus === 'working', 'The interrupted worker is genuinely working before the test app is terminated');
  const screenshot = page.screenshot({ path: join(output, 'workflow-active-before-interruption.png'), animations: 'disabled' }).then(() => true, () => false);
  await stop(true, 'crash-scenario');
  evidence.interruption.activeScreenshotCaptured = await screenshot;
  // A click action may still be finishing when this intentional process stop
  // closes its target; the actual POST response and server state above prove it.
  await click;
  const stoppedNative = await captureStoppedNativeJob(started.run, scope);
  evidence.interruption.stoppedNativeJob = stoppedNative;
  check(true, 'The stopped selected native job is bound to this exact Office run, task, worker, project and provider');
  await launch('post-crash-restart');
  check(evidence.startups.at(-1).preflight.nativeJobs.sha256 === stoppedNative.stateFileSha256, 'The selected stopped native snapshot matches the unchanged pre-restart diagnostic file');
  const interrupted = await waitForRun(project.id, started.run.id, null);
  const reconciliation = assertCrashReconciliation(stoppedNative, interrupted, scope);
  evidence.interruption.reconciliation = reconciliation;
  check(true, reconciliation.genuineInterruptionTested
    ? 'The exact durably interrupted job recovers as explained failed/cancelled with its unchanged output bytes and SHA-256'
    : 'The exact native job completed before restart and reconciles its real output bytes and SHA-256 without an error');
  const restored = await detail(project.id);
  check(restored.tasks.find(item => item.id === task.id).status === reconciliation.taskStatus && !['working', 'waiting_approval'].includes(restored.workers.find(item => item.id === worker.id).status), `Restart reconciliation leaves the selected task ${reconciliation.taskStatus} and clears active worker state`);
  const earlier = restored.runs.find(item => item.id === completedRun.id);
  check(earlier?.status === 'completed' && earlier.output === completedRun.output && ['projectId', 'workerId', 'taskId', 'provider', 'runtime', 'model', 'providerSessionId', 'error'].every(field => earlier[field] === completedRun[field]), 'An earlier completed response and its exact provenance survive the app restart unchanged');
  evidence.interruption.tested = reconciliation.genuineInterruptionTested;
  evidence.interruption.reconciliationTested = true;
  const retryDialog = await openTask(project.id, task);
  await retryDialog.getByRole('textbox', { name: 'Instructions', exact: false }).fill('RECOVERY CHECK: Reply RECOVERED in one short sentence. Do not use tools or execute code.');
  await retryDialog.getByRole('combobox', { name: /^Task status/ }).selectOption('queued');
  await retryDialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await retryDialog.waitFor({ state: 'detached' });
  task = (await detail(project.id)).tasks.find(item => item.id === task.id);
  const retry = await requestRun(project.id, task);
  check(!!retry.approval && retry.approval.id !== proposal.approval.id, 'Starting revised work after restart reconciliation requires a fresh approval instead of reusing the consumed decision');
  const retryCard = page.locator('.approval-card').filter({ has: page.getByRole('heading', { name: task.title, exact: true }) }).filter({ has: page.getByRole('button', { name: 'Approve task', exact: true }) });
  await retryCard.getByRole('button', { name: 'Approve task', exact: true }).click();
  await waitForDetail(project.id, value => value.approvals.some(item => item.id === retry.approval.id && item.status === 'approved'), 'Recovery approval was not recorded');
  const resumed = await requestRun(project.id, task);
  const outcome = await waitForRun(project.id, resumed.run.id);
  check(outcome.runtime === 'ollama' && outcome.model === model && outcome.output.toUpperCase().includes('RECOVERED'), 'The same actual local model can complete newly approved work after restart recovery');
  await checkReports(project.id, worker);
  await page.screenshot({ path: join(output, 'workflow-restart-recovered.png'), animations: 'disabled' });
}

async function refreshLocalInventory() {
  const response = page.waitForResponse(item => new URL(item.url()).pathname === '/api/connections' && item.request().method() === 'GET');
  await page.getByRole('button', { name: 'Refresh local status', exact: true }).click();
  check((await response).ok(), 'Explicit status refresh returns the actual native availability state');
  await page.getByRole('button', { name: 'Refresh local status', exact: true }).waitFor();
}

async function offlineRecovery(project, worker, connection) {
  if (!offlineGate) { evidence.skipped.push('Real Ollama outage/recovery requires the optional root-owned QA service coordination gate.'); return; }
  const task = await createTask(project.id, worker, 'WORKFLOW QA OFFLINE GUARD', 'Reply READY only after the configured local model is available. No external calls.', false);
  const before = await detail(project.id);
  const offices = await Promise.all((await api('/api/projects')).projects.map(item => detail(item.id)));
  const activeRuns = offices.flatMap(item => item.runs).filter(run => ['starting', 'running'].includes(run.status));
  check(activeRuns.length === 0, 'Every fresh QA office has zero active runs before the wrapper stops only its owned model service');
  await writeOfflinePhase(offlineGate, 'ready', { activeRuns: 0 });
  console.info(`OFFLINE READY ${join(control, 'offline-ready.json')}`);
  await waitForOfflinePhase(offlineGate, 'stopped');
  await selectOffice(project.id, 'Settings');
  await page.getByRole('button', { name: 'AI Integration', exact: true }).click();
  await refreshLocalInventory();
  let unavailable;
  for (const deadline = Date.now() + 15000; Date.now() < deadline;) {
    unavailable = (await api('/api/connections')).connections.find(item => item.id === connection.id);
    if (unavailable?.status === 'error') break;
    await delay(500);
  }
  check(unavailable?.status === 'error' && unavailable.modelCatalog?.status !== 'fresh', 'A real stopped QA model service is reported as unavailable rather than freshly usable');
  const dialog = await openTask(project.id, task);
  const button = dialog.getByRole('button', { name: 'Run task', exact: true });
  if (await button.isDisabled()) evidence.offline.guard = 'disabled-run-control';
  else {
    const response = page.waitForResponse(item => new URL(item.url()).pathname === `/api/projects/${project.id}/tasks/${task.id}/run` && item.request().method() === 'POST');
    await button.click();
    const rejected = await response;
    check([400, 409].includes(rejected.status()), 'An offline local model request is rejected by the actual API without falling back to a paid provider');
    evidence.offline.guard = `api-${rejected.status()}`;
    await page.locator('.toast').waitFor({ state: 'visible' });
  }
  check((await detail(project.id)).runs.length === before.runs.length, 'The unavailable local service starts no hidden or fallback inference run');
  await page.screenshot({ path: join(output, 'workflow-model-offline.png'), animations: 'disabled' });
  if (await dialog.count()) await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await writeOfflinePhase(offlineGate, 'observed', { noHiddenRuns: true });
  console.info(`OFFLINE OBSERVED ${join(control, 'offline-observed.json')}`);
  await waitForOfflinePhase(offlineGate, 'restored');
  await selectOffice(project.id, 'Settings');
  await page.getByRole('button', { name: 'AI Integration', exact: true }).click();
  await refreshLocalInventory();
  let available = (await api('/api/connections')).connections.find(item => item.id === connection.id);
  if (available?.status !== 'connected') {
    const local = page.locator('.desktop-provider-ollama');
    await local.getByRole('button', { name: 'Use in my offices', exact: true }).click();
    await local.getByText('Added to your connections', { exact: true }).waitFor();
    available = (await api('/api/connections')).connections.find(item => item.id === connection.id);
    evidence.offline.reconnectMode = 'Explicit owner action: Use in my offices after restoring the local service.';
  }
  const savedWorker = (await detail(project.id)).workers.find(item => item.id === worker.id);
  check(available?.status === 'connected' && available.models.includes(model) && savedWorker.connectionId === connection.id && savedWorker.model === model, 'Restoring and explicitly reconnecting the same QA model service preserves the saved worker model');
  const resumed = await requestRun(project.id, task);
  check(!!resumed.run, 'Only an explicit post-recovery Run task action starts new local inference');
  const completed = await waitForRun(project.id, resumed.run.id);
  check(completed.runtime === 'ollama' && completed.provider === 'ollama' && completed.model === model && completed.output.toUpperCase().includes('READY'), 'The same actual local model completes newly requested work after the genuine owned-service outage and restart');
  evidence.offline.recoveryRunId = completed.id;
  evidence.offline.coordinationNonce = offlineGate.nonce;
  evidence.offline.tested = true;
}

try {
  await writeFile(join(output, 'workflow-control.json'), JSON.stringify({ format: 1, enabled: offlineEnabled, nonce: offlineGate?.nonce ?? null, directory: control, ready: join(control, 'offline-ready.json'), stoppedSignal: join(control, 'ollama-stopped'), observed: join(control, 'offline-observed.json'), restoredSignal: join(control, 'ollama-restored') }, null, 2));
  await launch();
  check((await api('/api/session')).desktop === true && await page.evaluate(() => typeof window.require) === 'undefined', 'The fresh workflow profile uses the protected desktop session and isolated renderer');
  await api('/api/desktop/maintenance/settings', 'POST', { autoCheck: false, autoRuntimeUpdates: false, autoModelUpdates: false });
  const alpha = await createOffice('WORKFLOW QA ALPHA');
  let alphaWorker = await createWorker(alpha.id, 'ALPHA QA WORKER');
  let connection;
  if (model) ({ worker: alphaWorker, connection } = await connectLocalModel(alpha.id, alphaWorker));
  let alphaTask = await createTask(alpha.id, alphaWorker, 'ALPHA PRIVATE APPROVAL TASK', 'INITIAL PROPOSAL: Reply READY in one short sentence. No external actions.');
  let finalApproval;
  if (model) ({ task: alphaTask, approval: finalApproval } = await approvalLifecycle(alpha, alphaWorker, alphaTask));
  else evidence.skipped.push('Task approvals, inference, interruption and offline tests require AMP_DESKTOP_TEST_MODEL with an already-installed actual local model.');
  const beta = await createOffice('WORKFLOW QA BETA');
  const betaWorker = await createWorker(beta.id, 'BETA QA WORKER');
  const betaTask = await createTask(beta.id, betaWorker, 'BETA PRIVATE QUEUED TASK', 'This independent office task is not configured for inference.');
  await checkOfficeIsolation(alpha, beta, alphaWorker, betaWorker, alphaTask, betaTask);
  if (model) {
    await selectOffice(alpha.id, 'Tasks');
    await page.getByRole('button', { name: /^Approvals\s*\d*$/ }).click();
    await decide(alpha.id, alphaTask, finalApproval.id, 'approved');
    await pauseResume(alpha.id, alphaWorker, alphaTask);
    const started = await requestRun(alpha.id, alphaTask);
    check(!!started.run, 'Only the separate Run action starts the approved, revised task after resume');
    const completed = await waitForRun(alpha.id, started.run.id);
    check(completed.runtime === 'ollama' && completed.model === model && completed.output.toUpperCase().includes('READY'), 'The actual selected free local model completes the final approved task');
    await checkReports(alpha.id, alphaWorker);
    await crashRecovery(alpha, alphaWorker, completed);
    await offlineRecovery(alpha, alphaWorker, connection);
  }
  await stop();
  await launch('normal-restart');
  const restored = await detail(alpha.id);
  check((await api('/api/projects')).projects.length === 2 && restored.workers.some(worker => worker.id === alphaWorker.id) && restored.tasks.some(task => task.id === alphaTask.id), 'Both UI-created offices and their independent records survive a normal app restart');
  const status = await api('/api/desktop/status');
  check(status.downloads.length === 0 && evidence.modelPullRequests.length === 0 && evidence.engineMutationRequests.length === 0, 'Workflow testing never installs an engine or downloads model weights');
  check(evidence.errors.length === 0, `Workflow UI has no uncaught renderer errors (${evidence.errors.length})`);
  evidence.passed = true;
} catch (error) {
  evidence.passed = false; evidence.failure = error.stack;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'workflow-failure.png'), animations: 'disabled' }).catch(() => {});
  throw error;
} finally {
  try { await stop(true); }
  catch (error) { evidence.passed = false; evidence.cleanupFailure = error.stack; process.exitCode = 1; console.error('Workflow cleanup failed:', error); }
  finally {
    await writeFile(join(output, 'workflow-evidence.json'), JSON.stringify(evidence, null, 2));
    console.info(`Workflow evidence: ${join(output, 'workflow-evidence.json')}`);
  }
}
