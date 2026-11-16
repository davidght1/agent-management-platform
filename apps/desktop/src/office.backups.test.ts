import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection, DesktopJobInfo, DesktopModelDownload, DesktopProviderStatus, Project, Run, Worker } from '@amp/office-contracts';
import type { ProviderRunResult } from '../../office-api/src/providers/index.js';
import { openDesktopDatabase } from './database.js';
import { createDesktopOffice } from './office.js';
import type { DesktopRuntimes } from './runtimes.js';

const migrations = fileURLToPath(new URL('../../office-api/drizzle/', import.meta.url));
const owner = 'backup-route-fixture-owner';
const passphrase = 'fixture-backup-passphrase-1234';
type ErrorBody = { error: { code: string; message: string } };

/** Controlled native callbacks only: these checks never invoke file dialogs or provider inference. */
describe('protected desktop backup routes and local run cancellation', () => {
  let directory: string;
  let database: ReturnType<typeof openDesktopDatabase>;
  let office: ReturnType<typeof createDesktopOffice>;
  let runtimes: DesktopRuntimes;
  let downloads: DesktopModelDownload[];
  let runtimeBusy: boolean;
  let jobs: Map<string, { info: DesktopJobInfo; result: ProviderRunResult }>;
  let exportBackup: ReturnType<typeof vi.fn<(secret: string) => Promise<{ cancelled?: boolean; path?: string }>>>;
  let restoreBackup: ReturnType<typeof vi.fn<(secret: string) => Promise<{ cancelled?: boolean; path?: string }>>>;
  const releases: Array<() => void> = [];

  beforeEach(async () => {
    directory = await realpath(await mkdtemp(join(tmpdir(), 'office-backup-routes-')));
    database = openDesktopDatabase(join(directory, 'office.sqlite'), migrations);
    downloads = []; runtimeBusy = false; jobs = new Map();
    const states: DesktopProviderStatus[] = [{ provider: 'ollama', installed: true, authenticated: true, authMode: 'local', status: 'ready', models: ['fixture-local:3b'], message: 'Controlled local connection; no live model.' }];
    runtimes = {
      status: async () => states,
      refreshModels: async () => states,
      login: async provider => ({ id: crypto.randomUUID(), provider, status: 'failed', message: 'Not used in this route fixture.' }),
      logout: async () => {}, openOfficialTool: async () => {},
      pullModel: async model => ({ id: crypto.randomUUID(), model, status: 'queued', completed: 0, total: 0, message: 'Not downloaded.' }),
      pullModels: async () => [], cancelDownload: async () => {}, downloads: () => downloads,
      permissions: () => [], decidePermission: async () => {},
      start: vi.fn(async (input, scope) => {
        const id = `desktop_${input.requestId}`;
        const result: ProviderRunResult = { status: 'running', providerSessionId: id, output: '', error: null };
        jobs.set(id, { info: { id, provider: 'ollama', projectId: scope.projectId, workerId: scope.workerId, workDirectory: scope.workDirectory, observations: [] }, result });
        return result;
      }),
      poll: async input => jobs.get(input.providerSessionId)!.result,
      jobInfo: id => jobs.get(id)?.info,
      cancelJob: vi.fn(async id => { const job = jobs.get(id); if (!job) throw new Error('Unknown fixture job.'); job.result = { ...job.result, status: 'cancelled', error: 'Stopped by the route fixture.' }; }),
      hasActiveWork: () => runtimeBusy || [...jobs.values()].some(job => job.result.status === 'running') || downloads.some(download => ['queued', 'downloading'].includes(download.status)),
      dispose: async () => {},
    };
    exportBackup = vi.fn(async secret => { expect(secret).toBe(passphrase); return { path: join(directory, 'chosen.aob') }; });
    restoreBackup = vi.fn(async secret => { expect(secret).toBe(passphrase); return { path: join(directory, 'fresh-workspace') }; });
    office = createDesktopOffice({ database, encryptionKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', userId: owner, dataDirectory: directory, version: 'route-test', platform: 'test', runtimes, portableBackup: { export: exportBackup, restore: restoreBackup } });
  });
  afterEach(async () => {
    for (const release of releases.splice(0)) release();
    await office.dispose(); database.close(); await rm(directory, { recursive: true, force: true });
  });

  async function call<T = ErrorBody>(path: string, method = 'GET', input?: unknown, identity: string | null = owner, origin?: string) {
    const response = await office.fetch(new Request(`http://127.0.0.1:8000${path}`, { method, headers: { ...(identity ? { 'oai-authenticated-user-id': identity } : {}), ...(input === undefined ? {} : { 'content-type': 'application/json' }), ...(origin ? { origin } : {}) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) }));
    return { status: response.status, body: await response.json() as T };
  }
  async function setup() {
    const connection = await call<{ connection: Connection }>('/api/desktop/connections', 'POST', { provider: 'ollama' });
    expect(connection.status).toBe(201);
    const project = await call<{ project: Project }>('/api/projects', 'POST', { name: 'Backup route fixture', template: 'blank' });
    const worker = await call<{ worker: Worker }>(`/api/projects/${project.body.project.id}/workers`, 'POST', { name: 'Local builder', role: 'Developer', connectionId: connection.body.connection.id, runtime: 'ollama', model: 'fixture-local:3b' });
    expect(worker.status).toBe(201);
    return { project: project.body.project, worker: worker.body.worker };
  }
  async function startRun(project: Project, worker: Worker) {
    const started = await call<{ run: Run }>(`/api/projects/${project.id}/workers/${worker.id}/messages`, 'POST', { content: 'Controlled route fixture only.', requestId: crypto.randomUUID() });
    expect(started.status).toBe(200); expect(started.body.run.status).toBe('running');
    return started.body.run;
  }
  function holdExport() {
    let release: () => void = () => {};
    let entered: () => void = () => {};
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    releases.push(release);
    exportBackup.mockImplementationOnce(async secret => { expect(secret).toBe(passphrase); entered(); await waiting; return { cancelled: true }; });
    return { started, release };
  }

  it('requires the protected owner and same origin before a native callback can run', async () => {
    expect((await call('/api/desktop/backups/export', 'POST', { passphrase }, null)).status).toBe(401);
    expect((await call('/api/desktop/backups/restore', 'POST', { passphrase }, 'other-owner')).status).toBe(401);
    expect((await call('/api/desktop/backups/export', 'POST', { passphrase }, owner, 'https://other.example')).status).toBe(403);
    expect(exportBackup).not.toHaveBeenCalled(); expect(restoreBackup).not.toHaveBeenCalled();
    const success = await call<{ path: string }>('/api/desktop/backups/export', 'POST', { passphrase });
    expect(success.status).toBe(200); expect(success.body.path).toBe(join(directory, 'chosen.aob')); expect(exportBackup).toHaveBeenCalledOnce();
  });

  it('rejects invalid or extra passphrase fields without calling native dialogs', async () => {
    for (const input of [{ passphrase: 'short' }, { passphrase: 'x'.repeat(1025) }, {}, { passphrase, destination: '/renderer/chosen/path' }, { passphrase: 123456789012 }]) {
      const result = await call('/api/desktop/backups/export', 'POST', input);
      expect(result.status).toBe(400); expect(JSON.stringify(result.body)).not.toContain(passphrase);
    }
    expect(exportBackup).not.toHaveBeenCalled();
  });

  it('keeps reads available while a native dialog blocks all mutations and concurrent backup requests', async () => {
    const gate = holdExport();
    const first = call<{ cancelled: boolean }>('/api/desktop/backups/export', 'POST', { passphrase });
    await gate.started;
    expect((await call('/api/projects')).status).toBe(200);
    const mutation = await call('/api/projects', 'POST', { name: 'Must not be created' });
    expect(mutation.status).toBe(409); expect(mutation.body.error.code).toBe('workspace_transfer_active');
    const competing = await call('/api/desktop/backups/restore', 'POST', { passphrase });
    expect(competing.status).toBe(409); expect(competing.body.error.code).toBe('workspace_transfer_active');
    expect(restoreBackup).not.toHaveBeenCalled();
    gate.release(); expect(await first).toEqual({ status: 200, body: { cancelled: true } });
    expect((await call('/api/projects', 'POST', { name: 'Allowed after native dialog closes' })).status).toBe(201);
    expect(exportBackup).toHaveBeenCalledOnce();
  });

  it('returns cancellation and safe callback failures without leaking a passphrase or holding the transfer lock', async () => {
    restoreBackup.mockResolvedValueOnce({ cancelled: true });
    expect(await call('/api/desktop/backups/restore', 'POST', { passphrase })).toEqual({ status: 200, body: { cancelled: true } });
    exportBackup.mockRejectedValueOnce(new Error(`Sensitive callback failure ${passphrase}`));
    const failed = await call('/api/desktop/backups/export', 'POST', { passphrase });
    expect(failed.status).toBe(400); expect(failed.body.error.code).toBe('backup_failed');
    expect(JSON.stringify(failed.body)).not.toContain(passphrase); expect(JSON.stringify(failed.body)).not.toContain('Sensitive callback failure');
    expect((await call('/api/projects', 'POST', { name: 'Still writable after backup failure' })).status).toBe(201);
    expect((await call('/api/desktop/backups/export', 'POST', { passphrase })).status).toBe(200);
  });

  it('requires idle database runs, native work and active downloads before opening a backup dialog', async () => {
    runtimeBusy = true;
    expect((await call('/api/desktop/backups/export', 'POST', { passphrase })).body.error.code).toBe('workspace_busy');
    runtimeBusy = false;
    downloads.push({ id: 'fixture-download', model: 'fixture:3b', status: 'queued', completed: 0, total: 0, message: 'Controlled queued download.' });
    expect((await call('/api/desktop/backups/restore', 'POST', { passphrase })).body.error.code).toBe('workspace_busy');
    downloads[0]!.status = 'cancelled';
    const { project, worker } = await setup();
    await startRun(project, worker);
    // Keep only the durable active run; a native adapter reporting idle must not override it.
    for (const job of jobs.values()) job.result.status = 'completed';
    const active = await call('/api/desktop/backups/export', 'POST', { passphrase });
    expect(active.status).toBe(409); expect(active.body.error.code).toBe('workspace_busy');
    expect(exportBackup).not.toHaveBeenCalled(); expect(restoreBackup).not.toHaveBeenCalled();
  });

  it('does not export a terminal workflow with an unconfirmed stop pending', async () => {
    const { project, worker } = await setup();
    database.sqlite.prepare("INSERT INTO desktop_workflows(id,owner_id,project_id,worker_id,task_id,goal,definition_hash,status,phase,attempt,max_attempts,max_duration_minutes,detail,checks_json,created_at,updated_at,stop_pending) VALUES(?,?,?,?,?,?,?,'failed','stopped',1,3,10,?,'[]',?,?,1)").run(crypto.randomUUID(), owner, project.id, worker.id, crypto.randomUUID(), 'Fixture workflow', 'a'.repeat(64), 'Cancellation is unconfirmed.', new Date().toISOString(), new Date().toISOString());
    const result = await call('/api/desktop/backups/export', 'POST', { passphrase });
    expect(result.status).toBe(409); expect(result.body.error.code).toBe('workspace_busy'); expect(exportBackup).not.toHaveBeenCalled();
  });

  it('rejects cancellation through another office or another owner and stops only the exact local run', async () => {
    const { project, worker } = await setup();
    const run = await startRun(project, worker);
    const foreign = await call<{ project: Project }>('/api/projects', 'POST', { name: 'Different office', template: 'blank' });
    const path = `/api/desktop/projects/${project.id}/runs/${run.id}/cancel`;
    expect((await call(`/api/desktop/projects/${foreign.body.project.id}/runs/${run.id}/cancel`, 'POST', {})).status).toBe(404);
    expect((await call(path, 'POST', {}, 'different-owner')).status).toBe(401); expect(runtimes.cancelJob).not.toHaveBeenCalled();
    const stopped = await call<{ run: Run }>(path, 'POST', {});
    expect(stopped.status).toBe(200); expect(stopped.body.run.status).toBe('cancelled'); expect(runtimes.cancelJob).toHaveBeenCalledExactlyOnceWith(run.providerSessionId);
  });

  it.each(['job-id', 'job-provider', 'job-worker'] as const)('rejects a mismatched native %s before cancellation', async mismatch => {
    const { project, worker } = await setup();
    const run = await startRun(project, worker);
    const job = jobs.get(run.providerSessionId!)!;
    if (mismatch === 'job-id') job.info.id = 'desktop_unrelated-native-job';
    if (mismatch === 'job-provider') job.info.provider = 'codex';
    if (mismatch === 'job-worker') job.info.workerId = crypto.randomUUID();
    const stopped = await call(`/api/desktop/projects/${project.id}/runs/${run.id}/cancel`, 'POST', {});
    expect(stopped.status).toBe(409); expect(stopped.body.error.code).toBe('run_stop_unavailable'); expect(runtimes.cancelJob).not.toHaveBeenCalled();
  });
});
