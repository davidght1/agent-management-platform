import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, ProjectDetail, ProjectResult } from '@amp/office-contracts';
import { createApp } from '../src/app.js';
import { serveAsset } from '../src/assets.js';
import type { OfficeEnv } from '../src/types.js';
import { createTestDatabase } from './d1-adapter.js';

const html = '<!doctype html><html lang="he" dir="rtl"><head><style>body{color:#123}</style></head><body><button id="try">Try</button><script>document.querySelector("button").onclick=()=>{document.body.dataset.clicked="yes"}</script></body></html>';

describe('owner-authenticated isolated result documents', () => {
  let database: ReturnType<typeof createTestDatabase>;
  let env: OfficeEnv;
  let app: ReturnType<typeof createApp>;
  let start: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    database = createTestDatabase();
    env = { DB: database.db, OFFICE_ENCRYPTION_KEY: 'not-a-preview-document-secret' };
    start = vi.fn(async () => { throw new Error('Previewing a result must not start a model'); });
    app = createApp({ start });
  });
  afterEach(() => { database.close(); vi.unstubAllGlobals(); });

  async function call(path: string, method = 'GET', input?: unknown, owner: string | null = 'owner-a') {
    return app.request(`https://office.test${path}`, {
      method,
      headers: { ...(owner === null ? {} : { 'oai-authenticated-user-id': owner }), ...(input === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    }, env);
  }
  async function office(owner = 'owner-a') {
    const response = await call('/api/projects', 'POST', { name: 'Private preview', goal: 'PRIVATE PROJECT GOAL', template: 'blank' }, owner);
    expect(response.status).toBe(201);
    return (await response.json() as { project: Project }).project;
  }
  async function result(projectId: string, content = html, kind: ProjectResult['kind'] = 'code', owner = 'owner-a') {
    const response = await call(`/api/projects/${projectId}/results`, 'POST', { title: 'Interactive product', content, kind }, owner);
    expect(response.status).toBe(201);
    return (await response.json() as { result: ProjectResult }).result;
  }
  const path = (saved: ProjectResult) => `/api/projects/${saved.projectId}/results/${saved.id}/preview`;

  it('serves the exact saved HTML with its own opaque sandbox policy and no control-plane data', async () => {
    const saved = await result((await office()).id);
    const response = await call(`${path(saved)}?version=${encodeURIComponent(saved.updatedAt)}`);
    expect(response.status).toBe(200);
    expect((await response.text()).replace(/<script data-office-preview-runtime>[\s\S]*?<\/script>/, '')).toBe(html);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('x-dns-prefetch-control')).toBe('off');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    const policy = response.headers.get('content-security-policy')!;
    expect(policy).toBe("sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
    expect(policy).not.toContain('allow-same-origin');
    expect(policy).not.toContain('unsafe-eval');
    expect(start).not.toHaveBeenCalled();
    // Direct navigation receives the same response-level sandbox; isolation does
    // not depend on the caller remembering an iframe sandbox attribute.
    const direct = await call(path(saved));
    expect(direct.headers.get('content-security-policy')).toBe(policy);
    expect((await direct.text()).replace(/<script data-office-preview-runtime>[\s\S]*?<\/script>/, '')).toBe(html);
  });

  it('unwraps one whole HTML fence and permits an html-root document', async () => {
    const project = await office();
    for (const source of [`\n\`\`\`html\n${html}\n\`\`\`\n`, '<html><body><script>document.body.textContent="Rendered"</script></body></html>']) {
      const saved = await result(project.id, source);
      const response = await call(path(saved));
      expect(response.status).toBe(200);
      expect((await response.text()).replace(/<script data-office-preview-runtime>[\s\S]*?<\/script>/, '')).toBe(source.startsWith('\n') ? html : source);
    }
  });

  it('previews one explained HTML app while preserving the exact source run, saved artifact and storage hash', async () => {
    const project = await office();
    const detail = await (await call(`/api/projects/${project.id}`)).json() as ProjectDetail;
    const workerId = detail.workers[0]!.id, runId = crypto.randomUUID(), now = new Date().toISOString();
    const source = `\nHere is the complete application:\n\n\`\`\`html\n${html}\n\`\`\`\n\nTry Add before accepting this version.\n`;
    database.sqlite.prepare(`INSERT INTO runs (id,project_id,worker_id,request_id,provider,runtime,model,status,output,error,created_at,finished_at) VALUES (?,?,?,?,'openai','chat','test-model','completed',?,NULL,?,?)`).run(runId, project.id, workerId, crypto.randomUUID(), source, now, now);
    const created = await call(`/api/projects/${project.id}/results`, 'POST', { title: 'Explained HTML app', kind: 'code', runId });
    expect(created.status).toBe(201);
    const saved = (await created.json() as { result: ProjectResult }).result;
    expect(saved).toMatchObject({ content: source, runId, workerId, status: 'draft' });
    const stateResponse = await call(`/api/projects/${project.id}/results/${saved.id}/preview-state`);
    const { state } = await stateResponse.json() as { state: { sourceHash: string } };
    const row = database.sqlite.prepare('SELECT content,run_id,preview_source_revision FROM project_results WHERE id=?').get(saved.id) as { content: string; run_id: string; preview_source_revision: number };
    const rawHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(['code', source, row.preview_source_revision])))), byte => byte.toString(16).padStart(2, '0')).join('');
    expect(state.sourceHash).toBe(rawHash);
    const response = await call(`${path(saved)}?version=${encodeURIComponent(saved.updatedAt)}&sourceHash=${state.sourceHash}`);
    expect(response.status).toBe(200);
    expect((await response.text()).replace(/<script data-office-preview-runtime>[\s\S]*?<\/script>/, '')).toBe(html);
    expect(response.headers.get('content-security-policy')).toContain("sandbox allow-scripts allow-forms;");
    expect(response.headers.get('content-security-policy')).not.toContain('allow-same-origin');
    expect(row).toMatchObject({ content: source, run_id: runId });
    expect(database.sqlite.prepare('SELECT output FROM runs WHERE id=?').get(runId)).toEqual({ output: source });
    expect((await (await call(`/api/projects/${project.id}/results/${saved.id}`)).json() as { result: ProjectResult }).result).toMatchObject({ content: source, runId, updatedAt: saved.updatedAt });
    expect(start).not.toHaveBeenCalled();
  });

  it('permits local submit handlers while keeping form navigation and network access blocked', async () => {
    const source = '<!doctype html><html><body><form action="https://example.com/submit"><input name="task"><button>Add</button></form><output></output><script>document.querySelector("form").onsubmit=event=>{event.preventDefault();document.querySelector("output").textContent="Added locally"}</script></body></html>';
    const saved = await result((await office()).id, source);
    const response = await call(path(saved));
    expect(response.status).toBe(200);
    expect((await response.text()).replace(/<script data-office-preview-runtime>[\s\S]*?<\/script>/, '')).toBe(source);
    const policy = response.headers.get('content-security-policy')!;
    expect(policy.split(';')[0]).toBe('sandbox allow-scripts allow-forms');
    expect(policy).toContain("form-action 'none'");
    expect(policy).toContain("connect-src 'none'");
    expect(policy).toContain("default-src 'none'");
    expect(policy).not.toContain('allow-same-origin');
    expect(policy).not.toContain('allow-top-navigation');
    expect(policy).not.toContain('allow-popups');
    expect(start).not.toHaveBeenCalled();
  });

  it('requires the trusted identity and hides foreign owners, other offices and malformed IDs', async () => {
    const project = await office(), otherProject = await office(), saved = await result(project.id);
    const unsigned = await call(path(saved), 'GET', undefined, null);
    expect(unsigned.status).toBe(401);
    expect(await unsigned.json()).toMatchObject({ error: { code: 'sign_in_required' } });
    for (const response of [
      await call(path(saved), 'GET', undefined, 'owner-b'),
      await call(`/api/projects/${otherProject.id}/results/${saved.id}/preview`),
      await call(`/api/projects/not-a-project/results/${saved.id}/preview`),
      await call(`/api/projects/${project.id}/results/not-a-result/preview`),
      await call(`${path(saved)}?version=${encodeURIComponent(saved.updatedAt)}`, 'GET', undefined, 'owner-b'),
    ]) {
      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toMatch(/^application\/json/);
      expect(await response.text()).not.toContain('<html');
    }
  });

  it('never executes reports, documents, SVG, fragments, source files or ambiguous/incomplete explained code', async () => {
    const project = await office();
    const sources: Array<{ content: string; kind: ProjectResult['kind'] }> = [
      { content: html, kind: 'report' }, { content: html, kind: 'document' }, { content: html, kind: 'other' },
      { content: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', kind: 'code' },
      { content: '<button onclick="alert(1)">Fragment</button>', kind: 'code' },
      { content: 'export const answer = 42;', kind: 'code' },
      { content: `\`\`\`html\n${html}\n\`\`\`\n\`\`\`css\nbody{color:red}\n\`\`\``, kind: 'code' },
      { content: `Two apps:\n\`\`\`html\n${html}\n\`\`\`\n\`\`\`html\n${html}\n\`\`\``, kind: 'code' },
      { content: `Separate files:\n\`\`\`html\n${html}\n\`\`\`\n\`\`\`css\nbody{color:red}\n\`\`\``, kind: 'code' },
      { content: `Two documents:\n\`\`\`html\n${html}${html}\n\`\`\``, kind: 'code' },
      { content: `Missing closing fence:\n\`\`\`html\n${html}`, kind: 'code' },
      { content: `Incomplete document:\n\`\`\`html\n<!doctype html><html><body>Not finished\n\`\`\``, kind: 'code' },
      { content: `Unclosed script:\n\`\`\`html\n<html><body><script>stillGenerating()\n</body></html>\n\`\`\``, kind: 'code' },
      { content: `\`\`\`svg\n${html}\n\`\`\``, kind: 'code' },
    ];
    for (const source of sources) {
      const saved = await result(project.id, source.content, source.kind);
      const response = await call(path(saved));
      expect(response.status).toBe(400);
      expect(response.headers.get('content-type')).toMatch(/^application\/json/);
      expect(await response.json()).toMatchObject({ error: { code: 'result_preview_unavailable' } });
    }
  });

  it('rejects a stale artifact version rather than silently showing revised code', async () => {
    const saved = await result((await office()).id);
    const response = await call(`/api/projects/${saved.projectId}/results/${saved.id}`, 'PATCH', { content: html.replace('Try</button>', 'Revised</button>'), expectedUpdatedAt: saved.updatedAt });
    expect(response.status).toBe(200);
    const revised = (await response.json() as { result: ProjectResult }).result;
    const stale = await call(`${path(saved)}?version=${encodeURIComponent(saved.updatedAt)}`);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: 'result_changed' } });
    const current = await call(`${path(saved)}?version=${encodeURIComponent(revised.updatedAt)}`);
    expect(current.status).toBe(200);
    expect((await current.text()).replace(/<script data-office-preview-runtime>[\s\S]*?<\/script>/, '')).toBe(revised.content);
  });

  it('keeps the parent app script policy strict while allowing isolated children and HTTPS website previews', async () => {
    vi.stubGlobal('__OFFICE_ASSETS__', { '/index.html': { body: '<html><body>Control panel</body></html>', contentType: 'text/html; charset=utf-8' } });
    const parent = serveAsset(new Request('https://office.test/'))!;
    expect(parent.status).toBe(200);
    const policy = parent.headers.get('content-security-policy')!;
    expect(policy).toContain("script-src 'self';");
    expect(policy).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(policy).toContain("frame-src 'self' https:;");
    expect(policy).toContain("object-src 'none'");
    expect(serveAsset(new Request('https://office.test/api/projects/preview'))).toBeNull();
  });
});
