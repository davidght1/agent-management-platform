import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdir, access } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (!process.argv.includes('--main-only')) {
  const built = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build', '--workspace', '@amp/web'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (built.status !== 0) process.exit(built.status ?? 1);
  await access(resolve(root, 'apps/web/dist/index.html'));
}
await mkdir(resolve(root, 'apps/desktop/dist'), { recursive: true });
await build({
  entryPoints: [resolve(root, 'apps/desktop/src/main.ts')],
  outfile: resolve(root, 'apps/desktop/dist/main.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  sourcemap: true,
  external: ['electron', '@anthropic-ai/claude-agent-sdk', '@openai/codex'],
  legalComments: 'eof',
});
console.info('Built Agent Office desktop main process. Native providers own their sign-in credentials.');
