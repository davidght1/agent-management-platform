import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, ProjectResult } from '@amp/office-contracts';
import { createApp } from '../src/app.js';
import { OfficeStore } from '../src/store.js';
import type { PreviewState } from '../src/preview-state.js';
import { createTestDatabase } from './d1-adapter.js';

describe('owner-scoped saved preview state', () => {
  let database: ReturnType<typeof createTestDatabase>, app: ReturnType<typeof createApp>, project: Project, result: ProjectResult;
  const start = vi.fn(async () => { throw new Error('Preview state must not start a model or execute a script.'); });
  const content = '<!doctype html><html><body>Original QA artifact</body></html>';
  beforeEach(async () => {
    database = createTestDatabase(); app = createApp({ start }); start.mockClear();
    project = (await call<{ project: Project }>('/api/projects', 'POST', { name: 'Preview state office', template: 'blank' })).data.project;
    result = (await call<{ result: ProjectResult }>(`/api/projects/${project.id}/results`, 'POST', { title: 'Working preview', kind: 'code', content })).data.result;
  });
  afterEach(() => { vi.restoreAllMocks(); database.close(); });
  async function call<T>(path: string, method = 'GET', input?: unknown, owner = 'preview-state-owner') {
    const response = await app.request(path, { method, headers: { 'oai-authenticated-user-id': owner, ...(input === undefined ? {} : { 'content-type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) }, { DB: database.db });
    return { status: response.status, data: await response.json() as T, response };
  }
  const path = () => `/api/projects/${project.id}/results/${result.id}/preview-state`;
  const state = async () => (await call<{ state: PreviewState }>(path())).data.state;
  const save = (basis: PreviewState, data: Record<string, string>) => call<{ state: PreviewState; error: { code: string } }>(path(), 'PUT', { expectedRevision: basis.revision, sourceHash: basis.sourceHash, data });

  it('stores real UTF-8 string data without changing result content, review, feedback or activity', async () => {
    const before = database.sqlite.prepare('SELECT * FROM project_results WHERE id=?').get(result.id);
    const activity = database.sqlite.prepare('SELECT count(*) AS count FROM activity').get()!.count;
    const basis = await state(); expect(basis).toEqual({ resultId: result.id, revision: 0, data: {}, sourceHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
    const data = JSON.parse('{"tasks":"משימות בעברית","__proto__":"stored-as-data","constructor":"also-data","":"empty key"}') as Record<string, string>;
    const written = await save(basis, data);
    expect(written.status).toBe(200); expect(written.response.headers.get('cache-control')).toBe('no-store');
    expect(written.data.state).toEqual({ ...basis, revision: 1, data }); expect(await state()).toEqual(written.data.state);
    expect(database.sqlite.prepare('SELECT * FROM project_results WHERE id=?').get(result.id)).toEqual(before);
    expect(database.sqlite.prepare('SELECT count(*) AS count FROM result_feedback').get()!.count).toBe(0);
    expect(database.sqlite.prepare('SELECT count(*) AS count FROM activity').get()!.count).toBe(activity);
    expect(Object.prototype).not.toHaveProperty('stored-as-data'); expect(start).not.toHaveBeenCalled();
  });

  it('rejects a stale tab instead of losing another writer’s state, including first-write conflicts', async () => {
    const basis = await state(), first = await save(basis, { tasks: 'first owner data' });
    expect(first.status).toBe(200);
    const stale = await save(basis, { tasks: 'unsaved stale tab data' });
    expect(stale.status).toBe(409); expect(stale.data.error.code).toBe('preview_state_changed');
    expect(await state()).toEqual(first.data.state);
    expect((await save(first.data.state, {})).data.state).toEqual({ ...basis, revision: 2, data: {} });
  });

  it.each([false, true])('admits only one simultaneous writer for an existing row: %s', async existing => {
    let basis = await state(); if (existing) basis = (await save(basis, { initial: 'saved' })).data.state;
    const original = OfficeStore.prototype.first; let reads = 0, release: () => void = () => {};
    const barrier = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(OfficeStore.prototype, 'first').mockImplementation(async function (this: OfficeStore, sql, values) {
      const value = await original.call(this, sql, values);
      if (sql.includes('stored_source_hash') && ++reads <= 2) { if (reads === 2) release(); await barrier; }
      return value;
    });
    const written = await Promise.all([save(basis, { owner: 'A' }), save(basis, { owner: 'B' })]);
    expect(written.map(value => value.status).sort()).toEqual([200, 409]);
    expect(await state()).toEqual(written.find(value => value.status === 200)!.data.state);
  });

  it('invalidates changed-source and A-to-B-to-A frames without resetting the global storage revision', async () => {
    const old = (await save(await state(), { original: 'data' })).data.state;
    database.sqlite.prepare('UPDATE project_results SET content=? WHERE id=?').run('<!doctype html><html>New source</html>', result.id);
    const changed = await state(); expect(changed.revision).toBe(1); expect(changed.data).toEqual({}); expect(changed.sourceHash).not.toBe(old.sourceHash);
    expect((await save(old, { lost: 'must not write' })).data.error.code).toBe('preview_source_changed');
    database.sqlite.prepare('UPDATE project_results SET content=? WHERE id=?').run(content, result.id);
    const reverted = await state(); expect(reverted.sourceHash).not.toBe(old.sourceHash); expect(reverted.data).toEqual({}); expect(reverted.revision).toBe(1);
    expect((await save(old, { stale: 'ABA attempt' })).status).toBe(409);
    expect((await save(reverted, { new: 'deliberate current-source data' })).data.state.revision).toBe(2);
  });

  it('keeps state for feedback/title/status changes while initial version guards reject a stale view', async () => {
    const saved = (await save(await state(), { count: '3' })).data.state;
    const patch = await call<{ result: ProjectResult }>(`/api/projects/${project.id}/results/${result.id}`, 'PATCH', { expectedUpdatedAt: result.updatedAt, title: 'Reviewed title', status: 'accepted' });
    expect(patch.status).toBe(200); expect(await state()).toEqual(saved);
    expect((await call(`${path()}?version=${encodeURIComponent(result.updatedAt)}`)).status).toBe(409);
    expect((await call(`${path()}?version=${encodeURIComponent(patch.data.result.updatedAt)}`)).status).toBe(200);
  });

  it.each([false, true])('checks source atomically if content/kind changes between request validation and persistence: %s', async changeKind => {
    const basis = await state(), original = OfficeStore.prototype.exec;
    vi.spyOn(OfficeStore.prototype, 'exec').mockImplementation(async function (this: OfficeStore, sql, values) {
      if (sql.startsWith('INSERT INTO result_preview_state')) database.sqlite.prepare('UPDATE project_results SET content=?,kind=? WHERE id=?').run('<!doctype html><html>Concurrent content</html>', changeKind ? 'document' : 'code', result.id);
      return original.call(this, sql, values);
    });
    const written = await save(basis, { bad: 'must not install' }); expect(written.status).toBe(409); expect(written.data.error.code).toBe('preview_source_changed');
    expect(database.sqlite.prepare('SELECT count(*) AS count FROM result_preview_state').get()!.count).toBe(0);
  });

  it('acknowledges its own accepted data rather than a later writer’s value', async () => {
    const basis = await state(), original = OfficeStore.prototype.exec;
    vi.spyOn(OfficeStore.prototype, 'exec').mockImplementation(async function (this: OfficeStore, sql, values) {
      const response = await original.call(this, sql, values);
      if (sql.startsWith('INSERT INTO result_preview_state')) database.sqlite.prepare('UPDATE result_preview_state SET revision=revision+1,state_json=? WHERE result_id=?').run('{"later":"other writer"}', result.id);
      return response;
    });
    const written = await save(basis, { own: 'accepted write' });
    expect(written.data.state).toEqual({ ...basis, revision: 1, data: { own: 'accepted write' } });
    expect(await state()).toEqual({ ...basis, revision: 2, data: { later: 'other writer' } });
  });

  it('enforces office ownership and separate result namespaces without starting any provider', async () => {
    const basis = await state(); await save(basis, { private: 'first result only' });
    const other = (await call<{ project: Project }>('/api/projects', 'POST', { name: 'Other office', template: 'blank' })).data.project;
    expect((await call(path(), 'GET', undefined, 'foreign-owner')).status).toBe(404);
    expect((await call(path().replace(project.id, other.id))).status).toBe(404);
    expect((await call(path().replace(project.id, other.id), 'PUT', { expectedRevision: 1, sourceHash: basis.sourceHash, data: {} })).status).toBe(404);
    const second = (await call<{ result: ProjectResult }>(`/api/projects/${project.id}/results`, 'POST', { title: 'Second code', kind: 'code', content })).data.result;
    expect((await call<{ state: PreviewState }>(path().replace(result.id, second.id))).data.state.data).toEqual({});
    expect((await call(path(), 'PUT', { expectedRevision: 1, sourceHash: basis.sourceHash, data: {}, resultId: second.id })).status).toBe(400);
    expect(start).not.toHaveBeenCalled();
  });

  it('rejects archived writes, including an archive race after validation', async () => {
    const basis = await state(), original = OfficeStore.prototype.exec;
    vi.spyOn(OfficeStore.prototype, 'exec').mockImplementation(async function (this: OfficeStore, sql, values) {
      if (sql.startsWith('INSERT INTO result_preview_state')) database.sqlite.prepare('UPDATE projects SET archived=1 WHERE id=?').run(project.id);
      return original.call(this, sql, values);
    });
    const race = await save(basis, {}); expect(race.status).toBe(409); expect(race.data.error.code).toBe('office_archived');
    expect((await save(basis, {})).status).toBe(409); expect((await call(path())).status).toBe(200);
  });

  it('accepts bounded strings and rejects excessive UTF-8 data, invalid maps and request fields', async () => {
    let basis = await state(); basis = (await save(basis, { ['k'.repeat(512)]: 'x'.repeat(131_072) })).data.state;
    for (const data of [{ ['ש'.repeat(257)]: '' }, { huge: 'x'.repeat(131_073) }, { a: 'x'.repeat(100_000), b: 'x'.repeat(100_000), c: 'x'.repeat(100_000) }, Object.fromEntries(Array.from({ length: 257 }, (_, i) => [`key-${i}`, ''])), { bad: 4 }, [], null]) {
      expect((await call(path(), 'PUT', { expectedRevision: basis.revision, sourceHash: basis.sourceHash, data })).status).toBe(400);
    }
    for (const expectedRevision of [undefined, -1, 0.5, Number.MAX_SAFE_INTEGER]) expect((await call(path(), 'PUT', { expectedRevision, sourceHash: basis.sourceHash, data: {} })).status).toBe(400);
    expect((await call(path(), 'PUT', { expectedRevision: basis.revision, sourceHash: 'bad', data: {} })).status).toBe(400);
    expect(await state()).toEqual(basis);
  });
});
