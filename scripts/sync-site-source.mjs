import { spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdir, rm, chmod } from 'node:fs/promises';
import { resolve, dirname, relative, isAbsolute, sep } from 'node:path';

// Credentials arrive through hidden stdin, stay in memory and a scoped child-process
// environment, and are never written to Git config, files, command arguments or logs.
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdout.write('Ready for Site source JSON on stdin (input is hidden).\n');
let input = '';
for await (const chunk of process.stdin) {
  input += chunk.toString();
  if (input.includes('\n')) break;
  if (input.length > 131_072) throw new Error('Input too large');
}
if (process.stdin.isTTY) process.stdin.setRawMode(false);
const { credential, sourceDir, mirrorDir, projectId, checkOnly = false } = JSON.parse(input.trim());
if (!credential || !sourceDir || !mirrorDir || !projectId) throw new Error('Missing source-sync inputs');
const source = resolve(sourceDir), mirror = resolve(mirrorDir);
const mirrorRelative = relative(source, mirror);
if (source === mirror || (!isAbsolute(mirrorRelative) && mirrorRelative !== '..' && !mirrorRelative.startsWith('..' + sep))) throw new Error('Deployment mirror must be outside canonical source');
const sourceManifest = JSON.parse(await readFile(resolve(source, '.openai/hosting.json'), 'utf8'));
if (sourceManifest.project_id !== projectId) throw new Error('Site identity mismatch');
const remote = new URL(credential.remote_url);
if (remote.protocol !== 'https:' || remote.username || remote.password) throw new Error('Expected a credential-free HTTPS source remote');
const authEnv = { ...process.env, GIT_TRACE: '0', GIT_TRACE_CURL: '0', GIT_CURL_VERBOSE: '0', GIT_TERMINAL_PROMPT: '0' };
if (credential.auth_mode !== 'work_proxy') {
  if (credential.auth_mode !== 'http_extra_header' || !credential.token) throw new Error('Unsupported source credential mode');
  const count = Number(authEnv.GIT_CONFIG_COUNT ?? 0);
  if (!Number.isInteger(count) || count < 0) throw new Error('Invalid inherited Git configuration');
  authEnv.GIT_CONFIG_COUNT = String(count + 1);
  authEnv[`GIT_CONFIG_KEY_${count}`] = `http.${remote.origin}/.extraheader`;
  authEnv[`GIT_CONFIG_VALUE_${count}`] = `Authorization: Bearer ${credential.token}`;
}
function git(cwd, args, auth = false, allowFailure = false) {
  const result = spawnSync('git', args, { cwd, env: auth ? authEnv : process.env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (!allowFailure && result.status !== 0) {
    // Only Git's sanitized fixed diagnostic; no credentials or process environment.
    throw new Error(`Git ${args[0]} failed (exit ${result.status ?? 'unknown'}).`);
  }
  return result;
}
const canonicalCommit = git(source, ['rev-parse', 'HEAD']).stdout.trim();
if (checkOnly) {
  const result = git(source, ['ls-remote', credential.remote_url], true, true);
  console.info(JSON.stringify({ sourceAccess: result.status === 0, exitCode: result.status }));
  process.exit(result.status ?? 1);
}
await mkdir(mirror, { recursive: true });
let isGit = false;
try { await readFile(resolve(mirror, '.git/HEAD')); isGit = true; } catch { /* new mirror */ }
if (!isGit) git(mirror, ['init', '-b', credential.branch]);
const previousRemote = git(mirror, ['remote', 'get-url', 'origin'], false, true);
if (previousRemote.status === 0 && previousRemote.stdout.trim() !== credential.remote_url) throw new Error('Existing mirror points to another source repository');
if (previousRemote.status !== 0) git(mirror, ['remote', 'add', 'origin', credential.remote_url]);
const entries = git(source, ['ls-tree', '-rz', '--full-tree', 'HEAD']).stdout.split('\0').filter(Boolean);
const paths = new Set(entries.map((entry) => entry.split('\t')[1]));
for (const path of git(mirror, ['ls-files', '-z']).stdout.split('\0').filter(Boolean)) {
  if (!paths.has(path)) await rm(resolve(mirror, path), { force: true });
}
for (const entry of entries) {
  const [metadata, path] = entry.split('\t');
  const [mode, kind, oid] = metadata.split(' ');
  if (kind !== 'blob' || !['100644', '100755'].includes(mode)) throw new Error('Unsupported canonical file type');
  const content = spawnSync('git', ['cat-file', 'blob', oid], { cwd: source, maxBuffer: 8 * 1024 * 1024 });
  if (content.status !== 0) throw new Error('Cannot read canonical Git blob');
  const destination = resolve(mirror, path);
  const destinationRelative = relative(mirror, destination);
  if (isAbsolute(destinationRelative) || destinationRelative === '..' || destinationRelative.startsWith('..' + sep)) throw new Error('Invalid canonical file path');
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, content.stdout);
  await chmod(destination, mode === '100755' ? 0o755 : 0o644);
}
git(mirror, ['add', '.']);
const canonicalTree = git(source, ['rev-parse', 'HEAD^{tree}']).stdout.trim();
const mirrorTree = git(mirror, ['write-tree']).stdout.trim();
if (mirrorTree !== canonicalTree) throw new Error('Deployment mirror differs from canonical Git source');
if (git(mirror, ['diff', '--cached', '--quiet'], false, true).status !== 0) {
  git(mirror, ['commit', '-m', `Deploy canonical GitHub source ${canonicalCommit}`]);
}
const commitSha = git(mirror, ['rev-parse', 'HEAD']).stdout.trim();
git(mirror, ['push', '--set-upstream', 'origin', credential.branch], true);
const pushed = git(mirror, ['ls-remote', 'origin', `refs/heads/${credential.branch}`], true).stdout.trim().split(/\s+/)[0];
if (pushed !== commitSha) throw new Error('Deployment source push verification failed');
console.info(JSON.stringify({ project_id: projectId, canonical_commit: canonicalCommit, commit_sha: commitSha, source_tree: mirrorTree, checkout_path: mirror }));
