import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadDesktopConfiguration, type DesktopSecretStorage } from './config.js';

const directories: string[] = [];
const directory = () => { const value = mkdtempSync(join(tmpdir(), 'office-config-')); directories.push(value); return value; };
afterEach(() => { for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true }); });

describe('local workspace identity and key', () => {
  it('preserves a private identity and encryption key across application restarts', () => {
    const path = directory(), first = loadDesktopConfiguration(path), second = loadDesktopConfiguration(path);
    expect(second).toEqual(first);
    expect(first.userId).toMatch(/^[0-9a-f-]{36}$/);
    expect(Buffer.from(first.encryptionKey, 'base64')).toHaveLength(32);
    if (process.platform !== 'win32') expect(statSync(join(path, 'desktop-config.json')).mode & 0o777).toBe(0o600);
  });

  it('uses OS protection when available without storing the plaintext key', () => {
    const path = directory();
    const storage: DesktopSecretStorage = {
      encryptString: value => Buffer.from(value).reverse(),
      decryptString: value => Buffer.from(value).reverse().toString(),
    };
    const config = loadDesktopConfiguration(path, storage);
    expect(readFileSync(join(path, 'desktop-config.json'), 'utf8')).not.toContain(config.encryptionKey);
    expect(loadDesktopConfiguration(path, storage)).toEqual(config);
    expect(() => loadDesktopConfiguration(path)).toThrow('cannot unlock');
  });

  it('does not rotate or replace an existing invalid or locked key', () => {
    const path = directory(), filename = join(path, 'desktop-config.json');
    const invalid = JSON.stringify({ schemaVersion: 1, userId: '15b9b517-3549-4b3d-b992-ed5e660054f0', protection: 'owner-file', key: 'broken' });
    writeFileSync(filename, invalid);
    expect(() => loadDesktopConfiguration(path)).toThrow('key is invalid');
    expect(readFileSync(filename, 'utf8')).toBe(invalid);
  });

  it('refuses to create a different identity when an existing database has lost its configuration', () => {
    const path = directory();
    writeFileSync(join(path, 'office.sqlite'), 'Existing database marker');
    expect(() => loadDesktopConfiguration(path)).toThrow('configuration is missing');
  });
});
