import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// Actual isolated Electron renderers; no model, account, owner profile or network
// connection is required. Linux uses an existing task-selected display.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = process.env.AMP_BROWSER_CHECK_OUTPUT ? resolve(process.env.AMP_BROWSER_CHECK_OUTPUT) : await mkdtemp(join(tmpdir(), 'office-browser-check-'));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(output, 'profile-'));
const sourceSHA256 = createHash('sha256').update(await readFile(join(root, 'apps/desktop/src/browser-check.ts'))).digest('hex');
await build({ entryPoints: [join(root, 'apps/desktop/src/browser-check.ts')], outfile: join(output, 'browser-check.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron'] });
const harness = `
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { createServer: createTcpServer } = require('node:net');
const { createSocket } = require('node:dgram');
const { networkInterfaces } = require('node:os');
const { writeFileSync } = require('node:fs');
const { app, BrowserWindow } = require('electron');
const { runBrowserCheck } = require('./browser-check.cjs');
app.setPath('userData', ${JSON.stringify(profile)});
app.on('window-all-closed', () => {});
const evidence = { kind: 'actual-isolated-electron-browser-check', sourceSHA256: ${JSON.stringify(sourceSHA256)}, nativeLoginTested: false, modelInferenceTested: false, assertions: [], checks: [] };
let target, udp, tcp, received = 0, udpPackets = 0, tcpConnections = 0;
const check = (value, message) => { assert.ok(value, message); evidence.assertions.push(message); };
const document = body => '<!doctype html><html><head><title>Authored browser check fixture</title></head><body>' + body + '</body></html>';
const run = async (name, html, checks = [], signal = new AbortController().signal) => {
  const result = await runBrowserCheck({ html, checks, signal });
  evidence.checks.push({ name, ...result });
  check(BrowserWindow.getAllWindows().length === 0, name + ': owned checker window was destroyed');
  return result;
};
app.whenReady().then(async () => {
  target = createServer((_request, response) => { received++; response.end('unexpected request'); });
  await new Promise(done => target.listen(0, '127.0.0.1', done));
  // Chromium on Windows can exclude UDP loopback ICE targets even in the
  // unconstrained control. Use only an IPv4 assigned to this test machine's
  // private interface; the destination remains our own bound UDP listener.
  const privateV4 = value => /^10\\./.test(value) || /^192\\.168\\./.test(value) || /^172\\.(?:1[6-9]|2[0-9]|3[01])\\./.test(value);
  const interfaces = Object.entries(networkInterfaces()).flatMap(([name, values]) => (values || []).filter(value => value.family === 'IPv4' && !value.internal && privateV4(value.address)).map(value => ({name,address:value.address})));
  interfaces.sort((a,b) => Number(/virtual|vethernet|docker|bridge|loopback|vbox|vmware/i.test(a.name)) - Number(/virtual|vethernet|docker|bridge|loopback|vbox|vmware/i.test(b.name)));
  const udpHost = process.platform === 'win32' ? interfaces[0]?.address : '127.0.0.1';
  assert.ok(udpHost, 'A machine-owned private IPv4 interface is required for the Windows UDP positive control.');
  udp = createSocket('udp4'); udp.on('message', () => udpPackets++);
  await new Promise(done => udp.bind(0, udpHost, done));
  tcp = createTcpServer(socket => { tcpConnections++; socket.destroy(); });
  await new Promise(done => tcp.listen(0, '127.0.0.1', done));
  const endpoint = 'http://127.0.0.1:' + target.address().port + '/never-read';
  const interactive = document('<label for="task">Task</label><input id="task"><button id="add">Add</button><output id="status">Empty</output><script>document.querySelector("#add").onclick = () => { const value = document.querySelector("#task").value; localStorage.setItem("task", value); document.querySelector("#status").textContent = localStorage.getItem("task"); };</script>');
  const positive = await run('interactive HTML', interactive, [{ action: 'fill', selector: '#task', value: 'Build checked app' }, { action: 'click', selector: '#add' }, { action: 'assert_value', selector: '#task', value: 'Build checked app' }, { action: 'assert_text', selector: '#status', text: 'Build checked app' }]);
  check(positive.passed, 'Actual HTML fill/click/assert steps and bounded localStorage work');
  check(positive.checks.some(item => item.name === 'Check-only storage'), 'Evidence distinguishes ephemeral check storage from persistence');
  const mismatch = await run('failed assertion', interactive, [{ action: 'assert_text', selector: '#status', text: 'Invented completion' }]);
  check(!mismatch.passed, 'A false UI assertion fails actual verification');
  const runtimeError = await run('JavaScript runtime error', document('<h1>Broken</h1><script>throw new Error("authored failure")</script>'));
  check(!runtimeError.passed && runtimeError.checks.some(item => item.name === 'Renderer errors' && !item.passed), 'Actual JavaScript exceptions fail verification');
  const network = await run('network and file isolation', document('<h1>Isolated</h1><script>fetch(' + JSON.stringify(endpoint) + ').catch(() => {}); fetch("file:///etc/passwd").catch(() => {});</script>'));
  check(!network.passed, 'Network-blocked source remains a failed check with actual renderer errors');
  check(received === 0, 'Generated HTML sent zero requests to the protected loopback target');
  const rtc = document('<h1>RTC transport check</h1><script>const frame=document.createElement("iframe");document.body.append(frame);for(const context of [window,frame.contentWindow]){for(const iceServers of [[{urls:"stun:' + udpHost + ':' + udp.address().port + '"}],[{urls:"turn:127.0.0.1:' + tcp.address().port + '?transport=tcp",username:"authored",credential:"fixture-only"}]]){try{const peer=new context.RTCPeerConnection({iceServers,iceTransportPolicy:iceServers[0].urls.startsWith("turn:")?"relay":"all"});peer.createDataChannel("authored");peer.createOffer().then(offer=>peer.setLocalDescription(offer)).catch(()=>{});}catch{}}}</script>');
  // Positive control: the same harmless source reaches only our own listeners
  // in a separate unconstrained, sandboxed, credential-free renderer.
  const control = new BrowserWindow({show:false,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,partition:'rtc-control-'+Date.now()}});
  try { await control.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(rtc)); await new Promise(done=>setTimeout(done,1200)); }
  finally { control.destroy(); }
  evidence.rtcPositiveControl = {udpPackets,tcpConnections,udpTarget:process.platform === 'win32'?'owned-private-interface':'owned-loopback',tcpTarget:'owned-loopback'};
  check(udpPackets > 0 && tcpConnections > 0, 'Positive control actually reaches owned UDP STUN and TCP TURN listeners');
  udpPackets = 0; tcpConnections = 0;
  await run('WebRTC transport isolation', rtc);
  check(udpPackets === 0 && tcpConnections === 0, 'Restricted main/iframe WebRTC sent zero UDP STUN packets or TCP TURN connections');
  const sandbox = await run('native and popup isolation', document('<output id="state"></output><script>let cookie; try { cookie = document.cookie; } catch { cookie = "unavailable"; } document.querySelector("#state").textContent = [typeof process, typeof require, cookie === "" || cookie === "unavailable", window.open("https://example.invalid") === null].join("|");</script>'), [{ action: 'assert_text', selector: '#state', text: 'undefined|undefined|true|true' }]);
  check(sandbox.passed, 'Generated HTML has no Node, require, Office cookies or allowed popup');
  const freshStorage = await run('storage isolation', document('<output id="state"></output><script>document.querySelector("#state").textContent = String(localStorage.getItem("task"));</script>'), [{ action: 'assert_text', selector: '#state', text: 'null' }]);
  check(freshStorage.passed, 'A new check cannot read a previous check storage value');
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 100);
  const cancelled = await run('active cancellation', document('<h1>Waiting</h1><script>while (true) {}</script>'), [], controller.signal);
  check(!cancelled.passed && cancelled.checks.some(item => /cancelled|renderer stopped/.test(item.message || '')), 'Cancelling an active unresponsive renderer ends its check');
  const start = Date.now();
  const timed = await run('hard renderer deadline', document('<h1>Never completes</h1><script>while (true) {}</script>'));
  check(!timed.passed && Date.now() - start < 15000, 'An unresponsive generated script cannot exceed the native check deadline');
  check(received === 0, 'No checker issued a loopback HTTP request');
  await new Promise(done => target.close(done));
  await new Promise(done => udp.close(done));
  await new Promise(done => tcp.close(done));
  writeFileSync(${JSON.stringify(join(output, 'evidence.json'))}, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify({ assertions: evidence.assertions.length, actualRendererCases: evidence.checks.length, allPassed: true }));
  app.exit(0);
}).catch(async error => {
  evidence.error = error.message;
  for (const window of BrowserWindow.getAllWindows()) window.destroy();
  if (target) target.close();
  if (udp) udp.close();
  if (tcp) tcp.close();
  writeFileSync(${JSON.stringify(join(output, 'evidence.json'))}, JSON.stringify(evidence, null, 2));
  console.error(error.message);
  app.exit(1);
});
`;
await writeFile(join(output, 'harness.cjs'), harness);
const executable = process.env.AMP_BROWSER_CHECK_EXECUTABLE ?? createRequire(import.meta.url)('electron');
const child = spawn(executable, [join(output, 'harness.cjs')], { env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log += chunk.toString(); if (log.length > 100_000) log = log.slice(-100_000); });
const watchdog = setTimeout(() => child.kill(), 45_000);
const code = await new Promise((done, reject) => { child.once('error', reject); child.once('exit', done); });
clearTimeout(watchdog);
await writeFile(join(output, 'electron.log'), log);
assert.equal(code, 0, 'Actual Electron browser checks failed; inspect ' + join(output, 'electron.log'));
const evidence = JSON.parse(await readFile(join(output, 'evidence.json'), 'utf8'));
assert.equal(evidence.error, undefined);
console.log(JSON.stringify({ output, assertions: evidence.assertions.length, actualRendererCases: evidence.checks.length }));
