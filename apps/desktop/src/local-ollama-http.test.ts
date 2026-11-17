import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createLocalOllamaFetcher, fetchLocalOllama, localOllamaHttpLimits, LocalOllamaHttpError } from './local-ollama-http.js';

// Real owned loopback HTTP sockets, not a mock of fetch/Undici and no model/auth.
const fixtures: Array<{ server: Server; sockets: Set<Socket>; timers: NodeJS.Timeout[] }> = [];
afterEach(async () => { for (const fixture of fixtures.splice(0)) { for (const timer of fixture.timers) clearTimeout(timer); for (const socket of fixture.sockets) socket.destroy(); await new Promise<void>(resolve => fixture.server.close(() => resolve())); } });
async function serve(handler: (request: IncomingMessage, response: ServerResponse, later: (callback: () => void, milliseconds: number) => void) => void) {
  const sockets = new Set<Socket>(), timers: NodeJS.Timeout[] = [], requests: string[] = [];
  const later = (callback: () => void, milliseconds: number) => { const timer = setTimeout(callback, milliseconds); timers.push(timer); };
  const server = createServer((request, response) => { requests.push(request.url ?? ''); handler(request, response, later); });
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); }); fixtures.push({ server, sockets, timers });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No synthetic loopback address');
  return { url: `http://127.0.0.1:${address.port}`, sockets, requests };
}
async function until(predicate: () => boolean) { const end = Date.now() + 2_000; while (Date.now() < end) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)); } throw new Error('Owned socket did not close'); }
const fetcher = () => createLocalOllamaFetcher({ headersTimeoutMs: 400, bodyIdleTimeoutMs: 50, inferenceIdleTimeoutMs: 400 });

describe('private local Ollama HTTP transport (real loopback sockets)', () => {
  it('uses bounded 20-minute inference deadlines rather than fetch implementation header defaults', () => {
    expect(localOllamaHttpLimits.headersTimeoutMs).toBe(20 * 60_000); expect(localOllamaHttpLimits.inferenceIdleTimeoutMs).toBe(20 * 60_000); expect(localOllamaHttpLimits.bodyIdleTimeoutMs).toBe(300_000);
    expect(() => createLocalOllamaFetcher({ headersTimeoutMs: 0 })).toThrow(LocalOllamaHttpError);
    expect(() => createLocalOllamaFetcher({ inferenceIdleTimeoutMs: 20 * 60_000 + 1 })).toThrow(LocalOllamaHttpError);
  });
  it('accepts delayed first headers, preserves request bytes and returns status/headers/body unchanged', async () => {
    let received = '';
    const fixture = await serve((request, response, later) => { request.on('data', chunk => { received += String(chunk); }); request.on('end', () => later(() => { response.writeHead(201, { 'content-type': 'application/json', 'x-fixture': 'exact' }); response.end('{"fixture":"complete"}'); }, 100)); });
    const response = await fetcher()(fixture.url + '/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"exact":true}', redirect: 'error' });
    expect(response.status).toBe(201); expect(response.headers.get('x-fixture')).toBe('exact'); expect(await response.text()).toBe('{"fixture":"complete"}'); expect(received).toBe('{"exact":true}');
    await until(() => fixture.sockets.size === 0);
  });
  it('fails a bounded first-header deadline and closes only its owned socket', async () => {
    const fixture = await serve(() => {});
    await expect(createLocalOllamaFetcher({ headersTimeoutMs: 30 })(fixture.url + '/api/chat')).rejects.toMatchObject({ code: 'headers_timeout' });
    await until(() => fixture.sockets.size === 0);
  });
  it('does not send an already-aborted request and aborts while waiting for first headers', async () => {
    const fixture = await serve(() => {}), before = new AbortController(); before.abort(new Error('secret fixture abort reason'));
    await expect(fetcher()(fixture.url, { signal: before.signal })).rejects.toMatchObject({ code: 'aborted' }); expect(fixture.requests).toEqual([]);
    const controller = new AbortController(), pending = fetcher()(fixture.url, { signal: controller.signal }); await until(() => fixture.requests.length === 1); controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'aborted' }); await until(() => fixture.sockets.size === 0);
  });
  it('aborts an active body after headers and tears down the exact owned connection', async () => {
    const fixture = await serve((_request, response) => { response.writeHead(200); response.write('first'); }), controller = new AbortController();
    const response = await fetcher()(fixture.url + '/api/chat', { signal: controller.signal }), reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('first'); controller.abort();
    await expect(reader.read()).rejects.toMatchObject({ code: 'aborted' }); await until(() => fixture.sockets.size === 0);
  });
  it('honors abort even after network end while an unread response body remains buffered', async () => {
    const fixture = await serve((_request, response) => response.end('buffered')), controller = new AbortController();
    const response = await fetcher()(fixture.url + '/api/chat', { signal: controller.signal }); await until(() => fixture.sockets.size === 0); await new Promise(resolve => setTimeout(resolve, 20)); controller.abort();
    await expect(response.text()).rejects.toMatchObject({ code: 'aborted' });
  });
  it('cancels the response body without affecting a concurrent independent request', async () => {
    const fixture = await serve((request, response) => { if (request.url === '/api/tags') response.end('independent'); else { response.writeHead(200); response.write('first'); } });
    const response = await fetcher()(fixture.url + '/api/chat'), reader = response.body!.getReader(); await reader.read(); await reader.cancel('ignored caller reason');
    expect(await (await fetchLocalOllama(fixture.url + '/api/tags')).text()).toBe('independent'); await until(() => fixture.sockets.size === 0);
  });
  it('maps an interrupted response body to a fixed safe transport error', async () => {
    const fixture = await serve((_request, response, later) => { response.writeHead(200); response.write('partial'); later(() => response.socket?.destroy(), 20); });
    const response = await fetcher()(fixture.url + '/api/chat'); await expect(response.text()).rejects.toBeInstanceOf(LocalOllamaHttpError);
    await until(() => fixture.sockets.size === 0);
  });
  it('permits a slow first chat body beyond the ordinary idle budget and still bounds stalled chat bodies', async () => {
    const fixture = await serve((request, response, later) => { response.writeHead(200); response.flushHeaders(); if (request.url === '/api/chat') later(() => response.end('slow tool JSON'), 120); });
    expect(await (await fetcher()(fixture.url + '/api/chat')).text()).toBe('slow tool JSON');
    const response = await createLocalOllamaFetcher({ inferenceIdleTimeoutMs: 30 })(fixture.url + '/api/chat'); await expect(response.text()).rejects.toMatchObject({ code: 'body_idle_timeout' });
    await until(() => fixture.sockets.size === 0);
  });
  it('bounds non-inference idle bodies and resets that deadline on actual progress', async () => {
    const fixture = await serve((request, response, later) => { response.writeHead(200); response.write('a'); if (request.url === '/api/pull') { later(() => response.write('b'), 25); later(() => response.write('c'), 50); later(() => response.end('d'), 75); } });
    expect(await (await fetcher()(fixture.url + '/api/pull')).text()).toBe('abcd');
    await expect((await fetcher()(fixture.url + '/api/show')).text()).rejects.toMatchObject({ code: 'body_idle_timeout' }); await until(() => fixture.sockets.size === 0);
  });
  it('retains an absolute inference deadline even while chat body chunks keep arriving', async () => {
    const fixture = await serve((_request, response, later) => { response.writeHead(200); response.write('a'); for (let i = 1; i <= 8; i++) later(() => response.write('a'), i * 20); });
    const response = await createLocalOllamaFetcher({ inferenceTimeoutMs: 70, inferenceIdleTimeoutMs: 100 })(fixture.url + '/api/chat');
    await expect(response.text()).rejects.toMatchObject({ code: 'inference_timeout' }); await until(() => fixture.sockets.size === 0);
  });
  it('rejects redirects without following their location, while preserving ordinary failure HTTP statuses', async () => {
    const fixture = await serve((request, response) => { if (request.url === '/api/chat') { response.writeHead(302, { location: 'https://example.invalid/secret-fixture-location' }); response.end(); } else { response.writeHead(500); response.end('controlled failure'); } });
    await expect(fetcher()(fixture.url + '/api/chat')).rejects.toMatchObject({ code: 'redirect_rejected' });
    const response = await fetcher()(fixture.url + '/api/show'); expect(response.status).toBe(500); expect(await response.text()).toBe('controlled failure'); expect(fixture.requests).toEqual(['/api/chat', '/api/show']); await until(() => fixture.sockets.size === 0);
  });
  it('rejects external URLs, implicit ports, credentials, auth/Host headers and overlarge bodies with safe errors before opening a socket', async () => {
    const fixture = await serve((_request, response) => response.end());
    for (const url of ['http://localhost:11434/api/chat', 'https://127.0.0.1:11434/', 'http://127.0.0.1/', 'http://fixture-secret@127.0.0.1:11434/', fixture.url + '/#secret']) await expect(fetcher()(url)).rejects.toMatchObject({ code: 'invalid_request', message: expect.not.stringContaining('fixture-secret') });
    for (const headers of [{ authorization: 'Bearer secret' }, { cookie: 'secret' }, { host: 'example.invalid' }, { 'x-api-key': 'secret' }, { accept: 'x'.repeat(17_000) }]) await expect(fetcher()(fixture.url, { headers })).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(fetcher()(fixture.url, { method: 'POST', body: 'x'.repeat(localOllamaHttpLimits.requestBodyBytes + 1) })).rejects.toMatchObject({ code: 'body_too_large' });
    expect(fixture.requests).toEqual([]); expect(fixture.sockets.size).toBe(0);
  });
  it('returns on caller abort even if a caller-owned request body never settles its cancel callback', async () => {
    const fixture = await serve((_request, response) => response.end()), controller = new AbortController(); let cancellations = 0;
    const stream = new ReadableStream<Uint8Array>({ cancel() { cancellations++; return new Promise<void>(() => {}); } });
    const request = new Request(fixture.url + '/api/chat', { method: 'POST', body: stream, duplex: 'half', signal: controller.signal } as RequestInit);
    const pending = fetcher()(request); await new Promise(resolve => setTimeout(resolve, 10)); controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'aborted' }); expect(cancellations).toBe(1); expect(fixture.sockets.size).toBe(0); expect(fixture.requests).toEqual([]);
  });
});
