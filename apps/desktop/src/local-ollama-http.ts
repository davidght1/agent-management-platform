import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';

const messages = {
  invalid_request: 'The local model request is unsupported or outside its private loopback boundary.',
  aborted: 'The local model request was stopped.',
  headers_timeout: 'The local model service did not return response headers within its bounded time limit.',
  body_idle_timeout: 'The local model response stopped making progress within its bounded time limit.',
  inference_timeout: 'The local model request reached its bounded overall inference time limit.',
  connection_failed: 'The private local model service could not be reached. Check that its owned runtime is running.',
  response_failed: 'The private local model response ended unexpectedly. Review the saved run before retrying.',
  redirect_rejected: 'Redirects from the private local model service are not permitted.',
  body_too_large: 'The local model request exceeded its bounded body size.',
} as const;
export class LocalOllamaHttpError extends Error {
  constructor(public readonly code: keyof typeof messages) { super(messages[code]); this.name = 'LocalOllamaHttpError'; }
}

export const localOllamaHttpLimits = { headersTimeoutMs: 20 * 60_000, bodyIdleTimeoutMs: 300_000, inferenceIdleTimeoutMs: 20 * 60_000, inferenceTimeoutMs: 20 * 60_000, requestBodyBytes: 2 * 1024 * 1024, headerBytes: 16_384 } as const;
export interface LocalOllamaHttpOptions { headersTimeoutMs?: number; bodyIdleTimeoutMs?: number; inferenceIdleTimeoutMs?: number; inferenceTimeoutMs?: number; }
const allowedHeaders = new Set(['accept', 'content-type']);

async function finiteBody(request: Request, signal: AbortSignal) {
  if (!request.body) return undefined;
  const reader = request.body.getReader(), chunks: Uint8Array[] = []; let bytes = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    while (true) {
      if (signal.aborted) throw new LocalOllamaHttpError('aborted');
      const next = await reader.read();
      if (signal.aborted) throw new LocalOllamaHttpError('aborted');
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > localOllamaHttpLimits.requestBodyBytes) throw new LocalOllamaHttpError('body_too_large');
      chunks.push(next.value);
    }
    return Buffer.concat(chunks, bytes);
  } finally {
    signal.removeEventListener('abort', abort);
    // A caller-owned request stream may never settle its cancel callback. The
    // finite input/abort budget must not turn into an unbounded cleanup wait.
    void reader.cancel().catch(() => {}); reader.releaseLock();
  }
}

/** Owns one private loopback socket; never changes the global fetch dispatcher. */
export function createLocalOllamaFetcher(options: LocalOllamaHttpOptions = {}): typeof fetch {
  const limits = { ...localOllamaHttpLimits, ...options };
  for (const key of ['headersTimeoutMs', 'bodyIdleTimeoutMs', 'inferenceIdleTimeoutMs', 'inferenceTimeoutMs'] as const) if (!Number.isSafeInteger(limits[key]) || limits[key] <= 0 || limits[key] > localOllamaHttpLimits[key]) throw new LocalOllamaHttpError('invalid_request');
  return async (input, init) => {
    let request: Request, url: URL;
    try {
      url = new URL(input instanceof Request ? input.url : String(input));
      if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || url.hash || (init?.redirect !== undefined && init.redirect !== 'error')) throw new Error();
      request = new Request(input, { ...init, redirect: 'error' });
      let headerBytes = 0;
      for (const [name, value] of request.headers) { if (!allowedHeaders.has(name)) throw new Error(); headerBytes += Buffer.byteLength(name) + Buffer.byteLength(value); }
      if (headerBytes > localOllamaHttpLimits.headerBytes) throw new Error();
    } catch { throw new LocalOllamaHttpError('invalid_request'); }
    if (request.signal.aborted) throw new LocalOllamaHttpError('aborted');
    const controller = new AbortController();
    let outgoing: ClientRequest | undefined, incoming: IncomingMessage | undefined, failure: LocalOllamaHttpError | undefined;
    let idleTimer: NodeJS.Timeout | undefined, headersReceived = false, abortResponse: (() => void) | undefined;
    let rejectPending: ((error: LocalOllamaHttpError) => void) | undefined;
    const clearTimers = () => { clearTimeout(headerTimer); if (idleTimer) clearTimeout(idleTimer); if (inferenceTimer) clearTimeout(inferenceTimer); };
    const cleanup = () => { clearTimers(); abortResponse = undefined; request.signal.removeEventListener('abort', abort); };
    const fail = (error: LocalOllamaHttpError) => {
      failure ??= error; controller.abort(); abortResponse?.(); incoming?.destroy(failure); outgoing?.destroy(failure); rejectPending?.(failure);
      if (!incoming) cleanup();
    };
    const abort = () => fail(new LocalOllamaHttpError('aborted'));
    const headerTimer = setTimeout(() => fail(new LocalOllamaHttpError('headers_timeout')), limits.headersTimeoutMs); headerTimer.unref();
    const inferenceTimer = url.pathname === '/api/chat' ? setTimeout(() => fail(new LocalOllamaHttpError('inference_timeout')), limits.inferenceTimeoutMs) : undefined; inferenceTimer?.unref();
    request.signal.addEventListener('abort', abort, { once: true });
    try {
      const body = await finiteBody(request, controller.signal);
      if (controller.signal.aborted) throw failure ?? new LocalOllamaHttpError('aborted');
      return await new Promise<Response>((resolve, reject) => {
        rejectPending = reject;
        outgoing = httpRequest({ hostname: '127.0.0.1', family: 4, port: Number(url.port), path: url.pathname + url.search, method: request.method, agent: false, maxHeaderSize: localOllamaHttpLimits.headerBytes, headers: { ...Object.fromEntries(request.headers), ...(body ? { 'content-length': String(body.length) } : {}), connection: 'close' } }, response => {
          incoming = response; headersReceived = true; clearTimeout(headerTimer);
          response.on('error', () => { failure ??= new LocalOllamaHttpError('response_failed'); abortResponse?.(); });
          response.once('end', clearTimers); response.once('close', () => { clearTimers(); if (!response.complete) { failure ??= new LocalOllamaHttpError('response_failed'); abortResponse?.(); } });
          const status = response.statusCode ?? 0;
          if (status >= 300 && status < 400) { fail(new LocalOllamaHttpError('redirect_rejected')); return; }
          if (status < 200 || status > 599) { fail(new LocalOllamaHttpError('response_failed')); return; }
          const idleMs = url.pathname === '/api/chat' ? limits.inferenceIdleTimeoutMs : limits.bodyIdleTimeoutMs;
          const progress = () => { if (idleTimer) clearTimeout(idleTimer); idleTimer = setTimeout(() => fail(new LocalOllamaHttpError('body_idle_timeout')), idleMs); idleTimer.unref(); };
          response.on('data', progress); progress();
          const headers = new Headers();
          for (let i = 0; i < response.rawHeaders.length; i += 2) headers.append(response.rawHeaders[i]!, response.rawHeaders[i + 1]!);
          if (request.method === 'HEAD' || status === 204 || status === 205) { response.once('end', cleanup); response.once('close', cleanup); response.resume(); resolve(new Response(null, { status, headers })); return; }
          const reader = (Readable.toWeb(response) as ReadableStream<Uint8Array>).getReader(); let closed = false, released = false;
          const releaseReader = () => { if (!released) { released = true; reader.releaseLock(); } };
          const cancelReader = async () => { await reader.cancel().catch(() => {}); releaseReader(); };
          const stream = new ReadableStream<Uint8Array>({
            start(destination) { abortResponse = () => { if (closed) return; closed = true; destination.error(failure ?? new LocalOllamaHttpError('response_failed')); void cancelReader().then(cleanup).catch(cleanup); }; },
            async pull(destination) {
              try { const next = await reader.read(); if (closed) return; if (next.done) { closed = true; releaseReader(); destination.close(); cleanup(); } else destination.enqueue(next.value); }
              catch { if (!closed) { closed = true; releaseReader(); destination.error(failure ?? new LocalOllamaHttpError('response_failed')); cleanup(); } }
            },
            async cancel() {
              closed = true; fail(new LocalOllamaHttpError('aborted'));
              await cancelReader(); cleanup();
            },
          });
          resolve(new Response(stream, { status, headers }));
        });
        outgoing.on('error', () => { const error = failure ?? new LocalOllamaHttpError(headersReceived ? 'response_failed' : 'connection_failed'); failure = error; if (!headersReceived) { reject(error); cleanup(); } else incoming?.destroy(error); });
        outgoing.on('upgrade', (_response, socket) => { socket.destroy(); fail(new LocalOllamaHttpError('response_failed')); });
        outgoing.once('close', () => { if (!headersReceived) { reject(failure ?? new LocalOllamaHttpError('connection_failed')); cleanup(); } });
        if (controller.signal.aborted) { fail(failure ?? new LocalOllamaHttpError('aborted')); return; }
        outgoing.end(body);
      });
    } catch (error) { cleanup(); if (failure) throw failure; if (error instanceof LocalOllamaHttpError) throw error; throw new LocalOllamaHttpError('invalid_request'); }
  };
}

export const fetchLocalOllama = createLocalOllamaFetcher();
