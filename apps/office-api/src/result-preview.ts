import type { Hono } from 'hono';
import { z } from 'zod';
import { OfficeStore } from './store.js';
import { ApiFault, type OfficeHonoEnv } from './types.js';

// This response is a separate document: srcDoc would inherit the control panel's
// script-src 'self' policy and prevent a saved single-file app from running.
// allow-forms lets in-document submit handlers run; form-action still prevents
// native submissions from sending data or navigating to a network destination.
const previewPolicy = "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

/** Keep the same single-file HTML boundary as the Results view. */
function singleFileHtml(content: string): string | null {
  const trimmed = content.trim();
  if (/^(?:<!doctype\s+html\b|<html\b)/i.test(trimmed)) return trimmed;
  const fenced = trimmed.match(/^```html\s*\n([\s\S]*?)\n```$/i)?.[1]?.trim();
  return fenced && /^(?:<!doctype\s+html\b|<html\b)/i.test(fenced) ? fenced : null;
}

export function registerResultPreviewRoutes(app: Hono<OfficeHonoEnv>) {
  app.get('/api/projects/:projectId/results/:resultId/preview', async c => {
    const projectId = z.string().uuid().safeParse(c.req.param('projectId'));
    const resultId = z.string().uuid().safeParse(c.req.param('resultId'));
    if (!projectId.success || !resultId.success) throw new ApiFault(404, 'not_found', 'The requested result was not found.');
    const store = new OfficeStore(c.env.DB, c.get('user').id);
    // The trusted Sites identity and both owner/project predicates apply even
    // when a preview URL is opened directly or a version parameter is changed.
    const result = await store.first('SELECT r.kind,r.content,r.updated_at FROM project_results r JOIN projects p ON p.id=r.project_id WHERE r.id=? AND r.project_id=? AND p.owner_id=?', [resultId.data, projectId.data, store.ownerId]);
    if (!result) throw new ApiFault(404, 'not_found', 'Result not found in this office.');
    const version = c.req.query('version');
    if (version !== undefined && version !== String(result.updated_at)) throw new ApiFault(409, 'result_changed', 'This result changed. Refresh Results before opening its preview.');
    const html = result.kind === 'code' ? singleFileHtml(String(result.content ?? '')) : null;
    if (!html) throw new ApiFault(400, 'result_preview_unavailable', 'Only a saved single-file HTML code result has an interactive preview.');
    return c.body(html, 200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': previewPolicy,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
  });
}
