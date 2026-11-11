import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { Readable } from 'node:stream';

export const DESKTOP_COOKIE_NAME = 'amp_desktop_session';
const maximumBodyBytes = 1024 * 1024;
const assetPolicy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self' https:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'";
const mimeTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

export interface DesktopHttpOptions {
  webDirectory: string;
  office: { fetch(request: Request): Promise<Response> };
  identity: { id: string; name: string; email?: string };
  /** Test injection only; production creates an unpredictable fresh process capability. */
  token?: string;
}

export interface DesktopHttpServer {
  origin: string;
  url: string;
  sessionToken: string;
  cookieName: typeof DESKTOP_COOKIE_NAME;
  close(): Promise<void>;
}

function sameToken(value: string | undefined, expected: string): boolean {
  if (!value || !/^[a-f0-9]{64}$/i.test(value) || value.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(value), Buffer.from(expected));
}

function cookieValue(cookie: string | undefined): string | undefined {
  if (!cookie || cookie.length > 8192) return undefined;
  const matches = cookie.split(';').map(value => value.trim()).filter(value => value.startsWith(`${DESKTOP_COOKIE_NAME}=`));
  return matches.length === 1 ? matches[0]!.slice(DESKTOP_COOKIE_NAME.length + 1) : undefined;
}

function jsonError(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

async function requestBody(request: IncomingMessage): Promise<Uint8Array | undefined> {
  if (request.method === 'GET' || request.method === 'HEAD') return undefined;
  const chunks: Buffer[] = [];
  let length = 0, tooLarge = false;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    length += bytes.length;
    if (length > maximumBodyBytes) { tooLarge = true; chunks.length = 0; }
    if (!tooLarge) chunks.push(bytes);
  }
  if (tooLarge) throw new Error('body-limit');
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

function decodedPath(target: string): string | null {
  try {
    if (!target.startsWith('/') || target.startsWith('//')) return null;
    const pathname = decodeURIComponent(target.split('?')[0]!);
    if (pathname.includes('\\') || Array.from(pathname).some(character => character.charCodeAt(0) < 32) || pathname.split('/').some(part => part === '.' || part === '..')) return null;
    return pathname;
  } catch { return null; }
}

async function staticResponse(webRoot: string, pathname: string, method: string): Promise<Response> {
  if (!['GET', 'HEAD'].includes(method)) return jsonError(405, 'method_not_allowed', 'Use a read request for application files.');
  const requested = pathname === '/' ? '/index.html' : pathname;
  let filename = resolve(webRoot, '.' + requested);
  const contained = (value: string) => { const path = relative(webRoot, value); return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')); };
  if (!contained(filename)) return jsonError(404, 'not_found', 'Application file not found.');
  try {
    if (!(await stat(filename)).isFile()) return jsonError(404, 'not_found', 'Application file not found.');
  } catch {
    if (extname(pathname)) return jsonError(404, 'not_found', 'Application file not found.');
    filename = resolve(webRoot, 'index.html');
  }
  try {
    const canonical = await realpath(filename);
    if (!contained(canonical)) return jsonError(404, 'not_found', 'Application file not found.');
    const bytes = method === 'HEAD' ? null : await readFile(canonical);
    return new Response(bytes, { headers: {
      'Content-Type': mimeTypes[extname(canonical).toLowerCase()] ?? 'application/octet-stream',
      'Content-Security-Policy': assetPolicy,
      'Cache-Control': pathname.startsWith('/assets/') ? 'private, max-age=31536000, immutable' : 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    } });
  } catch { return jsonError(404, 'not_found', 'Application file not found.'); }
}

async function writeResponse(response: Response, outgoing: ServerResponse, method: string) {
  outgoing.statusCode = response.status;
  response.headers.forEach((value, name) => outgoing.setHeader(name, value));
  if (method === 'HEAD' || !response.body) { outgoing.end(); return; }
  await new Promise<void>((done, reject) => {
    const body = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream);
    body.once('error', reject); outgoing.once('error', reject); outgoing.once('finish', done); body.pipe(outgoing);
  });
}

/** Only the BrowserWindow possessing this process's HttpOnly cookie can use the API. */
export async function createDesktopHttpServer(options: DesktopHttpOptions): Promise<DesktopHttpServer> {
  const sessionToken = options.token ?? randomBytes(32).toString('hex');
  if (!/^[a-f0-9]{64}$/i.test(sessionToken)) throw new Error('Invalid desktop session capability.');
  const webRoot = await realpath(resolve(options.webDirectory));
  let origin = '', host = '';
  const server = createServer(async (incoming, outgoing) => {
    try {
      let response: Response;
      const method = incoming.method ?? 'GET';
      if (incoming.headers.host !== host || !sameToken(cookieValue(incoming.headers.cookie), sessionToken)) {
        response = jsonError(401, 'desktop_session_required', 'Open this workspace from the desktop application.');
      } else if (incoming.headers.origin !== undefined && incoming.headers.origin !== origin || !['GET', 'HEAD'].includes(method) && incoming.headers.origin !== origin) {
        response = jsonError(403, 'desktop_origin_required', 'This action must come from the local desktop workspace.');
      } else if (incoming.headers['sec-fetch-site'] === 'cross-site') {
        response = jsonError(403, 'desktop_origin_required', 'This request must come from the local desktop workspace.');
      } else if (Number(incoming.headers['content-length'] ?? 0) > maximumBodyBytes) {
        incoming.resume();
        response = jsonError(413, 'body_too_large', 'The request is too large.');
      } else {
        const pathname = decodedPath(incoming.url ?? '/');
        if (pathname === null) response = jsonError(400, 'invalid_path', 'The requested path is invalid.');
        else if (pathname.startsWith('/api/')) {
          const headers = new Headers();
          for (const [name, value] of Object.entries(incoming.headers)) {
            if (name.startsWith('oai-') || ['authorization', 'cookie', 'host', 'content-length', 'connection', 'transfer-encoding'].includes(name) || value === undefined) continue;
            if (Array.isArray(value)) headers.set(name, value.join(', ')); else headers.set(name, value);
          }
          headers.set('oai-authenticated-user-id', options.identity.id);
          headers.set('oai-authenticated-user-email', options.identity.email ?? 'local@desktop.invalid');
          headers.set('oai-authenticated-user-full-name', options.identity.name);
          const body = await requestBody(incoming);
          const target = new URL(incoming.url ?? '/', origin);
          response = await options.office.fetch(new Request(target, { method, headers, ...(body === undefined ? {} : { body: body as BodyInit }) }));
        } else if (pathname === '/mcp') response = jsonError(404, 'not_found', 'No public desktop MCP endpoint is exposed.');
        else response = await staticResponse(webRoot, pathname, method);
      }
      await writeResponse(response, outgoing, method);
    } catch (error) {
      if (outgoing.headersSent) { outgoing.destroy(); return; }
      const tooLarge = error instanceof Error && error.message === 'body-limit';
      await writeResponse(jsonError(tooLarge ? 413 : 500, tooLarge ? 'body_too_large' : 'desktop_request_failed', tooLarge ? 'The request is too large.' : 'The local workspace could not complete this request.'), outgoing, incoming.method ?? 'GET');
    }
  });
  server.requestTimeout = 30_000; server.headersTimeout = 10_000; server.keepAliveTimeout = 5_000;
  await new Promise<void>((ready, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', ready); });
  const address = server.address();
  if (!address || typeof address === 'string') { server.close(); throw new Error('Could not start the local workspace.'); }
  host = `127.0.0.1:${address.port}`; origin = `http://${host}`;
  return {
    origin, url: origin + '/', sessionToken, cookieName: DESKTOP_COOKIE_NAME,
    async close() { await new Promise<void>((done, reject) => { server.close(error => error ? reject(error) : done()); server.closeAllConnections(); }); },
  };
}
