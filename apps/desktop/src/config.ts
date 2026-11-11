import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';

export interface DesktopSecretStorage {
  encryptString(value: string): Uint8Array;
  decryptString(value: Uint8Array): string;
}

export interface DesktopConfiguration {
  userId: string;
  encryptionKey: string;
}

interface StoredConfiguration {
  schemaVersion: 1;
  userId: string;
  protection: 'os' | 'owner-file';
  key: string;
}

function validKey(value: string): boolean {
  return /^[A-Za-z0-9+/]{43}=$/.test(value) && Buffer.from(value, 'base64').length === 32;
}

/** This key protects local optional API connections; provider CLIs own their login. */
export function loadDesktopConfiguration(directory: string, storage?: DesktopSecretStorage): DesktopConfiguration {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const filename = join(directory, 'desktop-config.json');
  if (existsSync(filename)) {
    const stored = JSON.parse(readFileSync(filename, 'utf8')) as Partial<StoredConfiguration>;
    if (stored.schemaVersion !== 1 || typeof stored.userId !== 'string' || !/^[0-9a-f-]{36}$/i.test(stored.userId) || typeof stored.key !== 'string' || !['os', 'owner-file'].includes(String(stored.protection))) {
      throw new Error('The local workspace configuration is invalid. Restore its backup before continuing.');
    }
    let key: string;
    if (stored.protection === 'os') {
      if (!storage) throw new Error('The operating system cannot unlock this workspace key. Use the original OS account or restore an appropriate backup.');
      try { key = storage.decryptString(Buffer.from(stored.key, 'base64')); }
      catch { throw new Error('The operating system could not unlock this workspace key. Its value has not been replaced.'); }
    } else key = stored.key;
    if (!validKey(key)) throw new Error('The local workspace key is invalid. It has not been replaced.');
    chmodSync(filename, 0o600);
    return { userId: stored.userId, encryptionKey: key };
  }
  if (existsSync(join(directory, 'office.sqlite'))) throw new Error('The local configuration is missing for an existing workspace. Restore its configuration backup before continuing.');
  const userId = randomUUID(), encryptionKey = randomBytes(32).toString('base64');
  const stored: StoredConfiguration = {
    schemaVersion: 1,
    userId,
    protection: storage ? 'os' : 'owner-file',
    key: storage ? Buffer.from(storage.encryptString(encryptionKey)).toString('base64') : encryptionKey,
  };
  const temporary = join(directory, `desktop-config.${randomUUID()}.tmp`);
  const descriptor = openSync(temporary, 'wx', 0o600);
  try { writeFileSync(descriptor, JSON.stringify(stored, null, 2) + '\n'); fsyncSync(descriptor); }
  finally { closeSync(descriptor); }
  renameSync(temporary, filename);
  chmodSync(filename, 0o600);
  return { userId, encryptionKey };
}
