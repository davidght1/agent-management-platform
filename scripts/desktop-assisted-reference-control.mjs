import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, readFile, realpath, rename, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Local controller only. Full tool replies (including raw lease proofs) are saved
// privately; console output contains only status, a file path and its digest.
const MODE = 'controlled-foreground-reference';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index], value = process.argv[index + 1];
  assert.ok(['--session', '--tool', '--input', '--output', '--operation'].includes(key) && value && !args.has(key), 'Use --session PATH with --tool NAME --input PRIVATE_JSON, or --operation status|shutdown.');
  args.set(key, value);
}
process.umask(0o077);
const inside = (base, path) => { const part = relative(base, path); return part === '' || !isAbsolute(part) && part !== '..' && !part.startsWith('../'); };
const sessionPath = resolve(args.get('--session') ?? '');
const sessionStat = await lstat(sessionPath);
assert.ok(sessionStat.isFile() && !sessionStat.isSymbolicLink() && sessionStat.mode % 0o1000 === 0o600, 'Use a private regular session file.');
assert.ok(!inside(root, await realpath(sessionPath)), 'Session capabilities must remain outside the repository.');
const session = JSON.parse(await readFile(sessionPath, 'utf8'));
assert.equal(session.mode, MODE); assert.equal(session.running, true, 'The reference host is stopped.');
const origin = new URL(session.origin);
assert.ok(origin.protocol === 'http:' && origin.hostname === '127.0.0.1' && origin.port && origin.pathname === '/' && !origin.username && !origin.password && !origin.search && !origin.hash, 'The reference host must use an exact loopback origin.');
assert.match(session.sessionToken, /^[a-f0-9]{64}$/);
assert.equal(session.cookieName, 'amp_desktop_session');
const profile = await realpath(session.profile);
assert.ok(inside(profile, await realpath(sessionPath)) && !inside(root, profile), 'The session must belong to its isolated profile.');
const operation = args.get('--operation') ?? 'tool';
assert.ok(['tool', 'status', 'shutdown'].includes(operation));
let method = 'GET', path = '/api/qa-assisted', body;
if (operation === 'shutdown') { method = 'POST'; path += '/control'; body = { mode: MODE, action: 'shutdown' }; }
if (operation === 'tool') {
  assert.ok(args.get('--tool') && args.get('--input'), 'Tool calls require a private JSON argument file.');
  const inputPath = resolve(args.get('--input'));
  const stat = await lstat(inputPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.mode % 0o1000 === 0o600, 'Tool arguments and lease proofs must use private regular files.');
  assert.ok(inside(join(profile, 'private'), await realpath(inputPath)), 'Tool arguments and lease proofs must remain in the private QA directory outside the repository.');
  method = 'POST'; body = { mode: MODE, tool: args.get('--tool'), arguments: JSON.parse(await readFile(inputPath, 'utf8')) };
}
const output = resolve(args.get('--output') ?? join(profile, 'private', `${operation}-${randomUUID()}.json`));
const parent = await realpath(dirname(output));
assert.ok(inside(join(profile, 'private'), parent), 'Tool responses and lease proofs must remain in the private QA directory.');
try { await lstat(output); throw new Error('Choose a new output file; existing evidence is never overwritten.'); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
const temporary = join(parent, '.' + randomUUID() + '.tmp');
// Validate and reserve private output before a mutating tool call, so a reused
// path cannot apply a claim and then discard its returned lease proof.
const descriptor = await open(temporary, 'wx', 0o600);
let written = false;
try {
  const response = await fetch(new URL(path, origin), { method, redirect: 'error', signal: AbortSignal.timeout(30_000), headers: { cookie: `${session.cookieName}=${session.sessionToken}`, origin: origin.origin, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const bytes = await response.text();
  await descriptor.writeFile(bytes + '\n'); await descriptor.sync(); await descriptor.close();
  await rename(temporary, output); written = true;
  console.info(JSON.stringify({ mode: MODE, operation, tool: operation === 'tool' ? args.get('--tool') : null, status: response.status, responseFile: output, sha256: createHash('sha256').update(bytes).digest('hex') }));
  if (!response.ok) process.exitCode = 1;
} finally {
  await descriptor.close();
  if (!written) await unlink(temporary).catch(() => {});
}
