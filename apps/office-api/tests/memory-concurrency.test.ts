import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, ProjectMemory } from '@amp/office-contracts';
import { createApp } from '../src/app.js';
import { OfficeStore } from '../src/store.js';
import { createTestDatabase } from './d1-adapter.js';

describe('shared project memory optimistic concurrency', () => {
  let database: ReturnType<typeof createTestDatabase>;
  let app: ReturnType<typeof createApp>;
  let start: ReturnType<typeof vi.fn>;
  let project: Project;
  beforeEach(async () => {
    database = createTestDatabase(); start = vi.fn(async () => { throw new Error('Memory tests must never start a provider.'); });
    app = createApp({ start });
    project = (await call<{ project: Project }>('/api/projects', 'POST', { name: 'Memory concurrency fixture', template: 'blank' })).data.project;
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); database.close(); });
  async function call<T>(path: string, method = 'GET', input?: unknown, owner = 'memory-owner') {
    const response = await app.request(path, { method, headers: { 'oai-authenticated-user-id': owner, ...(input === undefined ? {} : { 'content-type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) }, { DB: database.db });
    return { status: response.status, data: await response.json() as T };
  }
  async function memory() { return (await call<{ memory: ProjectMemory }>(`/api/projects/${project.id}`)).data.memory; }
  function save(content: string, expectedUpdatedAt?: string | null) {
    return call<{ memory: ProjectMemory; error: { code: string } }>(`/api/projects/${project.id}/memory`, 'PUT', { content, ...(expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt }) });
  }
  function events() { return database.sqlite.prepare("SELECT id,detail FROM activity WHERE project_id=? AND kind='memory.updated'").all(project.id); }
  function synchronizeTwoReads() {
    const original = OfficeStore.prototype.memory;
    let count = 0, release: () => void = () => {};
    const barrier = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(OfficeStore.prototype, 'memory').mockImplementation(async function (this: OfficeStore, projectId: string) {
      const value = await original.call(this, projectId);
      if (++count <= 2) { if (count === 2) release(); await barrier; }
      return value;
    });
  }

  it('preserves the first client save when a second client submits its old load basis', async () => {
    const basis = await memory();
    const first = await save('First client text', basis.updatedAt);
    const stale = await save('Unsaved second client text', basis.updatedAt);
    expect(first.status).toBe(200); expect(stale.status).toBe(409); expect(stale.data.error.code).toBe('memory_changed');
    expect(await memory()).toEqual(first.data.memory); expect(events()).toHaveLength(1);
    expect(events()[0]!.detail).toBe(''); expect(start).not.toHaveBeenCalled();
  });

  it.each([true, false])('admits only one simultaneous writer with a client version token: %s', async explicit => {
    const basis = await memory();
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(basis.updatedAt!));
    synchronizeTwoReads();
    const written = await Promise.all([save('Concurrent client A', explicit ? basis.updatedAt : undefined), save('Concurrent client B', explicit ? basis.updatedAt : undefined)]);
    expect(written.map(result => result.status).sort()).toEqual([200, 409]);
    const winner = written.find(result => result.status === 200)!;
    expect(await memory()).toEqual(winner.data.memory); expect(events()).toHaveLength(1);
    expect(Date.parse(winner.data.memory.updatedAt!)).toBe(Date.parse(basis.updatedAt!) + 1);
  });

  it('compares an explicit null basis atomically when legacy memory has no saved row', async () => {
    database.sqlite.prepare('DELETE FROM project_memory WHERE project_id=?').run(project.id);
    expect(await memory()).toEqual({ content: '', updatedAt: null });
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    synchronizeTwoReads();
    const written = await Promise.all([save('Initial A', null), save('Initial B', null)]);
    expect(written.map(result => result.status).sort()).toEqual([200, 409]);
    expect(await memory()).toEqual(written.find(result => result.status === 200)!.data.memory);
    expect(events()).toHaveLength(1);
  });

  it('advances versions under a repeated clock and records one receipt per accepted edit', async () => {
    let basis = await memory();
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(basis.updatedAt!));
    const beginning = Date.parse(basis.updatedAt!);
    for (let index = 1; index <= 3; index++) {
      const written = await save(`Accepted version ${index}`, basis.updatedAt);
      expect(written.status).toBe(200); basis = written.data.memory;
      expect(Date.parse(basis.updatedAt!)).toBe(beginning + index);
    }
    expect(events()).toHaveLength(3); expect(new Set(events().map(event => event.id)).size).toBe(3);
    expect((await save('Stale null overwrite', null)).status).toBe(409); expect(events()).toHaveLength(3);
  });

  it('scopes reads and edits to the owner and path office without logging memory content', async () => {
    const other = (await call<{ project: Project }>('/api/projects', 'POST', { name: 'Other office', template: 'blank' })).data.project;
    const basis = await memory();
    expect((await save('PRIVATE-MEMORY-CONTENT', basis.updatedAt)).status).toBe(200);
    expect((await call(`/api/projects/${project.id}/memory`, 'PUT', { content: 'Foreign overwrite', expectedUpdatedAt: basis.updatedAt }, 'foreign-owner')).status).toBe(404);
    expect((await call(`/api/projects/${crypto.randomUUID()}/memory`, 'PUT', { content: 'Missing office' })).status).toBe(404);
    expect((await call(`/api/projects/${project.id}/memory`, 'PUT', { content: 'Cross office injection', projectId: other.id })).status).toBe(400);
    expect((await call<{ memory: ProjectMemory }>(`/api/projects/${other.id}`)).data.memory.content).toBe('');
    expect(JSON.stringify(events())).not.toContain('PRIVATE-MEMORY-CONTENT'); expect(start).not.toHaveBeenCalled();
  });
});
