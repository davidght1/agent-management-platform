import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { ProjectResult, ResultFeedback, ResultsResponse } from '@amp/office-contracts';
import { ApiFault, type OfficeHonoEnv } from './types.js';
import { identifier, OfficeStore, stamp, type Row } from './store.js';
import { resultLineage } from './result-lineage.js';

type OfficeContext = Context<OfficeHonoEnv>;
const bytes = (limit: number) => z.string().refine(value => new TextEncoder().encode(value).length <= limit, 'Text is too large');
const resultKind = z.enum(['website', 'code', 'document', 'report', 'other']);
const resultStatus = z.enum(['draft', 'ready_for_review', 'changes_requested', 'accepted']);
const reference = z.string().uuid().nullable().optional();
const resultFields = z.object({
  title: z.string().trim().min(1).max(160),
  kind: resultKind,
  status: resultStatus.optional(),
  summary: bytes(8_000).optional(),
  content: bytes(80_000).optional(),
  url: z.string().trim().max(4096).nullable().optional(),
  workerId: reference,
  taskId: reference,
  runId: reference,
  fileId: reference,
  supersedesResultId: reference,
}).strict();
const version = z.string().datetime({ offset: true });
const resultPatch = resultFields.partial().extend({ expectedUpdatedAt: version }).strict();
const feedbackCreate = z.object({
  content: bytes(8_000).refine(value => value.trim().length > 0),
  expectedUpdatedAt: version,
  status: z.enum(['changes_requested', 'accepted']).optional(),
}).strict();
type ResultInput = { [Key in keyof z.infer<typeof resultFields>]?: z.infer<typeof resultFields>[Key] | undefined };

function routeId(c: OfficeContext, key: string): string {
  const parsed = z.string().uuid().safeParse(c.req.param(key));
  if (!parsed.success) throw new ApiFault(404, 'not_found', 'The requested result was not found.');
  return parsed.data;
}
async function body<S extends z.ZodType>(c: OfficeContext, schema: S): Promise<z.infer<S>> {
  if (!c.req.header('content-type')?.toLowerCase().startsWith('application/json')) throw new ApiFault(400, 'invalid_request', 'Send a JSON request.');
  let input: unknown;
  try { input = await c.req.json(); } catch { throw new ApiFault(400, 'invalid_request', 'The request must contain valid JSON.'); }
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new ApiFault(400, 'invalid_request', 'Check the result fields, values and size limits.');
  return parsed.data;
}
const storeFor = (c: OfficeContext) => new OfficeStore(c.env.DB, c.get('user').id);
const string = (row: Row, key: string) => String(row[key] ?? '');
const nullable = (row: Row, key: string) => row[key] === null || row[key] === undefined ? null : String(row[key]);
const resultFromRow = (row: Row): ProjectResult => ({ id: string(row, 'id'), projectId: string(row, 'project_id'), title: string(row, 'title'), kind: string(row, 'kind') as ProjectResult['kind'], status: string(row, 'status') as ProjectResult['status'], summary: string(row, 'summary'), content: string(row, 'content'), url: nullable(row, 'url'), workerId: nullable(row, 'worker_id'), taskId: nullable(row, 'task_id'), runId: nullable(row, 'run_id'), fileId: nullable(row, 'file_id'), supersedesResultId: nullable(row, 'supersedes_result_id'), replacementResultId: nullable(row, 'replacement_result_id'), supersededByResultId: nullable(row, 'superseded_by_result_id'), createdAt: string(row, 'created_at'), updatedAt: string(row, 'updated_at') });
const feedbackFromRow = (row: Row): ResultFeedback => ({ id: string(row, 'id'), projectId: string(row, 'project_id'), resultId: string(row, 'result_id'), content: string(row, 'content'), createdAt: string(row, 'created_at') });
async function ownedResult(store: OfficeStore, projectId: string, resultId: string): Promise<ProjectResult> {
  const lineage = resultLineage(store, projectId);
  const row = await store.first(`${lineage.sql} SELECT r.*,lineage.replacement_result_id,lineage.superseded_by_result_id FROM project_results r JOIN projects p ON p.id=r.project_id LEFT JOIN result_lineage lineage ON lineage.id=r.id WHERE r.id=? AND r.project_id=? AND p.owner_id=?`, [...lineage.values, resultId, projectId, store.ownerId]);
  if (!row) throw new ApiFault(404, 'not_found', 'Result not found in this office.');
  return resultFromRow(row);
}
async function lineageWrite<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message.includes('OFFICE_RESULT_LINEAGE_HISTORICAL')) throw new ApiFault(409, 'result_superseded', 'This historical result has an accepted replacement. Refresh and review the accepted version instead.');
    if (/OFFICE_RESULT_LINEAGE_|project_results_not_self_replacement|UNIQUE constraint failed: project_results.project_id, project_results.supersedes_result_id/.test(message)) {
      throw new ApiFault(409, 'result_lineage_changed', 'The selected result version relationship changed or would create a cycle. Refresh the results and choose the latest version before saving.');
    }
    throw error;
  }
}
async function writableProject(store: OfficeStore, projectId: string) {
  const project = await store.project(projectId);
  if (project.archived) throw new ApiFault(409, 'office_archived', 'Restore this office before changing results or feedback.');
  return project;
}
function newVersion(previous: string): string {
  return new Date(Math.max(Date.now(), Date.parse(previous) + 1)).toISOString();
}
function resultUrl(value: string | null | undefined, kind: ProjectResult['kind'], origin: string) {
  if (!value?.trim()) {
    if (kind === 'website') throw new ApiFault(400, 'result_url_required', 'Add the real website URL before saving a website result.');
    return null;
  }
  let url: URL;
  try { url = new URL(value); } catch { throw new ApiFault(400, 'invalid_result_url', 'Use a complete HTTPS result URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new ApiFault(400, 'invalid_result_url', 'Use an HTTPS result URL without credentials.');
  const normalizedHost = (value: URL) => value.hostname.toLowerCase().replace(/\.$/, '');
  if (kind === 'website' && normalizedHost(url) === normalizedHost(new URL(origin))) throw new ApiFault(400, 'invalid_result_url', 'Use the built website URL, rather than this office control panel.');
  return url.href;
}

/** Sources are explicitly adopted by the owner; no background copying of worker output. */
async function resultValues(store: OfficeStore, projectId: string, input: ResultInput, origin: string, current?: ProjectResult) {
  const kind = input.kind ?? current!.kind;
  let workerId = input.workerId === undefined ? current?.workerId ?? null : input.workerId;
  let taskId = input.taskId === undefined ? current?.taskId ?? null : input.taskId;
  const runId = input.runId === undefined ? current?.runId ?? null : input.runId;
  const fileId = input.fileId === undefined ? current?.fileId ?? null : input.fileId;
  const supersedesResultId = input.supersedesResultId === undefined ? current?.supersedesResultId ?? null : input.supersedesResultId;
  if (supersedesResultId && (input.supersedesResultId !== undefined || !current)) {
    if (supersedesResultId === current?.id) throw new ApiFault(409, 'result_lineage_cycle', 'A result cannot replace itself.');
    await ownedResult(store, projectId, supersedesResultId);
    const successor = await store.first(`SELECT r.id FROM project_results r JOIN projects p ON p.id=r.project_id WHERE r.project_id=? AND r.supersedes_result_id=? AND r.id<>? AND p.owner_id=? LIMIT 1`, [projectId, supersedesResultId, current?.id ?? '', store.ownerId]);
    if (successor) throw new ApiFault(409, 'result_has_replacement', 'This result already has a newer version. Choose the latest version as the predecessor, or review its existing replacement.');
    if (current) {
      const cycle = await store.first(`WITH RECURSIVE ancestors(id) AS (SELECT r.id FROM project_results r JOIN projects p ON p.id=r.project_id WHERE r.id=? AND r.project_id=? AND p.owner_id=? UNION SELECT r.supersedes_result_id FROM project_results r JOIN ancestors chain ON r.id=chain.id WHERE r.project_id=? AND r.supersedes_result_id IS NOT NULL) SELECT id FROM ancestors WHERE id=? LIMIT 1`, [supersedesResultId, projectId, store.ownerId, projectId, current.id]);
      if (cycle) throw new ApiFault(409, 'result_lineage_cycle', 'That result relationship would create a version cycle.');
    }
  }
  let run: Row | null = null;
  if (runId) {
    run = await store.run(projectId, runId);
    if (!['completed', 'failed', 'cancelled'].includes(String(run.status))) throw new ApiFault(409, 'result_source_not_ready', 'Wait for the run to finish before adopting its output as a result.');
    const worker = String(run.worker_id), task = run.task_id === null ? null : String(run.task_id);
    const explicitWorker = input.workerId === undefined ? input.runId === undefined ? workerId : null : input.workerId;
    const explicitTask = input.taskId === undefined ? input.runId === undefined ? taskId : null : input.taskId;
    if (explicitWorker && explicitWorker !== worker || explicitTask && explicitTask !== task) throw new ApiFault(409, 'result_source_conflict', 'The selected worker and task must match the source run.');
    workerId = worker; taskId = task;
  }
  if (taskId) {
    const task = await store.task(projectId, taskId);
    if (!run) {
      if (workerId && task.workerId && workerId !== task.workerId) throw new ApiFault(409, 'result_source_conflict', 'The selected worker does not match this task.');
      workerId ??= task.workerId;
    }
  }
  if (workerId) await store.worker(projectId, workerId);
  const file = fileId ? await store.file(projectId, fileId) : null;
  const sourceChanged = !current || input.runId !== undefined || input.fileId !== undefined;
  const content = input.content ?? (sourceChanged ? file ? String(file.content) : run ? String(run.output) : current?.content ?? '' : current?.content ?? '');
  if (new TextEncoder().encode(content).length > 80_000) throw new ApiFault(413, 'result_source_too_large', 'The selected output exceeds 80 KB. Shorten an explicit copy before saving the result.');
  const url = resultUrl(input.url === undefined ? current?.url : input.url, kind, origin);
  const materialChanged = current && (kind !== current.kind || content !== current.content || url !== current.url || runId !== current.runId || fileId !== current.fileId);
  let status = input.status ?? (materialChanged ? 'draft' : current?.status ?? 'draft');
  if (current?.supersededByResultId && (materialChanged || status !== current.status || workerId !== current.workerId || taskId !== current.taskId)) throw new ApiFault(409, 'result_superseded', 'This is a historical result with an accepted replacement. Open the accepted version or create a new revision instead of changing this artifact.');
  // Editing an accepted artifact requires another review, even if a form echoes
  // its old Accepted dropdown value alongside the changed content or URL.
  if (materialChanged && status === 'accepted') status = 'draft';
  return { title: input.title ?? current!.title, kind, status, summary: input.summary ?? current?.summary ?? '', content, url, workerId, taskId, runId, fileId, supersedesResultId };
}

export function registerResultRoutes(app: Hono<OfficeHonoEnv>) {
  app.get('/api/projects/:projectId/results', async c => {
    const store = storeFor(c), projectId = routeId(c, 'projectId');
    await store.project(projectId);
    const lineage = resultLineage(store, projectId);
    const [results, feedback] = await Promise.all([
      store.all(`${lineage.sql} SELECT r.*,lineage.replacement_result_id,lineage.superseded_by_result_id FROM project_results r JOIN projects p ON p.id=r.project_id LEFT JOIN result_lineage lineage ON lineage.id=r.id WHERE r.project_id=? AND p.owner_id=? ORDER BY r.updated_at DESC,r.id DESC LIMIT 200`, [...lineage.values, projectId, store.ownerId]),
      store.all('SELECT f.* FROM result_feedback f JOIN project_results r ON r.project_id=f.project_id AND r.id=f.result_id JOIN projects p ON p.id=r.project_id WHERE f.project_id=? AND p.owner_id=? ORDER BY f.created_at DESC,f.id DESC LIMIT 400', [projectId, store.ownerId]),
    ]);
    return c.json({ results: results.map(resultFromRow), feedback: feedback.map(feedbackFromRow) } satisfies ResultsResponse);
  });
  app.get('/api/projects/:projectId/results/:resultId', async c => {
    const store = storeFor(c), projectId = routeId(c, 'projectId'), resultId = routeId(c, 'resultId');
    return c.json({ result: await ownedResult(store, projectId, resultId) });
  });
  app.post('/api/projects/:projectId/results', async c => {
    const store = storeFor(c), projectId = routeId(c, 'projectId'), input = await body(c, resultFields);
    await writableProject(store, projectId);
    const value = await resultValues(store, projectId, input, new URL(c.req.url).origin);
    const id = identifier(), now = stamp();
    const created = await lineageWrite(() => store.exec(`INSERT INTO project_results (id,project_id,title,kind,status,summary,content,url,worker_id,task_id,run_id,file_id,supersedes_result_id,created_at,updated_at) SELECT ?,p.id,?,?,?,?,?,?,?,?,?,?,?,?,? FROM projects p WHERE p.id=? AND p.owner_id=? AND p.archived=0`, [id, value.title, value.kind, value.status, value.summary, value.content, value.url, value.workerId, value.taskId, value.runId, value.fileId, value.supersedesResultId, now, now, projectId, store.ownerId]));
    if (!created.meta.changes) throw new ApiFault(409, 'office_archived', 'This office changed before the result could be saved. Refresh and try again.');
    return c.json({ result: await ownedResult(store, projectId, id) }, 201);
  });
  app.patch('/api/projects/:projectId/results/:resultId', async c => {
    const store = storeFor(c), projectId = routeId(c, 'projectId'), resultId = routeId(c, 'resultId'), input = await body(c, resultPatch);
    await writableProject(store, projectId);
    const current = await ownedResult(store, projectId, resultId);
    if (current.updatedAt !== input.expectedUpdatedAt) throw new ApiFault(409, 'result_changed', 'This result changed. Refresh it before saving your edit.');
    const { expectedUpdatedAt, ...changes } = input;
    if (!Object.keys(changes).length) throw new ApiFault(400, 'invalid_request', 'Choose a result field to change.');
    const value = await resultValues(store, projectId, changes, new URL(c.req.url).origin, current);
    const next = newVersion(current.updatedAt);
    const updated = await lineageWrite(() => store.exec(`UPDATE project_results SET title=?,kind=?,status=?,summary=?,content=?,url=?,worker_id=?,task_id=?,run_id=?,file_id=?,supersedes_result_id=?,updated_at=? WHERE id=? AND project_id=? AND updated_at=? AND EXISTS(SELECT 1 FROM projects p WHERE p.id=project_results.project_id AND p.owner_id=? AND p.archived=0)`, [value.title, value.kind, value.status, value.summary, value.content, value.url, value.workerId, value.taskId, value.runId, value.fileId, value.supersedesResultId, next, resultId, projectId, expectedUpdatedAt, store.ownerId]));
    if (!updated.meta.changes) throw new ApiFault(409, 'result_changed', 'This result or office changed. Refresh before saving your edit.');
    return c.json({ result: await ownedResult(store, projectId, resultId) });
  });
  app.post('/api/projects/:projectId/results/:resultId/feedback', async c => {
    const store = storeFor(c), projectId = routeId(c, 'projectId'), resultId = routeId(c, 'resultId'), input = await body(c, feedbackCreate);
    await writableProject(store, projectId);
    const current = await ownedResult(store, projectId, resultId);
    if (current.updatedAt !== input.expectedUpdatedAt) throw new ApiFault(409, 'result_changed', 'This result changed. Refresh before submitting feedback.');
    if (current.supersededByResultId && input.status !== undefined && input.status !== current.status) throw new ApiFault(409, 'result_superseded', 'This historical result already has an accepted replacement. Add a history comment without a new decision, or review the accepted version.');
    const id = identifier(), now = newVersion(current.updatedAt);
    const written = await lineageWrite(() => store.db.batch([
      store.statement(`INSERT INTO result_feedback (id,project_id,result_id,content,created_at) SELECT ?,r.project_id,r.id,?,? FROM project_results r JOIN projects p ON p.id=r.project_id WHERE r.id=? AND r.project_id=? AND r.updated_at=? AND p.owner_id=? AND p.archived=0`, [id, input.content.trim(), now, resultId, projectId, input.expectedUpdatedAt, store.ownerId]),
      store.statement(`UPDATE project_results SET status=?,updated_at=? WHERE id=? AND project_id=? AND updated_at=? AND EXISTS(SELECT 1 FROM result_feedback f WHERE f.id=? AND f.project_id=project_results.project_id AND f.result_id=project_results.id) AND EXISTS(SELECT 1 FROM projects p WHERE p.id=project_results.project_id AND p.owner_id=? AND p.archived=0)`, [input.status ?? current.status, now, resultId, projectId, input.expectedUpdatedAt, id, store.ownerId]),
    ]));
    if (!written[0]?.meta.changes || !written[1]?.meta.changes) throw new ApiFault(409, 'result_changed', 'This result or office changed. Refresh before submitting feedback.');
    const feedback = await store.first('SELECT f.* FROM result_feedback f JOIN projects p ON p.id=f.project_id WHERE f.id=? AND f.project_id=? AND p.owner_id=?', [id, projectId, store.ownerId]);
    if (!feedback) throw new ApiFault(500, 'result_feedback_unavailable', 'The feedback could not be retrieved. Refresh the results view.');
    return c.json({ feedback: feedbackFromRow(feedback), result: await ownedResult(store, projectId, resultId) }, 201);
  });
}
