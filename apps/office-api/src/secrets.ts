/** Provider credentials are encrypted server-side; identities are bound as AAD. */
export class SecretStorageError extends Error {
  readonly code = 'secret_storage_unavailable';
  readonly status = 503;
  constructor(message = 'Secure provider storage is not configured.') {
    super(message);
    this.name = 'SecretStorageError';
  }
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (btoa(binary) !== value) throw new Error('Invalid encoding');
  return bytes;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function masterKeyBytes(key: string | undefined): Uint8Array<ArrayBuffer> {
  try {
    const normalized = key?.trim() ?? '';
    if (!/^[A-Za-z0-9+/]{43}=$/.test(normalized)) throw new Error('Invalid key');
    const bytes = decodeBase64(normalized);
    if (bytes.byteLength !== 32) throw new Error('Invalid key');
    return bytes;
  } catch {
    throw new SecretStorageError();
  }
}

export function isSecretStorageReady(key?: string): boolean {
  try { masterKeyBytes(key); return true; } catch { return false; }
}

function associatedData(ownerId: string, connectionId: string): Uint8Array<ArrayBuffer> {
  if (!ownerId || !connectionId || ownerId.length > 256 || connectionId.length > 256) {
    throw new SecretStorageError('The provider connection identity is invalid.');
  }
  return new TextEncoder().encode(JSON.stringify(['amp-office-provider', 1, ownerId, connectionId]));
}

export async function encryptSecret(
  value: string,
  key: string | undefined,
  ownerId: string,
  connectionId: string,
): Promise<string> {
  if (!value || value.length > 4096) throw new SecretStorageError('The provider credential is invalid.');
  const raw = masterKeyBytes(key);
  const aesKey = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: associatedData(ownerId, connectionId), tagLength: 128 },
    aesKey,
    new TextEncoder().encode(value),
  );
  return `v1.${encodeBase64(iv)}.${encodeBase64(new Uint8Array(encrypted))}`;
}

export async function decryptSecret(
  ciphertext: string,
  key: string | undefined,
  ownerId: string,
  connectionId: string,
): Promise<string> {
  const raw = masterKeyBytes(key);
  try {
    if (ciphertext.length > 24000) throw new Error('Invalid envelope');
    const parts = ciphertext.split('.');
    if (parts.length !== 3 || parts[0] !== 'v1') throw new Error('Invalid envelope');
    const iv = decodeBase64(parts[1]!);
    const encrypted = decodeBase64(parts[2]!);
    if (iv.length !== 12 || encrypted.length < 17 || encrypted.length > 16400) throw new Error('Invalid envelope');
    const aesKey = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: associatedData(ownerId, connectionId), tagLength: 128 },
      aesKey,
      encrypted,
    );
    const result = new TextDecoder('utf-8', { fatal: true }).decode(decrypted);
    if (!result || result.length > 4096) throw new Error('Invalid plaintext');
    return result;
  } catch {
    throw new SecretStorageError('The saved connection could not be unlocked. Reconnect this provider.');
  }
}
