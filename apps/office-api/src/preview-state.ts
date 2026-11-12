import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { OfficeStore, stamp, type Row } from './store.js';
import { ApiFault, type OfficeHonoEnv } from './types.js';

export const PREVIEW_STATE_MAX_BYTES = 262_144;
const encoder = new TextEncoder();
type PreviewData = Record<string, string>;
export interface PreviewState {
  resultId: string;
  revision: number;
  data: PreviewData;
  sourceHash: string;
}
export interface PreviewStateResponse { state: PreviewState; }
export interface PreviewSource { state: PreviewState; content: string; kind: string; updatedAt: string; }
type OfficeContext = Context<OfficeHonoEnv>;

function validData(value: unknown): value is PreviewData {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= 256 && entries.every(([key, item]) => typeof item === 'string' && encoder.encode(key).length <= 512 && encoder.encode(item).length <= 131_072)
    && encoder.encode(JSON.stringify(value)).length <= PREVIEW_STATE_MAX_BYTES;
}
const putState = z.object({
  expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1),
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  // Preserve valid Storage keys such as __proto__ as ordinary own JSON fields.
  // Do not merge this untrusted map into an object or execute any of its values.
  data: z.custom<PreviewData>(validData),
}).strict();

function pathId(c: OfficeContext, key: string): string {
  const value = z.string().uuid().safeParse(c.req.param(key));
  if (!value.success) throw new ApiFault(404, 'not_found', 'Result not found in this office.');
  return value.data;
}
async function ownedSource(store: OfficeStore, projectId: string, resultId: string, requireCode = true) {
  const row = await store.first(`SELECT r.kind,r.content,r.updated_at,r.preview_source_revision,s.source_hash AS stored_source_hash,s.revision AS state_revision,s.state_json
    FROM project_results r JOIN projects p ON p.id=r.project_id LEFT JOIN result_preview_state s ON s.project_id=r.project_id AND s.result_id=r.id
    WHERE r.id=? AND r.project_id=? AND p.owner_id=?`, [resultId, projectId, store.ownerId]);
  if (!row) throw new ApiFault(404, 'not_found', 'Result not found in this office.');
  if (requireCode && row.kind !== 'code') throw new ApiFault(400, 'result_preview_unavailable', 'Saved preview data is available only for code results.');
  return row;
}
async function sourceHash(row: Row): Promise<string> {
  const value = JSON.stringify([String(row.kind), String(row.content), Number(row.preview_source_revision)]);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))), byte => byte.toString(16).padStart(2, '0')).join('');
}
const sourceConflict = () => new ApiFault(409, 'preview_source_changed', 'The result source changed. Reload this preview before changing its saved data.');
const stateConflict = () => new ApiFault(409, 'preview_state_changed', 'Preview data changed in another view. Your changes were not saved. Reload this preview before editing its saved data.');

/** Shared with the HTML preview route; never gives the opaque frame API credentials. */
export async function readPreviewState(store: OfficeStore, projectId: string, resultId: string, expectedUpdatedAt?: string): Promise<PreviewState> {
  return (await readPreviewSource(store, projectId, resultId, expectedUpdatedAt)).state;
}

/** One joined snapshot binds embedded storage and its capability hash to the exact served HTML. */
export async function readPreviewSource(store: OfficeStore, projectId: string, resultId: string, expectedUpdatedAt?: string): Promise<PreviewSource> {
  const row = await ownedSource(store, projectId, resultId);
  if (expectedUpdatedAt !== undefined && row.updated_at !== expectedUpdatedAt) throw sourceConflict();
  const hash = await sourceHash(row);
  const revision = Number(row.state_revision ?? 0);
  let data: PreviewData = {};
  if (row.stored_source_hash === hash && typeof row.state_json === 'string') {
    const parsed: unknown = JSON.parse(row.state_json);
    if (!validData(parsed)) throw new ApiFault(500, 'preview_state_invalid', 'The saved preview data could not be loaded.');
    data = parsed;
  }
  return { state: { resultId, revision, data, sourceHash: hash }, content: String(row.content), kind: String(row.kind), updatedAt: String(row.updated_at) };
}

export function registerPreviewStateRoutes(app: Hono<OfficeHonoEnv>) {
  app.get('/api/projects/:projectId/results/:resultId/preview-state', async c => {
    const store = new OfficeStore(c.env.DB, c.get('user').id);
    const state = await readPreviewState(store, pathId(c, 'projectId'), pathId(c, 'resultId'), c.req.query('version'));
    c.header('Cache-Control', 'no-store');
    return c.json({ state } satisfies PreviewStateResponse);
  });
  app.put('/api/projects/:projectId/results/:resultId/preview-state', async c => {
    const store = new OfficeStore(c.env.DB, c.get('user').id), projectId = pathId(c, 'projectId'), resultId = pathId(c, 'resultId');
    if (!c.req.header('content-type')?.toLowerCase().startsWith('application/json')) throw new ApiFault(400, 'invalid_request', 'Send a JSON request.');
    let raw: unknown;
    try { raw = await c.req.json(); } catch { throw new ApiFault(400, 'invalid_request', 'The request must contain valid JSON.'); }
    const input = putState.safeParse(raw);
    if (!input.success) throw new ApiFault(400, 'invalid_request', 'Check the preview data fields, string values and size limits.');
    const project = await store.project(projectId);
    if (project.archived) throw new ApiFault(409, 'office_archived', 'Restore this office before changing its saved preview data.');
    const current = await ownedSource(store, projectId, resultId, false);
    if (input.data.sourceHash !== await sourceHash(current)) throw sourceConflict();
    if (current.kind !== 'code') throw new ApiFault(400, 'result_preview_unavailable', 'Saved preview data is available only for code results.');
    if (input.data.expectedRevision !== Number(current.state_revision ?? 0)) throw stateConflict();
    const json = JSON.stringify(input.data.data), next = input.data.expectedRevision + 1;
    const written = await store.exec(`INSERT INTO result_preview_state(project_id,result_id,source_hash,revision,state_json,updated_at)
      SELECT r.project_id,r.id,?,?,?,? FROM project_results r JOIN projects p ON p.id=r.project_id
      WHERE r.id=? AND r.project_id=? AND p.owner_id=? AND p.archived=0 AND r.kind='code' AND r.preview_source_revision=?
      AND (?=0 OR EXISTS(SELECT 1 FROM result_preview_state basis WHERE basis.project_id=r.project_id AND basis.result_id=r.id AND basis.revision=?))
      ON CONFLICT(project_id,result_id) DO UPDATE SET source_hash=excluded.source_hash,revision=result_preview_state.revision+1,state_json=excluded.state_json,updated_at=excluded.updated_at
      WHERE result_preview_state.revision=?`, [input.data.sourceHash, next, json, stamp(), resultId, projectId, store.ownerId, current.preview_source_revision, input.data.expectedRevision, input.data.expectedRevision, input.data.expectedRevision]);
    if (!written.meta.changes) {
      const latest = await ownedSource(store, projectId, resultId, false);
      if (input.data.sourceHash !== await sourceHash(latest)) throw sourceConflict();
      if ((await store.project(projectId)).archived) throw new ApiFault(409, 'office_archived', 'Restore this office before changing its saved preview data.');
      throw stateConflict();
    }
    c.header('Cache-Control', 'no-store');
    // Return this accepted write, never acknowledge a later writer's data as ours.
    return c.json({ state: { resultId, revision: next, data: input.data.data, sourceHash: input.data.sourceHash } } satisfies PreviewStateResponse);
  });
}
