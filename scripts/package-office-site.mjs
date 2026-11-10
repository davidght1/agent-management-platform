import { readFile, mkdir, mkdtemp, cp, rm, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
function git(args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) throw new Error('Cannot inspect canonical Git state.');
  return result.stdout.trim();
}
if (git(['status', '--porcelain'])) throw new Error('Commit canonical source before packaging its deployment.');
const commit = git(['rev-parse', 'HEAD']);
const archive = resolve(process.argv[2] ?? resolve(root, `outputs/agent-office-${commit.slice(0, 7)}.tar.gz`));
const manifest = await readFile(resolve(root, '.openai/hosting.json'), 'utf8');
if (manifest !== await readFile(resolve(root, 'dist/.openai/hosting.json'), 'utf8')) throw new Error('Hosting configuration changed; rebuild before packaging.');
await mkdir(resolve(root, 'outputs'), { recursive: true });
await mkdir(dirname(archive), { recursive: true });
const stage = await mkdtemp(resolve(root, 'outputs/.package-'));
try {
  await mkdir(resolve(stage, '.openai'), { recursive: true });
  await mkdir(resolve(stage, 'dist'), { recursive: true });
  await writeFile(resolve(stage, '.openai/hosting.json'), manifest);
  await cp(resolve(root, 'dist/server'), resolve(stage, 'dist/server'), { recursive: true });
  await cp(resolve(root, 'dist/drizzle'), resolve(stage, 'drizzle'), { recursive: true });
  await writeFile(resolve(stage, 'source-provenance.json'), JSON.stringify({ repository: 'https://github.com/davidght1/agent-management-platform', canonical_commit: commit, tree: git(['rev-parse', 'HEAD^{tree}']) }, null, 2) + '\n');
  const tar = spawnSync('tar', ['-czf', archive, '-C', stage, '.'], { stdio: 'inherit' });
  if (tar.status !== 0) throw new Error('Deployment archive packaging failed.');
  console.info(JSON.stringify({ archive, canonical_commit: commit }));
} finally { await rm(stage, { recursive: true, force: true }); }
