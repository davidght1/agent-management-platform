import { chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

// A restrictive cloud-workspace umask must not hide this nonsecret SQL file
// from PostgreSQL's unprivileged container user during first initialization.
chmodSync(new URL('../infrastructure/init-test-database.sql', import.meta.url), 0o644);
const result = spawnSync('docker', ['compose', '--env-file', '.env', '-f', 'infrastructure/compose.dev.yml', 'up', '-d', '--wait'], { stdio: 'inherit' });
if (result.error) console.error('Docker with Compose v2 is required for the development database.');
process.exit(result.status ?? 1);
