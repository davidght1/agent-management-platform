import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

// QA-only file handshake. It contains no service path/PID to execute or trust.
const phases = ['ready', 'stopped', 'observed', 'restored'];
const files = { ready: 'offline-ready.json', stopped: 'ollama-stopped', observed: 'offline-observed.json', restored: 'ollama-restored' };
const inside = (parent, child) => { const path = relative(parent, child); return !!path && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path); };
const same = (first, second) => process.platform === 'win32' ? resolve(first).toLowerCase() === resolve(second).toLowerCase() : resolve(first) === resolve(second);
export async function validateOfflineGate(output, directory, nonce) {
  assert.match(nonce ?? '', /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i, 'A fresh QA-only gate nonce is required.');
  const canonicalOutput = await realpath(output), info = await lstat(directory), canonical = await realpath(directory);
  assert.ok(info.isDirectory() && !info.isSymbolicLink() && inside(canonicalOutput, canonical) && same(directory, canonical), 'The gate must be an ordinary fresh directory inside its exact QA suite output.');
  return Object.freeze({ output: canonicalOutput, directory: canonical, nonce });
}
export async function createOfflineGate(output) {
  await mkdir(output, { recursive: true });
  const directory = await mkdtemp(join(await realpath(output), 'control-'));
  return validateOfflineGate(output, directory, randomUUID());
}
export async function createWorkflowControls(output, gate) {
  const canonicalOutput = await realpath(output);
  if (gate) await validateOfflineGate(canonicalOutput, gate.directory, gate.nonce);
  const startupDirectory = await mkdtemp(join(canonicalOutput, 'startup-control-'));
  const phasePath = phase => gate ? join(gate.directory, files[phase]) : null;
  return Object.freeze({
    startupDirectory,
    startupObserverStopPath(ordinal) { assert.ok(Number.isSafeInteger(ordinal) && ordinal > 0 && ordinal <= 1000, 'A bounded QA startup ordinal is required.'); return join(startupDirectory, `startup-${ordinal}-observer-stop`); },
    descriptor: Object.freeze({ format: 1, enabled: !!gate, nonce: gate?.nonce ?? null, directory: gate?.directory ?? null, startupControlDirectory: startupDirectory, ready: phasePath('ready'), stoppedSignal: phasePath('stopped'), observed: phasePath('observed'), restoredSignal: phasePath('restored') }),
  });
}
async function prefix(gate) {
  await validateOfflineGate(gate.output, gate.directory, gate.nonce);
  const entries = await readdir(gate.directory);
  assert.ok(entries.length <= 4 && entries.every(name => Object.values(files).includes(name)), 'Unexpected or stale QA gate file.');
  let count = 0; const receipts = [];
  for (const phase of phases) {
    if (!entries.includes(files[phase])) { receipts.push(undefined); continue; }
    assert.equal(count, phases.indexOf(phase), 'The QA outage phases arrived out of order.');
    const file = join(gate.directory, files[phase]), info = await lstat(file);
    assert.ok(info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && info.size > 0 && info.size <= 4096 && same(await realpath(file), file), 'QA gate receipts must be bounded ordinary files at their exact path.');
    const receipt = JSON.parse(await readFile(file, 'utf8'));
    assert.ok(receipt.format === 1 && receipt.nonce === gate.nonce && receipt.phase === phase && receipt[phase] === true, 'The QA gate receipt has the wrong nonce, phase or outcome.');
    receipts.push(receipt); count++;
  }
  return { count, receipts };
}
export async function writeOfflinePhase(gate, phase, detail = {}) {
  const index = phases.indexOf(phase); assert.ok(index >= 0, 'Unknown QA outage phase.');
  assert.equal((await prefix(gate)).count, index, 'A QA phase cannot be repeated, skipped or overwritten.');
  const content = JSON.stringify({ ...detail, format: 1, nonce: gate.nonce, phase, [phase]: true, createdAt: new Date().toISOString() });
  assert.ok(Buffer.byteLength(content) <= 4096, 'QA gate receipts must remain bounded.');
  const temporary = join(dirname(gate.directory), `.${basename(gate.directory)}-${phase}-${gate.nonce}.tmp`);
  try { await writeFile(temporary, content, { flag: 'wx', mode: 0o600 }); await rename(temporary, join(gate.directory, files[phase])); }
  finally { await rm(temporary, { force: true }); }
}
export async function readOfflinePhase(gate, phase) {
  const index = phases.indexOf(phase); assert.ok(index >= 0, 'Unknown QA outage phase.');
  const state = await prefix(gate);
  assert.ok(state.count === index || state.count === index + 1, 'The QA outage phase was stale or requested out of order.');
  return state.receipts[index];
}
export async function waitForOfflinePhase(gate, phase, { timeoutMs = 120_000, signal, active = () => true, pollMs = 100 } = {}) {
  assert.ok(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 12 * 60_000 && Number.isSafeInteger(pollMs) && pollMs > 0 && pollMs <= 1000, 'QA phase waits must have a finite bounded deadline.');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    assert.ok(!signal?.aborted && active(), 'The owning QA suite stopped before its outage phase finished.');
    const receipt = await readOfflinePhase(gate, phase);
    assert.ok(!signal?.aborted && active(), 'The owning QA suite stopped before its outage phase finished.');
    if (receipt) return receipt;
    await new Promise(resolveWait => { const timer = setTimeout(done, Math.min(pollMs, deadline - Date.now())); function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolveWait(); } signal?.addEventListener('abort', done, { once: true }); });
  }
  throw new Error(`The dedicated QA coordinator did not complete ${phase} within its bounded deadline.`);
}
