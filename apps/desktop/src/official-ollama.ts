import { createHash } from 'node:crypto';

const releaseApi = 'https://api.github.com/repos/ollama/ollama/releases/latest';
const releaseBodyLimit = 1024 * 1024;
const checksumBodyLimit = 128 * 1024;
const maximumRedirects = 3;
const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export interface OfficialOllamaRelease {
  version: string;
  publishedAt: string;
  url: string;
  sha256: string;
  bytes: number;
}

export interface OfficialOllamaFetchOptions {
  fetcher?: typeof fetch;
  signal?: AbortSignal;
}

function versionParts(value: string): bigint[] {
  if (typeof value !== 'string' || value.length > 128 || !stableVersion.test(value)) {
    throw new Error('Invalid stable Ollama version; expected X.Y.Z.');
  }
  return value.split('.').map(part => BigInt(part));
}

/** Stable versions only; prerelease, build metadata and leading v are not accepted. */
export function compareOllamaVersions(a: string, b: string): number {
  const left = versionParts(a), right = versionParts(b);
  for (let index = 0; index < 3; index++) {
    const first = left[index]!, second = right[index]!;
    if (first !== second) return first > second ? 1 : -1;
  }
  return 0;
}

function parseUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash ? url : null;
  } catch { return null; }
}

/** Initial downloads must name an exact stable asset in the official repository. */
export function isOfficialOllamaAssetUrl(value: string): boolean {
  const url = parseUrl(value);
  if (!url || url.hostname !== 'github.com' || url.search) return false;
  const match = /^\/ollama\/ollama\/releases\/download\/v([^/]+)\/(ollama-windows-(?:amd64|arm64)\.zip|sha256sum\.txt)$/.exec(url.pathname);
  return Boolean(match && stableVersion.test(match[1]!));
}

function isOfficialAssetRedirect(value: string, original: string): boolean {
  const url = parseUrl(value);
  if (!url) return false;
  if (url.hostname === 'github.com') return url.href === original;
  return url.hostname === 'release-assets.githubusercontent.com'
    && url.pathname.startsWith('/github-production-release-asset/');
}

async function requestOfficial(url: string, options: OfficialOllamaFetchOptions, asset: boolean): Promise<Response> {
  const fetcher = options.fetcher ?? fetch;
  let current = url;
  for (let redirects = 0; ; redirects++) {
    options.signal?.throwIfAborted();
    const response = await fetcher(current, {
      method: 'GET', redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: { Accept: asset ? 'application/octet-stream' : 'application/vnd.github+json', 'User-Agent': 'Agent-Office' },
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (response.redirected) {
      await response.body?.cancel();
      throw new Error('Ollama download unexpectedly followed an unverified redirect.');
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!asset || redirects >= maximumRedirects || !location) throw new Error('Invalid Ollama download redirect.');
      let next: string;
      try { next = new URL(location, current).href; } catch { throw new Error('Invalid Ollama download redirect.'); }
      if (!isOfficialAssetRedirect(next, url)) throw new Error('Ollama download redirected outside the official release hosts.');
      current = next;
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Official Ollama request failed (HTTP ${response.status}).`);
    }
    return response;
  }
}

/** Streams a verified-origin asset response. Callers must bound and hash large ZIP bodies. */
export function fetchOfficialOllamaAsset(url: string, options: OfficialOllamaFetchOptions = {}): Promise<Response> {
  if (!isOfficialOllamaAssetUrl(url)) return Promise.reject(new Error('Invalid official Ollama release asset URL.'));
  return requestOfficial(url, options, true);
}

async function readBounded(response: Response, limit: number, signal: AbortSignal): Promise<Uint8Array> {
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > limit)) {
    await response.body?.cancel();
    throw new Error('Official Ollama metadata exceeds its allowed size.');
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let bytes = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const value = await reader.read();
      signal.throwIfAborted();
      if (value.done) break;
      bytes += value.value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        throw new Error('Official Ollama metadata exceeds its allowed size.');
      }
      chunks.push(value.value);
    }
  } finally {
    signal.removeEventListener('abort', abort);
    reader.releaseLock();
  }
  const result = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid official Ollama release metadata.');
  return value as Record<string, unknown>;
}

function assetMetadata(value: unknown, name: string, tag: string) {
  const entry = object(value), expected = `https://github.com/ollama/ollama/releases/download/${tag}/${name}`;
  if (entry.browser_download_url !== expected || !isOfficialOllamaAssetUrl(expected)) throw new Error('Invalid official Ollama release asset URL.');
  if (typeof entry.size !== 'number' || !Number.isSafeInteger(entry.size) || entry.size <= 0) throw new Error('Invalid official Ollama release asset size.');
  const digest = typeof entry.digest === 'string' ? /^sha256:([a-f\d]{64})$/i.exec(entry.digest) : null;
  if (!digest) throw new Error('Official Ollama release is missing a valid SHA-256 digest.');
  return { url: expected, bytes: entry.size, sha256: digest[1]!.toLowerCase() };
}

/** Fetches only small official metadata, never the ZIP or model weights. */
export async function fetchOfficialOllamaRelease(options: OfficialOllamaFetchOptions & { arch: 'x64' | 'arm64' }): Promise<OfficialOllamaRelease> {
  if (options.arch !== 'x64' && options.arch !== 'arm64') throw new Error('Unsupported Ollama Windows architecture.');
  const deadline = AbortSignal.timeout(30_000);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const fetchOptions = { ...(options.fetcher ? { fetcher: options.fetcher } : {}), signal };
  const response = await requestOfficial(releaseApi, fetchOptions, false);
  const body = await readBounded(response, releaseBodyLimit, signal);
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); } catch { throw new Error('Invalid official Ollama release metadata.'); }
  const release = object(parsed);
  if (release.draft !== false || release.prerelease !== false || typeof release.tag_name !== 'string' || !release.tag_name.startsWith('v')) {
    throw new Error('Official Ollama release is not a stable published version.');
  }
  const version = release.tag_name.slice(1);
  versionParts(version);
  if (typeof release.published_at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(release.published_at) || !Number.isFinite(Date.parse(release.published_at))) {
    throw new Error('Official Ollama release is missing its publication date.');
  }
  if (!Array.isArray(release.assets)) throw new Error('Official Ollama release is missing its assets.');
  const assets: unknown[] = release.assets;
  const filename = `ollama-windows-${options.arch === 'x64' ? 'amd64' : 'arm64'}.zip`;
  const find = (name: string) => {
    const matches = assets.filter(entry => object(entry).name === name);
    if (matches.length !== 1) throw new Error(`Official Ollama release must contain exactly one ${name}.`);
    return assetMetadata(matches[0], name, release.tag_name as string);
  };
  const zip = find(filename), checksums = find('sha256sum.txt');
  if (checksums.bytes > checksumBodyLimit) throw new Error('Official Ollama checksum manifest exceeds its allowed size.');
  const checksumResponse = await fetchOfficialOllamaAsset(checksums.url, fetchOptions);
  const checksumBytes = await readBounded(checksumResponse, checksumBodyLimit, signal);
  if (checksumBytes.byteLength !== checksums.bytes || createHash('sha256').update(checksumBytes).digest('hex') !== checksums.sha256) {
    throw new Error('Official Ollama checksum manifest verification failed.');
  }
  const checksumText = new TextDecoder('utf-8', { fatal: true }).decode(checksumBytes);
  const hashes = checksumText.split(/\r?\n/).flatMap(line => {
    const match = /^([a-f\d]{64})[ \t]+\*?(?:\.\/)?([^ \t]+)[ \t]*$/i.exec(line);
    return match?.[2] === filename ? [match[1]!.toLowerCase()] : [];
  });
  if (hashes.length !== 1 || hashes[0] !== zip.sha256) throw new Error('Official Ollama ZIP digest does not match its checksum manifest.');
  return { version, publishedAt: release.published_at, url: zip.url, sha256: zip.sha256, bytes: zip.bytes };
}
