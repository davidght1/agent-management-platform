import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const root = dirname(require.resolve('electron/package.json'));
let installed = false;
try { installed = existsSync(require('electron')); } catch { /* Official package requires explicit first-time installation. */ }
if (!installed) {
  console.info('Downloading the official Electron runtime for this computer.');
  const env = { ...process.env, ...(process.env.HTTPS_PROXY || process.env.HTTP_PROXY ? { ELECTRON_GET_USE_PROXY: '1' } : {}) };
  const result = spawnSync(process.execPath, [resolve(root, 'install.js')], { stdio: 'inherit', env });
  if (result.status !== 0) process.exit(result.status ?? 1);
  if (!existsSync(require('electron'))) throw new Error('The Electron runtime was not installed. Retry after checking the network connection.');
}
