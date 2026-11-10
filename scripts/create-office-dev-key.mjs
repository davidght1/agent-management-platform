import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
try {
  await writeFile(new URL('../apps/office-api/.dev.vars', import.meta.url), 'OFFICE_ENCRYPTION_KEY=' + randomBytes(32).toString('base64') + '\n', { flag: 'wx', mode: 0o600 });
  console.info('Created ignored local development encryption key. Keep the existing key to retain access to saved local provider credentials.');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.info('Existing local encryption key preserved.');
}
