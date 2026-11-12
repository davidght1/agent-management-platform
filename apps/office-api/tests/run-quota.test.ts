import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection, Project, Run, Worker } from '@amp/office-contracts';
import { createApp } from '../src/app.js';
import { OfficeStore } from '../src/store.js';
import type { OfficeEnv } from '../src/types.js';
import { createTestDatabase } from './d1-adapter.js';

describe('provider API hourly quota', () => {
  let database: ReturnType<typeof createTestDatabase>;
  let app: ReturnType<typeof createApp>;
  let env: OfficeEnv;
  let start: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    database = createTestDatabase();
    env = { DB: database.db, OFFICE_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' };
    start = vi.fn(async () => ({ status: 'completed' as const, providerSessionId: null, output: 'Explicit quota-test fixture; no provider was called.', error: null }));
    app = createApp({ start, verify: async () => ({ models: ['quota-fixture'] }) });
  });
  afterEach(() => { vi.restoreAllMocks(); database.close(); });
  async function call<T>(path: string, input: unknown) {
    const response = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', 'oai-authenticated-user-id': 'quota-owner' }, body: JSON.stringify(input) }, env);
    return { status: response.status, data: await response.json() as T };
  }
  async function setup() {
    const project = (await call<{ project: Project }>('/api/projects', { name: 'Quota fixture', template: 'blank' })).data.project;
    const connection = (await call<{ connection: Connection }>('/api/connections', { name: 'Explicit API fixture', provider: 'openai', apiKey: 'fixture-no-provider-credential' })).data.connection;
    const worker = (await call<{ worker: Worker }>(`/api/projects/${project.id}/workers`, { name: 'API worker', role: 'Quota fixture', connectionId: connection.id, runtime: 'chat', model: 'quota-fixture' })).data.worker;
    return { project, worker, connection };
  }
  function seed(project: Project, worker: Worker, connection: Connection, count: number) {
    const insert = database.sqlite.prepare("INSERT INTO runs(id,project_id,worker_id,connection_id,request_id,provider,runtime,model,status,finished_at) VALUES (?,?,?,?,?,'openai','chat','quota-fixture','completed',strftime('%Y-%m-%dT%H:%M:%fZ','now'))");
    for (let index = 0; index < count; index++) insert.run(crypto.randomUUID(), project.id, worker.id, connection.id, crypto.randomUUID());
  }

  it.each([false, true])('blocks the 61st API run with desktop mode %s', async desktop => {
    env.DESKTOP_MODE = desktop;
    const { project, worker, connection } = await setup(); seed(project, worker, connection, 60);
    const result = await call<{ error: { code: string } }>(`/api/projects/${project.id}/workers/${worker.id}/messages`, { content: 'Quota check', requestId: 'api-sixty-one' });
    expect(result.status).toBe(429); expect(result.data.error.code).toBe('run_limit');
    expect(start).not.toHaveBeenCalled();
    expect(database.sqlite.prepare('SELECT count(*) AS n FROM runs').get()!.n).toBe(60);
  });

  it('rechecks the API quota atomically if another run appears after its precheck', async () => {
    const { project, worker, connection } = await setup(); seed(project, worker, connection, 59);
    const original = OfficeStore.prototype.memory;
    vi.spyOn(OfficeStore.prototype, 'memory').mockImplementationOnce(async function (this: OfficeStore, projectId: string) {
      seed(project, worker, connection, 1);
      return original.call(this, projectId);
    });
    const result = await call<{ error: { code: string } }>(`/api/projects/${project.id}/workers/${worker.id}/messages`, { content: 'Concurrent quota check', requestId: 'concurrent-sixty-one' });
    expect(result.status).toBe(409); expect(result.data.error.code).toBe('run_conflict');
    expect(start).not.toHaveBeenCalled();
    expect(database.sqlite.prepare('SELECT count(*) AS n FROM runs').get()!.n).toBe(60);
  });

  it('returns an existing API request without spending quota twice', async () => {
    const { project, worker, connection } = await setup(); seed(project, worker, connection, 59);
    const path = `/api/projects/${project.id}/workers/${worker.id}/messages`, input = { content: 'Idempotent quota check', requestId: 'same-api-request' };
    const first = await call<{ run: Run }>(path, input), repeated = await call<{ run: Run }>(path, input);
    expect(first.status).toBe(200); expect(repeated.status).toBe(200);
    expect(repeated.data.run.id).toBe(first.data.run.id); expect(start).toHaveBeenCalledOnce();
  });
});
