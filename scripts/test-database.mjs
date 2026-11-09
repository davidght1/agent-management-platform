import { spawnSync } from 'node:child_process';
import { loadEnvFile } from 'node:process';
try { loadEnvFile('.env'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
if (!process.env.TEST_DATABASE_URL) {
  console.error('TEST_DATABASE_URL is required; use a disposable PostgreSQL test database.');
  process.exit(1);
}
const result = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', 'packages/database'], { stdio: 'inherit', env: process.env });
process.exit(result.status ?? 1);
