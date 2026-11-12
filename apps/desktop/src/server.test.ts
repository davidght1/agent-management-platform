import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../office-api/src/app.js';
import { createTestDatabase } from '../../office-api/tests/d1-adapter.js';
import { createDesktopHttpServer, type DesktopHttpServer } from './server.js';

describe('desktop loopback capability host', () => {
  let directory: string;
  let server: DesktopHttpServer;
  let database: ReturnType<typeof createTestDatabase>;
  const ownerId = 'local-desktop-test-owner';
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'office-http-'));
    const webDirectory = join(directory, 'web');
    await mkdir(join(webDirectory, 'assets'), { recursive: true });
    await writeFile(join(webDirectory, 'index.html'), '<!doctype html><html><body>Local office</body></html>');
    await writeFile(join(webDirectory, 'assets/app.js'), 'window.appLoaded=true;');
    database = createTestDatabase();
    const office = createApp({ start: async () => { throw new Error('These host tests never start a provider.'); } });
    server = await createDesktopHttpServer({ webDirectory, office: { fetch: request => office.fetch(request, { DB: database.db }) }, identity: { id: ownerId, name: 'Local test user' } });
  });
  afterEach(async () => { await server?.close(); database?.close(); await rm(directory, { recursive: true, force: true }); });

  const headers = () => ({ cookie: `${server.cookieName}=${server.sessionToken}`, origin: server.origin });
  const call = (path: string, method = 'GET', body?: unknown, extra: Record<string, string> = {}) => fetch(server.origin + path, { method, headers: { ...headers(), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

  it('requires the unpredictable capability for assets and APIs and never trusts a forged owner header', async () => {
    for (const path of ['/', '/assets/app.js', '/api/session']) {
      const response = await fetch(server.origin + path, { headers: { 'oai-authenticated-user-id': ownerId } });
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain(server.sessionToken);
    }
    const spoofed = await call('/api/session', 'GET', undefined, { 'oai-authenticated-user-id': 'foreign-owner', 'oai-authenticated-user-email': 'foreign@example.com' });
    expect(await spoofed.json()).toMatchObject({ user: { id: ownerId, name: 'Local test user', email: 'local@desktop.invalid' } });
    expect((await call('/api/session', 'GET', undefined, { cookie: `${server.cookieName}=${'f'.repeat(64)}` })).status).toBe(401);
    expect((await call('/api/session', 'GET', undefined, { cookie: `${server.cookieName}=${server.sessionToken}; ${server.cookieName}=${server.sessionToken}` })).status).toBe(401);
  });

  it('rejects cross-origin, null-origin and origin-less mutations even with the capability', async () => {
    expect((await call('/api/projects', 'POST', { name: 'No external action' }, { origin: 'https://external.test' })).status).toBe(403);
    expect((await call('/api/projects', 'POST', { name: 'No opaque action' }, { origin: 'null' })).status).toBe(403);
    const noOrigin = await fetch(server.origin + '/api/projects', { method: 'POST', headers: { cookie: headers().cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'No origin' }) });
    expect(noOrigin.status).toBe(403);
    expect((await call('/api/session', 'GET', undefined, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect(database.sqlite.prepare('SELECT count(*) AS n FROM projects').get()!.n).toBe(0);
  });

  it('rejects an oversized upload without passing its body into the office API', async () => {
    const response = await call('/api/projects', 'POST', { name: 'x'.repeat(1024 * 1024 + 1) });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: { code: 'body_too_large' } });
    expect(database.sqlite.prepare('SELECT count(*) AS n FROM projects').get()!.n).toBe(0);
  });

  it('serves a real local office, exact assets and an independently sandboxed interactive result', async () => {
    const home = await call('/');
    expect(home.status).toBe(200);
    expect(await home.text()).toContain('Local office');
    expect(home.headers.get('content-security-policy')).toContain("script-src 'self';");
    expect(home.headers.get('content-security-policy')).toContain("frame-src 'self' https:");
    expect(await (await call('/assets/app.js')).text()).toBe('window.appLoaded=true;');
    const created = await call('/api/projects', 'POST', { name: 'Actual local office', template: 'blank' });
    expect(created.status).toBe(201);
    const { project } = await created.json() as { project: { id: string } };
    expect(database.sqlite.prepare('SELECT owner_id FROM projects WHERE id=?').get(project.id)!.owner_id).toBe(ownerId);
    const html = '<!doctype html><html><body><button>Try</button><script>document.querySelector("button").onclick=()=>document.body.dataset.worked="yes"</script></body></html>';
    const saved = await call(`/api/projects/${project.id}/results`, 'POST', { title: 'Local interactive app', kind: 'code', content: html });
    expect(saved.status).toBe(201);
    const { result } = await saved.json() as { result: { id: string; updatedAt: string } };
    const preview = await call(`/api/projects/${project.id}/results/${result.id}/preview?version=${encodeURIComponent(result.updatedAt)}`);
    expect(preview.status).toBe(200);
    const served = await preview.text();
    expect(served).toMatch(/^<!doctype html><script data-office-preview-runtime>/);
    expect(served).toContain(html.slice('<!doctype html>'.length));
    const stored = await call(`/api/projects/${project.id}/results/${result.id}`);
    expect((await stored.json() as { result: { content: string } }).result.content).toBe(html);
    expect(preview.headers.get('content-security-policy')).toContain("sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline'");
    expect(preview.headers.get('content-security-policy')).not.toContain('allow-same-origin');
    expect((await call('/mcp')).status).toBe(404);
  });

  it('rejects a DNS-rebinding Host value and raw traversal rather than reading local files', async () => {
    async function raw(path: string, host = new URL(server.origin).host) {
      return new Promise<{ status: number; body: string }>((done, reject) => {
        const request = httpRequest(server.origin + '/', { path, headers: { Host: host, Cookie: headers().cookie } }, response => {
          let body = ''; response.on('data', chunk => { body += String(chunk); }); response.on('end', () => done({ status: response.statusCode!, body }));
        });
        request.once('error', reject); request.end();
      });
    }
    expect((await raw('/api/session', 'evil.example')).status).toBe(401);
    await writeFile(join(directory, 'outside.txt'), 'PRIVATE OUTSIDE MARKER');
    for (const path of ['/../outside.txt', '/%2e%2e/outside.txt', '/%2e%2e%2foutside.txt', '/assets/%5c..%5coutside.txt', '/%00file']) {
      const result = await raw(path); expect(result.status).toBe(400); expect(result.body).not.toContain('PRIVATE OUTSIDE MARKER');
    }
    if (process.platform !== 'win32') {
      await symlink(join(directory, 'outside.txt'), join(directory, 'web', 'outside.txt'));
      const response = await call('/outside.txt'); expect(response.status).toBe(404); expect(await response.text()).not.toContain('PRIVATE OUTSIDE MARKER');
    }
  });
});
