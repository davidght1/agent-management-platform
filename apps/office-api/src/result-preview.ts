import type { Hono } from 'hono';
import { z } from 'zod';
import { OfficeStore } from './store.js';
import { ApiFault, type OfficeHonoEnv } from './types.js';
import { readPreviewSource } from './preview-state.js';
import { buildPreviewDocument } from './preview-bootstrap.js';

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
    const version = c.req.query('version');
    const result = await readPreviewSource(store, projectId.data, resultId.data);
    if (version !== undefined && version !== result.updatedAt) throw new ApiFault(409, 'result_changed', 'This result changed. Refresh Results before opening its preview.');
    const expectedSource = c.req.query('sourceHash');
    if (expectedSource !== undefined && expectedSource !== result.state.sourceHash) throw new ApiFault(409, 'preview_source_changed', 'This result changed. Refresh Results before opening its preview.');
    const html = result.kind === 'code' ? singleFileHtml(result.content) : null;
    if (!html) throw new ApiFault(400, 'result_preview_unavailable', 'Only a saved single-file HTML code result has an interactive preview.');
    const suppliedNonce = c.req.query('previewNonce');
    if (suppliedNonce !== undefined && !/^[a-zA-Z0-9_-]{16,128}$/.test(suppliedNonce)) throw new ApiFault(400, 'invalid_preview_nonce', 'Refresh Results before opening this preview.');
    const document = buildPreviewDocument(html, { ...result.state, nonce: suppliedNonce ?? crypto.randomUUID(), parentOrigin: new URL(c.req.url).origin });
    return c.body(document, 200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': previewPolicy,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-DNS-Prefetch-Control': 'off',
      'Referrer-Policy': 'no-referrer',
    });
  });
}
