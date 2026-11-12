import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, ProjectDetail, ProjectResult, ResultsResponse } from '@amp/office-contracts';
import { createApp } from '../src/app.js';
import { managerSnapshot } from '../src/manager.js';
import { OfficeStore } from '../src/store.js';
import type { OfficeEnv } from '../src/types.js';
import { createTestDatabase } from './d1-adapter.js';

describe('explicit result version history and Manager current-review scope', () => {
  let database: ReturnType<typeof createTestDatabase>, env: OfficeEnv, app: ReturnType<typeof createApp>;
  const start = vi.fn(async () => { throw new Error('Version linking never starts inference'); });
  beforeEach(() => { database = createTestDatabase(); env = { DB: database.db }; start.mockClear(); app = createApp({ start }); });
  afterEach(() => { database.close(); vi.restoreAllMocks(); });
  async function call<T = unknown>(path: string, method = 'GET', input?: unknown, owner = 'owner-a') {
    const response = await app.request(`https://office.test${path}`, { method, headers: { 'oai-authenticated-user-id': owner, ...(input === undefined ? {} : { 'content-type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) }, env);
    return { status: response.status, data: await response.json() as T };
  }
  async function office(owner = 'owner-a') {
    const created = await call<{ project: Project }>('/api/projects', 'POST', { name: 'Version QA', template: 'blank' }, owner);
    return (await call<ProjectDetail>(`/api/projects/${created.data.project.id}`, 'GET', undefined, owner)).data;
  }
  const path = (project: ProjectDetail) => `/api/projects/${project.project.id}/results`;
  async function create(project: ProjectDetail, extra: Record<string, unknown> = {}) {
    const result = await call<{ result: ProjectResult }>(path(project), 'POST', { title: 'Product output', kind: 'code', content: 'Original generated source', ...extra });
    expect(result.status).toBe(201); return result.data.result;
  }
  async function list(project: ProjectDetail) { return (await call<ResultsResponse>(path(project))).data; }
  async function summary(project: ProjectDetail) {
    const store = new OfficeStore(env.DB, 'owner-a');
    return JSON.parse(await managerSnapshot(store, project.project.id, await store.project(project.project.id), await store.workers(project.project.id)));
  }

  it('links an already accepted corrected result explicitly, preserving old history and unrelated change requests', async () => {
    const project = await office();
    const original = await create(project, { title: 'Counter v1', content: 'PRIVATE-ORIGINAL-SOURCE', status: 'changes_requested' });
    const feedback = await call<{ result: ProjectResult }>(`${path(project)}/${original.id}/feedback`, 'POST', { content: 'Change Add 1 to Add 2', expectedUpdatedAt: original.updatedAt });
    const oldVersion = feedback.data.result;
    const corrected = await create(project, { title: 'Counter v2', content: 'PRIVATE-CORRECTED-SOURCE', status: 'accepted', summary: 'Replaces the older counter' });
    const unrelated = await create(project, { title: 'Independent report', status: 'changes_requested' });
    // Neither a version-like title nor prose is an owner-authorized relationship.
    expect((await list(project)).results.find(r => r.id === original.id)?.supersededByResultId).toBeNull();
    const linked = await call<{ result: ProjectResult }>(`${path(project)}/${corrected.id}`, 'PATCH', { supersedesResultId: original.id, expectedUpdatedAt: corrected.updatedAt });
    expect(linked.status).toBe(200); expect(linked.data.result).toMatchObject({ status: 'accepted', supersedesResultId: original.id, supersededByResultId: null });
    const records = await list(project), historical = records.results.find(r => r.id === original.id)!;
    expect(historical).toMatchObject({ status: 'changes_requested', content: 'PRIVATE-ORIGINAL-SOURCE', updatedAt: oldVersion.updatedAt, replacementResultId: corrected.id, supersededByResultId: corrected.id });
    expect(records.feedback.some(item => item.content === 'Change Add 1 to Add 2')).toBe(true);
    expect(records.results.find(r => r.id === unrelated.id)?.supersededByResultId).toBeNull();
    const exact = await call<{ result: ProjectResult }>(`${path(project)}/${original.id}`);
    expect(exact.status).toBe(200); expect(exact.data.result).toEqual(historical);
    const snapshot = await summary(project);
    expect(snapshot.currentResultCounts).toEqual(expect.arrayContaining([{ status: 'accepted', count: 1 }, { status: 'changes_requested', count: 1 }]));
    expect(snapshot.resultCounts).toEqual(snapshot.currentResultCounts);
    expect(snapshot.allResultCounts).toEqual(expect.arrayContaining([{ status: 'changes_requested', count: 2 }]));
    expect(snapshot.historicalResultCounts).toEqual([{ status: 'changes_requested', count: 1 }]);
    expect(snapshot.sharedResultFeedbackExcerptFirst8[0]).toMatchObject({ resultId: original.id, reviewScope: 'historical', supersededByResultId: corrected.id });
    expect(snapshot.resultsMetadataExcerptFirst12.find((item: { resultId: string }) => item.resultId === original.id)).toMatchObject({ reviewScope: 'historical', status: 'changes_requested', supersededByResultId: corrected.id });
    expect(JSON.stringify(snapshot)).not.toMatch(/PRIVATE-ORIGINAL-SOURCE|PRIVATE-CORRECTED-SOURCE/);
    expect(start).not.toHaveBeenCalled();
  });

  it('does not close an old change request for a draft replacement, and reopens it if accepted replacement content changes', async () => {
    const project = await office(), old = await create(project, { status: 'changes_requested' });
    let next = await create(project, { supersedesResultId: old.id });
    expect((await list(project)).results.find(r => r.id === old.id)).toMatchObject({ replacementResultId: next.id, supersededByResultId: null });
    expect((await summary(project)).historicalResultCounts).toEqual([]);
    const accepted = await call<{ result: ProjectResult }>(`${path(project)}/${next.id}/feedback`, 'POST', { content: 'Checked the corrected UI', status: 'accepted', expectedUpdatedAt: next.updatedAt });
    expect(accepted.status).toBe(201); next = accepted.data.result;
    expect((await list(project)).results.find(r => r.id === old.id)?.supersededByResultId).toBe(next.id);
    const edited = await call<{ result: ProjectResult }>(`${path(project)}/${next.id}`, 'PATCH', { content: 'A different unreviewed implementation', status: 'accepted', expectedUpdatedAt: next.updatedAt });
    expect(edited.status).toBe(200); expect(edited.data.result.status).toBe('draft');
    expect((await list(project)).results.find(r => r.id === old.id)?.supersededByResultId).toBeNull();
    expect((await summary(project)).currentResultCounts).toEqual(expect.arrayContaining([{ status: 'changes_requested', count: 1 }]));
  });

  it('follows accepted descendants across intermediate drafts, and unlinking restores actual review scope', async () => {
    const project = await office(), first = await create(project, { status: 'changes_requested' });
    const middle = await create(project, { supersedesResultId: first.id });
    const last = await create(project, { supersedesResultId: middle.id, status: 'accepted' });
    const records = (await list(project)).results;
    expect(records.find(r => r.id === first.id)).toMatchObject({ replacementResultId: middle.id, supersededByResultId: last.id });
    expect(records.find(r => r.id === middle.id)).toMatchObject({ supersedesResultId: first.id, supersededByResultId: last.id });
    expect((await summary(project)).currentResultCounts).toEqual([{ status: 'accepted', count: 1 }]);
    expect((await call(`${path(project)}/${last.id}`, 'PATCH', { supersedesResultId: null, expectedUpdatedAt: last.updatedAt })).status).toBe(200);
    expect((await list(project)).results.find(r => r.id === first.id)?.supersededByResultId).toBeNull();
    expect((await summary(project)).historicalResultCounts).toEqual([]);
  });

  it('rejects cycles, self-replacement, forks, foreign projects/owners and stale relationship edits without changing records', async () => {
    const project = await office(), foreign = await office(), otherOwner = await office('owner-b');
    const first = await create(project), second = await create(project, { supersedesResultId: first.id }), third = await create(project, { supersedesResultId: second.id });
    expect((await call(path(project), 'POST', { title: 'Competing fork', kind: 'code', supersedesResultId: first.id })).status).toBe(409);
    for (const predecessor of [first.id, third.id]) expect((await call(`${path(project)}/${first.id}`, 'PATCH', { supersedesResultId: predecessor, expectedUpdatedAt: first.updatedAt })).status).toBe(409);
    const foreignResult = await create(foreign, { title: 'FOREIGN PRIVATE TITLE' });
    expect((await call(`${path(foreign)}/${first.id}`)).status).toBe(404);
    expect((await call(`${path(project)}/${first.id}`, 'GET', undefined, 'owner-b')).status).toBe(404);
    expect((await call(path(project), 'POST', { title: 'Invalid foreign', kind: 'code', supersedesResultId: foreignResult.id })).status).toBe(404);
    const ownerResult = await call<{ result: ProjectResult }>(path(otherOwner), 'POST', { title: 'OTHER OWNER SECRET', kind: 'code' }, 'owner-b');
    const rejected = await call(path(project), 'POST', { title: 'Invalid owner', kind: 'code', supersedesResultId: ownerResult.data.result.id });
    expect(rejected.status).toBe(404); expect(JSON.stringify(rejected.data)).not.toContain('OTHER OWNER SECRET');
    const changed = await call<{ result: ProjectResult }>(`${path(project)}/${third.id}`, 'PATCH', { summary: 'Reviewed metadata edit', expectedUpdatedAt: third.updatedAt });
    expect(changed.status).toBe(200);
    expect((await call(`${path(project)}/${third.id}`, 'PATCH', { supersedesResultId: null, expectedUpdatedAt: third.updatedAt })).status).toBe(409);
    const rows = (await list(project)).results;
    expect(rows).toHaveLength(3); expect(rows.find(r => r.id === third.id)?.supersedesResultId).toBe(second.id);
    expect(rows.find(r => r.id === first.id)?.supersedesResultId).toBeNull();
    expect(database.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('lets only one of two concurrent candidate creations claim the same predecessor', async () => {
    const project = await office(), original = await create(project);
    const outcomes = await Promise.all(['Candidate A', 'Candidate B'].map(title => call(path(project), 'POST', { title, kind: 'code', supersedesResultId: original.id })));
    expect(outcomes.map(outcome => outcome.status).sort()).toEqual([201, 409]);
    const saved = (await list(project)).results;
    expect(saved).toHaveLength(2); expect(saved.filter(r => r.supersedesResultId === original.id)).toHaveLength(1);
    expect(saved.find(r => r.id === original.id)?.supersededByResultId).toBeNull();
  });

  it('rejects a cycle when two concurrent relationship edits each read the previously unlinked rows', async () => {
    const project = await office(), first = await create(project), second = await create(project);
    const outcomes = await Promise.all([[first, second], [second, first]].map(([current, predecessor]) => call(`${path(project)}/${current!.id}`, 'PATCH', { supersedesResultId: predecessor!.id, expectedUpdatedAt: current!.updatedAt })));
    expect(outcomes.map(outcome => outcome.status).sort()).toEqual([200, 409]);
    const records = (await list(project)).results;
    expect(records.filter(result => result.supersedesResultId !== null)).toHaveLength(1);
    expect(database.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('prevents a material edit racing another view’s accepted replacement at the actual SQLite write boundary', async () => {
    const project = await office(), old = await create(project, { status: 'changes_requested' }), next = await create(project, { supersedesResultId: old.id });
    const execute = OfficeStore.prototype.exec;
    let committed = false;
    vi.spyOn(OfficeStore.prototype, 'exec').mockImplementation(async function (sql, values) {
      if (!committed && sql.startsWith('UPDATE project_results SET title=')) {
        committed = true;
        database.sqlite.prepare("UPDATE project_results SET status='accepted' WHERE id=?").run(next.id);
      }
      return execute.call(this, sql, values);
    });
    const edit = await call(`${path(project)}/${old.id}`, 'PATCH', { content: 'Stale overwrite of history', expectedUpdatedAt: old.updatedAt });
    expect(committed).toBe(true); expect(edit.status).toBe(409);
    expect((await list(project)).results.find(result => result.id === old.id)).toMatchObject({ content: old.content, status: 'changes_requested', supersededByResultId: next.id });
  });

  it('rolls back a stale owner decision/comment if replacement acceptance wins before its feedback batch', async () => {
    const project = await office(), old = await create(project, { status: 'ready_for_review' }), next = await create(project, { supersedesResultId: old.id });
    const batch = database.db.batch.bind(database.db);
    let committed = false;
    vi.spyOn(database.db, 'batch').mockImplementation(async statements => {
      if (!committed) { committed = true; database.sqlite.prepare("UPDATE project_results SET status='accepted' WHERE id=?").run(next.id); }
      return batch(statements);
    });
    const decision = await call(`${path(project)}/${old.id}/feedback`, 'POST', { content: 'A stale old-version decision', status: 'changes_requested', expectedUpdatedAt: old.updatedAt });
    expect(decision.status).toBe(409); expect((await list(project)).feedback).toHaveLength(0);
    expect((await list(project)).results.find(result => result.id === old.id)).toMatchObject({ status: 'ready_for_review', supersededByResultId: next.id });
  });

  it('preserves historical artifact bytes and review decisions while permitting clearly historical comments', async () => {
    const project = await office(), old = await create(project, { status: 'changes_requested' });
    const accepted = await create(project, { status: 'accepted', supersedesResultId: old.id });
    const oldPath = `${path(project)}/${old.id}`;
    expect((await call(oldPath, 'PATCH', { content: 'Overwrite history', expectedUpdatedAt: old.updatedAt })).status).toBe(409);
    expect((await call(`${oldPath}/feedback`, 'POST', { content: 'Accept old artifact instead', status: 'accepted', expectedUpdatedAt: old.updatedAt })).status).toBe(409);
    const note = await call<{ result: ProjectResult }>(`${oldPath}/feedback`, 'POST', { content: 'Historical comparison note', expectedUpdatedAt: old.updatedAt });
    expect(note.status).toBe(201); expect(note.data.result).toMatchObject({ status: 'changes_requested', content: old.content, supersededByResultId: accepted.id });
    expect((await list(project)).feedback).toHaveLength(1);
  });

  it('derives complete history outside excerpt limits without repeatedly walking every ancestor', async () => {
    const project = await office(), ids = Array.from({ length: 1101 }, () => randomUUID());
    const insert = database.sqlite.prepare('INSERT INTO project_results(id,project_id,title,kind,status,supersedes_result_id) VALUES (?,?,?,\'code\',?,?)');
    database.sqlite.exec('BEGIN');
    try { ids.forEach((id, index) => insert.run(id, project.project.id, `Revision ${index + 1}`, index === ids.length - 1 ? 'accepted' : 'changes_requested', index ? ids[index - 1]! : null)); database.sqlite.exec('COMMIT'); }
    catch (error) { database.sqlite.exec('ROLLBACK'); throw error; }
    const records = (await list(project)).results;
    expect(records).toHaveLength(200);
    expect(records.filter(r => r.id !== ids.at(-1)).every(r => r.supersededByResultId === ids.at(-1))).toBe(true);
    const exactOld = await call<{ result: ProjectResult }>(`${path(project)}/${ids[0]!}`);
    expect(exactOld.status).toBe(200); expect(exactOld.data.result.supersededByResultId).toBe(ids.at(-1));
    const snapshot = await summary(project);
    expect(snapshot.currentResultCounts).toEqual([{ status: 'accepted', count: 1 }]);
    expect(snapshot.resultCounts).toEqual([{ status: 'accepted', count: 1 }]);
    expect(snapshot.historicalResultCounts).toEqual([{ status: 'changes_requested', count: 1100 }]);
  });
});
