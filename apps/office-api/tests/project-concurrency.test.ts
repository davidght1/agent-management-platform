import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, ProjectDetail } from '@amp/office-contracts';
import { createApp } from '../src/app.js';
import { OfficeStore } from '../src/store.js';
import { createTestDatabase } from './d1-adapter.js';

describe('organization settings optimistic concurrency', () => {
  let database: ReturnType<typeof createTestDatabase>;
  let app: ReturnType<typeof createApp>;
  let project: Project;
  let start: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    database = createTestDatabase(); start = vi.fn(async () => { throw new Error('Project settings tests never start a provider.'); });
    app = createApp({ start });
    project = (await call<{ project: Project }>('/api/projects', 'POST', { name: 'Original organization', description: 'Original description', goal: 'Original goal', theme: 'ocean', categories: ['Engineering'], repositoryUrl: 'https://github.com/example/project', template: 'blank' })).data.project;
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); database.close(); });
  async function call<T>(path: string, method = 'GET', input?: unknown, owner = 'project-owner') {
    const response = await app.request(path, { method, headers: { 'oai-authenticated-user-id': owner, ...(input === undefined ? {} : { 'content-type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) }, { DB: database.db });
    return { status: response.status, data: await response.json() as T };
  }
  const patch = (input: unknown) => call<{ project: Project; error: { code: string } }>(`/api/projects/${project.id}`, 'PATCH', input);
  const events = () => database.sqlite.prepare("SELECT id,detail FROM activity WHERE project_id=? AND kind='office.updated'").all(project.id);
  function synchronizeTwoReads() {
    const original = OfficeStore.prototype.project;
    let count = 0, release: () => void = () => {};
    const barrier = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(OfficeStore.prototype, 'project').mockImplementation(async function (this: OfficeStore, projectId: string) {
      const value = await original.call(this, projectId);
      if (++count <= 2) { if (count === 2) release(); await barrier; }
      return value;
    });
  }

  it('rejects a stale full settings snapshot without reverting the first writer’s goal or palette', async () => {
    const first = await patch({ goal: 'First writer goal', theme: 'rose', expectedUpdatedAt: project.updatedAt });
    const stale = await patch({ name: 'Second writer local draft', description: project.description, goal: project.goal, theme: project.theme, categories: project.categories, repositoryUrl: project.repositoryUrl, expectedUpdatedAt: project.updatedAt });
    expect(first.status).toBe(200); expect(stale.status).toBe(409); expect(stale.data.error.code).toBe('project_changed');
    const current = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data.project;
    expect(current).toMatchObject({ name: project.name, goal: 'First writer goal', theme: 'rose' });
    expect(events()).toHaveLength(1); expect(start).not.toHaveBeenCalled();
  });

  it.each([true, false])('admits only one simultaneous settings writer with an explicit client revision: %s', async explicit => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(project.updatedAt));
    synchronizeTwoReads();
    const written = await Promise.all(['A', 'B'].map(label => patch({ goal: `Concurrent goal ${label}`, ...(explicit ? { expectedUpdatedAt: project.updatedAt } : {}) })));
    expect(written.map(result => result.status).sort()).toEqual([200, 409]);
    const winner = written.find(result => result.status === 200)!;
    expect((await call<ProjectDetail>(`/api/projects/${project.id}`)).data.project.goal).toBe(winner.data.project.goal);
    expect(Date.parse(winner.data.project.updatedAt)).toBe(Date.parse(project.updatedAt) + 1);
    expect(events()).toHaveLength(1);
  });

  it('advances versions under a repeated clock and leaves an unchanged settings save alone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(project.updatedAt));
    const beginning = Date.parse(project.updatedAt);
    let basis = project;
    for (let index = 1; index <= 3; index++) {
      const written = await patch({ goal: `Accepted goal ${index}`, expectedUpdatedAt: basis.updatedAt });
      expect(written.status).toBe(200); basis = written.data.project;
      expect(Date.parse(basis.updatedAt)).toBe(beginning + index);
    }
    const unchanged = await patch({ name: basis.name, goal: basis.goal, categories: basis.categories, repositoryUrl: basis.repositoryUrl, expectedUpdatedAt: basis.updatedAt });
    expect(unchanged.status).toBe(200); expect(unchanged.data.project.updatedAt).toBe(basis.updatedAt);
    expect(events()).toHaveLength(3); expect(new Set(events().map(event => event.id)).size).toBe(3);
    expect((await patch({ goal: 'Stale null basis', expectedUpdatedAt: null })).status).toBe(409);
  });

  it('preserves the active-work archive guard if a run starts after the initial check', async () => {
    const workerId = (await call<ProjectDetail>(`/api/projects/${project.id}`)).data.workers[0]!.id;
    const original = OfficeStore.prototype.first;
    let inserted = false;
    vi.spyOn(OfficeStore.prototype, 'first').mockImplementation(async function (this: OfficeStore, sql: string, values?: unknown[]) {
      const value = await original.call(this, sql, values);
      if (!inserted && sql.includes("AND r.status='working' LIMIT 1") && sql.includes('external_test_runs')) {
        inserted = true;
        database.sqlite.prepare("INSERT INTO runs(id,project_id,worker_id,request_id,provider,runtime,model,status) VALUES (?,?,?,?,'openai','chat','archive-fixture','running')").run(crypto.randomUUID(), project.id, workerId, crypto.randomUUID());
      }
      return value;
    });
    const result = await patch({ archived: true, expectedUpdatedAt: project.updatedAt });
    expect(inserted).toBe(true); expect(result.status).toBe(409); expect(result.data.error.code).toBe('active_work_conflict');
    expect(database.sqlite.prepare('SELECT archived,updated_at FROM projects WHERE id=?').get(project.id)).toMatchObject({ archived: 0, updated_at: project.updatedAt });
    expect(events()).toHaveLength(0); expect(start).not.toHaveBeenCalled();
  });

  it('preserves project ownership and does not expose private settings in audit entries', async () => {
    expect((await call(`/api/projects/${project.id}`, 'PATCH', { goal: 'Foreign edit', expectedUpdatedAt: project.updatedAt }, 'another-owner')).status).toBe(404);
    expect((await call(`/api/projects/${crypto.randomUUID()}`, 'PATCH', { goal: 'Missing office' })).status).toBe(404);
    expect((await patch({ repositoryUrl: 'https://user:password@example.com/repository', expectedUpdatedAt: project.updatedAt })).status).toBe(400);
    expect((await patch({ goal: 'PRIVATE-SETTINGS-MARKER', expectedUpdatedAt: project.updatedAt })).status).toBe(200);
    expect(JSON.stringify(events())).not.toContain('PRIVATE-SETTINGS-MARKER'); expect(start).not.toHaveBeenCalled();
  });
});
