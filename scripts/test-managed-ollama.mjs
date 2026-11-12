import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { createReadStream, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';

// Opt-in native Windows acceptance: this downloads the official runtime ZIP,
// never a model. A new scratch directory keeps user installations out of scope.
if (process.env.AMP_DESKTOP_TEST_MANAGED_DOWNLOAD !== '1') {
  throw new Error('Set AMP_DESKTOP_TEST_MANAGED_DOWNLOAD=1 to authorize this large runtime-only QA download.');
}
if (process.platform !== 'win32') throw new Error('This acceptance script verifies the actual Windows portable runtime.');

const { createManagedOllama } = await import('../apps/desktop/src/managed-ollama.ts');
const output = process.env.AMP_DESKTOP_TEST_MANAGED_OUTPUT ? resolve(process.env.AMP_DESKTOP_TEST_MANAGED_OUTPUT) : await mkdtemp(join(tmpdir(), 'agent-office-managed-qa-'));
await mkdir(output, { recursive: true });
const scratch = await mkdtemp(join(output, 'runtime-'));
const directory = join(scratch, "managed engine's data");
const retainRuntime = process.env.AMP_DESKTOP_TEST_MANAGED_RETAIN_RUNTIME === '1';
const runtimeLocationFile = join(output, 'runtime-location.json');
// Private runner-local handoff only; never include this file, runtime directories,
// profiles or model stores in the public/sanitized acceptance evidence upload.
if (retainRuntime) {
  assert.ok(process.env.RUNNER_TEMP, 'Retaining the verified runtime requires private RUNNER_TEMP QA storage.');
  const location = relative(await realpath(process.env.RUNNER_TEMP), await realpath(output));
  assert.ok(location && !location.startsWith('..') && !isAbsolute(location), 'Retained runtime metadata must remain inside private RUNNER_TEMP QA output.');
  await rm(runtimeLocationFile, { force: true });
}
const evidence = {
  mode: 'real-windows-managed-ollama-qa', sourceCommit: process.env.GITHUB_SHA ?? null,
  platform: process.platform, arch: process.arch, assertions: [], modelWeightDownloads: 0,
  nativeProviderLoginTested: false, paidInferenceTested: false, states: [], signatureVerifications: [],
};
const check = (condition, message) => { assert.ok(condition, message); evidence.assertions.push(message); console.info(`PASS ${message}`); };
const localRequests = [], publicRequests = [], spawned = [];
let release, engine, external;
const execFileAsync = promisify(execFile);
const pause = milliseconds => new Promise(done => setTimeout(done, milliseconds));

function windowsEnvironment(extra = {}) {
  const result = {};
  for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'COMSPEC', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'HOMEDRIVE', 'HOMEPATH', 'TEMP', 'TMP']) {
    if (process.env[key] !== undefined) result[key] = process.env[key];
  }
  return { ...result, ...extra };
}
async function observedFetch(input, options) {
  const url = new URL(String(input));
  if (url.hostname === '127.0.0.1') {
    localRequests.push({ path: url.pathname, method: options?.method ?? 'GET' });
    if (url.pathname === '/api/pull') evidence.modelWeightDownloads++;
  } else publicRequests.push({ host: url.hostname, path: url.pathname });
  const response = await fetch(input, options);
  if (url.hostname === 'api.github.com' && url.pathname === '/repos/ollama/ollama/releases/latest' && response.ok) release = await response.clone().json();
  return response;
}
function controller(fetcher = observedFetch) {
  return createManagedOllama({
    directory, platform: process.platform, arch: process.arch, isIdle: () => true, fetcher,
    onSpawn(info) { spawned.push(info); },
    onSignatureVerification(result) {
      const diagnostic = { verified: result.verified === true };
      for (const key of ['status', 'subject', 'organization', 'thumbprint', 'statusMessage']) {
        if (typeof result[key] === 'string') diagnostic[key] = result[key].slice(0, 2048);
      }
      evidence.signatureVerifications.push(diagnostic);
      console.info(`Public Authenticode diagnostic: ${JSON.stringify(diagnostic)}`);
      // Persist before failed candidate cleanup, without raw logs or certificate bytes.
      try { writeFileSync(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2)); }
      catch { console.info('The intermediate QA evidence snapshot could not be saved.'); }
    },
  });
}
async function waitForReady(timeout = 11 * 60_000) {
  const end = Date.now() + timeout;
  let lastProgress = 0;
  while (Date.now() < end) {
    const status = engine.status();
    if (evidence.states.at(-1) !== status.status) evidence.states.push(status.status);
    if (status.status === 'failed') throw new Error(status.message);
    if (status.status === 'ready') return status;
    if (Date.now() - lastProgress > 10_000) {
      console.info(`Managed runtime: ${status.status}; ${status.completedBytes ?? 0}/${status.downloadBytes ?? 0} bytes`);
      lastProgress = Date.now();
    }
    await pause(250);
  }
  throw new Error('The real managed runtime did not become ready before its QA deadline.');
}
async function jsonAt(baseUrl, path) {
  const response = await fetch(new URL(path, baseUrl), { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200, `${path} must return HTTP 200`);
  return response.json();
}
async function unusedPort() {
  const listener = createServer();
  await new Promise((ready, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', ready); });
  const port = listener.address().port;
  await new Promise((done, reject) => listener.close(error => error ? reject(error) : done()));
  return port;
}
async function startIndependentRuntime(executable) {
  const port = await unusedPort(), baseUrl = `http://127.0.0.1:${port}`;
  const models = join(scratch, 'independent-models');
  await mkdir(models, { recursive: true });
  external = spawn(executable, ['serve'], {
    windowsHide: true, shell: false, stdio: 'ignore',
    env: windowsEnvironment({ OLLAMA_HOST: `127.0.0.1:${port}`, OLLAMA_MODELS: models, OLLAMA_NO_CLOUD: '1', OLLAMA_CONTEXT_LENGTH: '8192', OLLAMA_MAX_LOADED_MODELS: '1', OLLAMA_NUM_PARALLEL: '1' }),
  });
  let failure;
  external.once('error', error => { failure = error; });
  const end = Date.now() + 30_000;
  while (Date.now() < end) {
    if (failure) throw failure;
    if (external.exitCode !== null) throw new Error('The independent QA Ollama process stopped before its health check.');
    try { await jsonAt(baseUrl, '/api/version'); return baseUrl; } catch { await pause(250); }
  }
  throw new Error('The independent native QA runtime did not become healthy.');
}
async function stopIndependentRuntime() {
  if (!external || external.exitCode !== null) return;
  const processToStop = external;
  const exited = new Promise(done => processToStop.once('exit', done));
  processToStop.kill();
  await Promise.race([exited, pause(3000)]);
}

try {
  engine = controller();
  await engine.initialize();
  check(engine.status().supported && engine.status().mode === 'external' && !engine.baseUrl(), 'A fresh profile does not claim that a managed engine is installed or running');
  check(publicRequests.length === 0 && localRequests.every(request => request.method === 'GET'), 'Opening the engine controller does not automatically download a runtime or model');
  await engine.check();
  assert.ok(release && !release.draft && !release.prerelease, 'The official release API returned a stable release');
  const assetName = process.arch === 'arm64' ? 'ollama-windows-arm64.zip' : 'ollama-windows-amd64.zip';
  const asset = release.assets.find(item => item.name === assetName);
  assert.ok(asset && /^sha256:[a-f0-9]{64}$/.test(asset.digest) && asset.size > 0, 'The selected official ZIP has a SHA-256 digest and a declared size');
  evidence.release = { tag: release.tag_name, asset: asset.name, bytes: asset.size, sha256: asset.digest.slice(7) };
  check(engine.status().latestVersion === release.tag_name.replace(/^v/, ''), 'The available stable version comes from the actual official release metadata');
  await engine.install();
  const ready = await waitForReady();
  const baseUrl = engine.baseUrl(), address = new URL(baseUrl);
  check(address.protocol === 'http:' && address.hostname === '127.0.0.1' && address.port && address.port !== '11434', 'The managed server listens on a private loopback port separate from shared Ollama');
  const observed = spawned.at(-1);
  assert.ok(observed && observed.pid > 0 && isAbsolute(observed.executable), 'The real managed native process was observed');
  check(observed.baseUrl === baseUrl && observed.environment.OLLAMA_NO_CLOUD === '1' && observed.environment.OLLAMA_CONTEXT_LENGTH === '8192', 'The actual native process receives cloud-disabled and 8192-context settings');
  const relativeModels = relative(directory, observed.modelsDirectory);
  check(relativeModels && !relativeModels.startsWith('..') && !isAbsolute(relativeModels), 'Managed model storage belongs to the isolated app-owned directory');
  // The production verifier already performed the real Windows trust operation
  // before activation. Reuse its captured public certificate result, then bind
  // that verified receipt to an independent hash of the installed bytes below.
  const signature = evidence.signatureVerifications.findLast(result => result.verified && result.status === 'Valid');
  check(signature?.verified === true && /(^|,\s*)O=Ollama Inc\.(,|$)/.test(signature.subject ?? ''), 'The actual production verifier accepted a valid Ollama Inc. Authenticode signature before native activation');
  evidence.nativeSignature = { ...signature, source: 'actual-production-Authenticode-verification' };
  const activation = JSON.parse(await readFile(join(directory, 'active.json'), 'utf8'));
  const executableHash = createHash('sha256');
  for await (const chunk of createReadStream(observed.executable)) executableHash.update(chunk);
  const executableSha256 = executableHash.digest('hex');
  check(activation.current.signatureVerified === true && activation.current.archiveSha256 === evidence.release.sha256 && activation.current.executableSha256 === executableSha256, 'Activation records its verified signature, official archive checksum and an independently matching installed executable hash');
  evidence.executableSha256 = executableSha256;
  const version = await jsonAt(baseUrl, '/api/version');
  check(version.version === ready.installedVersion && ready.installedVersion === ready.latestVersion, 'The running native API reports the verified installed stable version');
  check((await jsonAt(baseUrl, '/api/tags')).models.length === 0 && evidence.modelWeightDownloads === 0, 'Runtime preparation installs no model weights and performs no model pulls');
  const { stdout } = await execFileAsync(observed.executable, ['--version'], { env: windowsEnvironment(observed.environment), windowsHide: true, timeout: 20000, maxBuffer: 65536 });
  check(stdout.includes(ready.installedVersion), 'The installed portable executable answers its real native version command');
  evidence.version = ready.installedVersion;
  const marker = join(observed.modelsDirectory, 'qa-preserved-model-store.txt');
  await writeFile(marker, 'QA-owned model-store preservation marker. No model weights.');
  const independentUrl = await startIndependentRuntime(observed.executable);
  check(independentUrl !== baseUrl, 'A second actual Ollama process can run independently beside the managed instance');
  await engine.dispose();
  check((await jsonAt(independentUrl, '/api/version')).version === ready.installedVersion && external.exitCode === null, 'Stopping the managed runtime leaves an independent Ollama process alive');
  let offlineRemoteRequests = 0;
  engine = controller(async (input, options) => {
    if (new URL(String(input)).hostname !== '127.0.0.1') { offlineRemoteRequests++; throw new Error('Public network is disabled for the offline restart test.'); }
    return observedFetch(input, options);
  });
  await engine.initialize();
  const restarted = await waitForReady(60_000);
  check(offlineRemoteRequests === 0 && restarted.installedVersion === ready.installedVersion && (await jsonAt(engine.baseUrl(), '/api/version')).version === ready.installedVersion, 'A new controller restarts the activated native runtime without fetching public update metadata or downloads');
  evidence.restartControllerPublicFetchRequests = offlineRemoteRequests;
  evidence.osNetworkIsolationTested = false;
  check(await readFile(marker, 'utf8') === 'QA-owned model-store preservation marker. No model weights.', 'A full managed runtime restart preserves the separate model store');
  check((await readdir(observed.modelsDirectory)).includes('qa-preserved-model-store.txt') && (await jsonAt(engine.baseUrl(), '/api/tags')).models.length === 0, 'Preservation evidence uses a QA marker rather than downloading or claiming model weights');
  await engine.dispose();
  check((await jsonAt(independentUrl, '/api/version')).version === ready.installedVersion && external.exitCode === null, 'Managed restart and disposal do not kill another native Ollama process');
  check(evidence.modelWeightDownloads === 0 && !localRequests.some(request => ['/api/pull', '/api/delete', '/api/chat', '/api/generate'].includes(request.path)), 'The acceptance flow never downloads weights, deletes models or performs inference');
  if (retainRuntime) {
    await writeFile(runtimeLocationFile, JSON.stringify({
      format: 1, purpose: 'subsequent-private-windows-local-qa', platform: process.platform, arch: process.arch,
      sourceCommit: evidence.sourceCommit, outputDirectory: output, scratchDirectory: scratch, managedDirectory: directory,
      executable: observed.executable, activationReceipt: join(directory, 'active.json'),
      version: evidence.version, executableSha256, archiveSha256: evidence.release.sha256,
      signatureVerified: true, signatureVerificationSource: 'actual-production-Authenticode-verification',
    }, null, 2), { mode: 0o600 });
  }
  evidence.runtimeRetainedForAdditionalQa = retainRuntime;
  evidence.passed = true;
} catch (error) {
  evidence.passed = false; evidence.failure = error instanceof Error ? error.stack : String(error);
  throw error;
} finally {
  await engine?.dispose().catch(() => {});
  await stopIndependentRuntime();
  evidence.observedNativeProcesses = spawned.length;
  evidence.finalEngine = engine?.status();
  await writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
  if (!retainRuntime || !evidence.passed) await rm(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 1000 }).catch(() => {});
  console.info(`Managed Ollama QA evidence: ${join(output, 'evidence.json')}`);
}
