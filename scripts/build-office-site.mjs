import { readFile, readdir, mkdir, rm, cp, writeFile } from 'node:fs/promises';
import { resolve, relative, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const web = resolve(root, 'apps/web/dist');
const output = resolve(root, 'dist');
const manifest = JSON.parse(await readFile(resolve(root, '.openai/hosting.json'), 'utf8'));
if (!manifest.project_id) throw new Error('Register the private Site before building its deployment.');
const clientBuild = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build', '--workspace', '@amp/web'], { cwd: root, stdio: 'inherit' });
if (clientBuild.status !== 0) process.exit(clientBuild.status ?? 1);
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const assets = {};
async function collect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) { await collect(path); continue; }
    if (!entry.isFile() || entry.name.endsWith('.map')) continue;
    const extension = extname(path);
    const bytes = await readFile(path);
    const text = ['.html', '.js', '.css', '.json', '.svg'].includes(extension);
    assets['/' + relative(web, path).replaceAll('\\', '/')] = {
      body: bytes.toString(text ? 'utf8' : 'base64'),
      contentType: mime[extension] ?? 'application/octet-stream',
      ...(text ? {} : { encoding: 'base64' }),
    };
  }
}
await collect(web);
if (!assets['/index.html']) throw new Error('Web build did not emit index.html.');
assets['/'] = assets['/index.html'];
await rm(output, { recursive: true, force: true });
await mkdir(resolve(output, 'server'), { recursive: true });
await mkdir(resolve(output, '.openai'), { recursive: true });
await writeFile(resolve(output, '.openai/hosting.json'), JSON.stringify(manifest, null, 2) + '\n');
await build({
  entryPoints: [resolve(root, 'apps/office-api/src/index.ts')],
  bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
  outfile: resolve(output, 'server/index.js'), minify: true,
  define: { __OFFICE_ASSETS__: JSON.stringify(assets) },
  legalComments: 'eof',
});
await mkdir(resolve(output, 'apps/office-api'), { recursive: true });
await cp(resolve(root, 'apps/office-api/drizzle'), resolve(output, 'apps/office-api/drizzle'), { recursive: true });
console.info(`Built private office Worker with ${Object.keys(assets).length} embedded web assets and schema migrations.`);
