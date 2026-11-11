import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { compareOllamaVersions, fetchOfficialOllamaAsset, fetchOfficialOllamaRelease, isOfficialOllamaAssetUrl } from './official-ollama.js';

const api = 'https://api.github.com/repos/ollama/ollama/releases/latest';
const prefix = 'https://github.com/ollama/ollama/releases/download/v0.40.16/';
const cdn = 'https://release-assets.githubusercontent.com/github-production-release-asset/fixture/checksums?signature=fixture';
const sha256 = 'ab'.repeat(32);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function fixture(arch: 'x64' | 'arm64' = 'x64') {
  const filename = `ollama-windows-${arch === 'x64' ? 'amd64' : 'arm64'}.zip`;
  const manifest = `${sha256}  ./${filename}\n${'cd'.repeat(32)}  ./unrelated-fixture.zip\n`;
  return {
    filename, manifest,
    release: {
      draft: false, prerelease: false, tag_name: 'v0.40.16', published_at: '2026-11-09T18:21:19Z',
      assets: [
        { name: filename, size: 123456, digest: `sha256:${sha256}`, browser_download_url: prefix + filename },
        { name: 'sha256sum.txt', size: Buffer.byteLength(manifest), digest: `sha256:${hash(manifest)}`, browser_download_url: prefix + 'sha256sum.txt' },
      ],
    },
  };
}

describe('official Ollama stable release metadata (protocol fixtures only)', () => {
  it.each(['x64', 'arm64'] as const)('verifies both digests for %s without downloading the ZIP', async arch => {
    const value = fixture(arch), requests: Array<{ url: string; options: RequestInit | undefined }> = [];
    const fetcher: typeof fetch = async (url, options) => {
      requests.push({ url: String(url), options });
      if (String(url) === api) return new Response(JSON.stringify(value.release));
      if (String(url) === prefix + 'sha256sum.txt') return new Response(null, { status: 302, headers: { location: cdn } });
      if (String(url) === cdn) return new Response(value.manifest);
      throw new Error('Unexpected fixture download.');
    };
    expect(await fetchOfficialOllamaRelease({ arch, fetcher })).toEqual({ version: '0.40.16', publishedAt: value.release.published_at, url: prefix + value.filename, sha256, bytes: 123456 });
    expect(requests.map(request => request.url)).toEqual([api, prefix + 'sha256sum.txt', cdn]);
    expect(requests.every(request => request.options?.redirect === 'manual' && request.options.credentials === 'omit')).toBe(true);
    expect(requests.every(request => !new Headers(request.options?.headers).has('authorization'))).toBe(true);
  });

  it.each([
    { draft: true }, { prerelease: true }, { prerelease: undefined },
    { tag_name: 'v0.41.0-rc1' }, { tag_name: 'v01.2.3' }, { tag_name: 'v0.40.16+build' },
    { published_at: null }, { published_at: 'not-a-date' },
  ])('rejects unpublished or malformed release metadata: %j', async change => {
    const value = fixture(); Object.assign(value.release, change);
    await expect(fetchOfficialOllamaRelease({ arch: 'x64', fetcher: async () => new Response(JSON.stringify(value.release)) })).rejects.toThrow();
  });

  it.each(['missing-digest', 'foreign-url', 'wrong-version-url', 'duplicate-asset', 'missing-asset'] as const)('fails closed on %s', async failure => {
    const value = fixture();
    if (failure === 'missing-digest') value.release.assets[0]!.digest = '';
    if (failure === 'foreign-url') value.release.assets[0]!.browser_download_url = 'https://attacker.example/ollama.zip';
    if (failure === 'wrong-version-url') value.release.assets[0]!.browser_download_url = prefix.replace('v0.40.16', 'v0.40.15') + value.filename;
    if (failure === 'duplicate-asset') value.release.assets.push(value.release.assets[0]!);
    if (failure === 'missing-asset') value.release.assets.shift();
    const requests: string[] = [];
    await expect(fetchOfficialOllamaRelease({ arch: 'x64', fetcher: async url => { requests.push(String(url)); return new Response(JSON.stringify(value.release)); } })).rejects.toThrow();
    expect(requests).toEqual([api]);
  });

  it('rejects tampered checksum contents even if they contain the advertised ZIP hash', async () => {
    const value = fixture();
    const fetcher: typeof fetch = async url => String(url) === api ? new Response(JSON.stringify(value.release)) : new Response(value.manifest + 'tampered\n');
    await expect(fetchOfficialOllamaRelease({ arch: 'x64', fetcher })).rejects.toThrow('checksum manifest verification failed');
  });

  it.each(['mismatch', 'missing', 'duplicate'] as const)('rejects checksum ZIP entry %s', async mode => {
    const value = fixture();
    const manifest = mode === 'mismatch' ? value.manifest.replace(sha256, 'ef'.repeat(32)) : mode === 'missing' ? '' : value.manifest + `${sha256}  ${value.filename}\n`;
    value.release.assets[1]!.digest = `sha256:${hash(manifest)}`;
    value.release.assets[1]!.size = Buffer.byteLength(manifest);
    const fetcher: typeof fetch = async url => String(url) === api ? new Response(JSON.stringify(value.release)) : new Response(manifest);
    await expect(fetchOfficialOllamaRelease({ arch: 'x64', fetcher })).rejects.toThrow();
  });

  it('bounds metadata streamed without a Content-Length header', async () => {
    let cancelled = false;
    const fetcher: typeof fetch = async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); controller.enqueue(new Uint8Array(1)); },
      cancel() { cancelled = true; },
    }));
    await expect(fetchOfficialOllamaRelease({ arch: 'x64', fetcher })).rejects.toThrow('allowed size');
    expect(cancelled).toBe(true);
  });

  it('cancels a stalled metadata body when its caller aborts', async () => {
    const controller = new AbortController(); let cancelled = false;
    const fetcher: typeof fetch = async () => new Response(new ReadableStream({ cancel() { cancelled = true; } }));
    const pending = fetchOfficialOllamaRelease({ arch: 'x64', fetcher, signal: controller.signal });
    await new Promise(resolve => setTimeout(resolve, 0)); controller.abort();
    await expect(pending).rejects.toThrow(); expect(cancelled).toBe(true);
  });
});

describe('official Ollama asset transport boundaries (fixtures, no executable downloads)', () => {
  it.each([
    'http://github.com/ollama/ollama/releases/download/v0.40.16/ollama-windows-amd64.zip',
    'https://github.com/other/ollama/releases/download/v0.40.16/ollama-windows-amd64.zip',
    prefix + 'OllamaSetup.exe', prefix + 'ollama-windows-amd64.zip?source=untrusted',
    prefix.replace('v0.40.16', 'v0.40.17-rc1') + 'ollama-windows-amd64.zip',
  ])('rejects an invalid initial asset URL before any fetch: %s', async url => {
    let requests = 0; expect(isOfficialOllamaAssetUrl(url)).toBe(false);
    await expect(fetchOfficialOllamaAsset(url, { fetcher: async () => { requests++; return new Response(); } })).rejects.toThrow();
    expect(requests).toBe(0);
  });

  it.each([
    'https://attacker.example/archive.zip',
    'https://release-assets.githubusercontent.com.attacker.example/github-production-release-asset/fixture',
    'https://github.com/other/repository/releases/download/v0.40.16/archive.zip',
    'https://release-assets.githubusercontent.com/unexpected-path/archive.zip',
    'http://release-assets.githubusercontent.com/github-production-release-asset/fixture',
  ])('does not contact an untrusted redirect: %s', async location => {
    const requests: string[] = [];
    await expect(fetchOfficialOllamaAsset(prefix + 'ollama-windows-amd64.zip', { fetcher: async url => {
      requests.push(String(url)); return new Response(null, { status: 302, headers: { location } });
    } })).rejects.toThrow('official release hosts');
    expect(requests).toHaveLength(1);
  });

  it('bounds redirect loops', async () => {
    let requests = 0;
    await expect(fetchOfficialOllamaAsset(prefix + 'ollama-windows-amd64.zip', { fetcher: async () => {
      requests++; return new Response(null, { status: 302, headers: { location: cdn } });
    } })).rejects.toThrow('redirect');
    expect(requests).toBe(4);
  });
});

describe('strict stable Ollama version ordering', () => {
  it('compares numeric version components without lexical ordering or integer rounding', () => {
    expect(compareOllamaVersions('0.40.16', '0.9.99')).toBe(1);
    expect(compareOllamaVersions('0.40.16', '0.40.16')).toBe(0);
    expect(compareOllamaVersions('0.40.16', '0.167.1')).toBe(-1);
    expect(compareOllamaVersions('9007199254740993.0.0', '9007199254740992.0.0')).toBe(1);
  });
  it.each(['v0.40.16', '0.40', '0.40.16-rc1', '0.40.16+build', '01.2.3', '0.01.3', ' 0.40.16', '0.40.16\n', '-1.2.3'])('rejects %s', version => {
    expect(() => compareOllamaVersions(version, '0.40.16')).toThrow('Invalid stable');
    expect(() => compareOllamaVersions('0.40.16', version)).toThrow('Invalid stable');
  });
});
