import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { OUTPUT_INCOMPLETE_PREFIX } from '@amp/office-contracts';
import { openDesktopDatabase } from '../../desktop/src/database.js';
import { OfficeStore } from '../src/store.js';

const databases: ReturnType<typeof openDesktopDatabase>[] = [];
afterEach(() => { for (const database of databases.splice(0)) database.close(); });

describe('bounded run history with a large scoped diagnostic set', () => {
  it('evaluates the fixed diagnostic set independently of history rows while preserving every latest actionable diagnostic', async () => {
    const database = openDesktopDatabase(':memory:', fileURLToPath(new URL('../drizzle/', import.meta.url))); databases.push(database);
    const sqlite = database.sqlite, project = randomUUID(), sibling = randomUUID(), foreign = randomUUID();
    for (const [id, owner] of [[project, 'synthetic-scaling-owner'], [sibling, 'synthetic-scaling-owner'], [foreign, 'different-synthetic-owner']]) sqlite.prepare('INSERT INTO projects(id,owner_id,name) VALUES(?,?,?)').run(id, owner, 'Synthetic scoped scale office');
    const worker = (office = project, status = 'idle') => { const id = randomUUID(); sqlite.prepare("INSERT INTO workers(id,project_id,name,role,status) VALUES(?,?,'Synthetic worker','Controlled fixture',?)").run(id, office, status); return id; };
    const run = (workerId: string, status: 'running' | 'completed' | 'failed' | 'cancelled', date: string, office = project, error: string | null = null, id = randomUUID()) => {
      sqlite.prepare("INSERT INTO runs(id,project_id,worker_id,request_id,provider,runtime,model,status,error,created_at,finished_at) VALUES(?,?,?,?,'openai','chat','synthetic-model',?,?,?,?)").run(id, office, workerId, randomUUID(), status, error, date, status === 'running' ? null : date); return id;
    };
    const busyHistoryWorker = worker();
    for (let i = 0; i < 300; i++) run(busyHistoryWorker, 'completed', new Date(Date.UTC(2026, 0, 1) + i * 1_000).toISOString());
    const failed = run(worker(), 'failed', '2020-01-01T00:00:00.000Z');
    const cancelled = run(worker(project, 'paused'), 'cancelled', '2021-01-01T00:00:00.000Z');
    const incomplete = run(worker(), 'completed', '2022-01-01T00:00:00.000Z', project, OUTPUT_INCOMPLETE_PREFIX + 'Controlled truncation warning');
    const errorWorker = run(worker(project, 'error'), 'completed', '2023-01-01T00:00:00.000Z');
    const sameTimeWorker = worker();
    const oldFailure = run(sameTimeWorker, 'failed', '2024-01-01T00:00:00.000Z', project, null, 'ffffffff-ffff-4fff-8fff-ffffffffffff');
    const latestCompleted = run(sameTimeWorker, 'completed', '2024-01-01T00:00:00.000Z', project, null, '00000000-0000-4000-8000-000000000001');
    const active = run(worker(), 'running', '2019-01-01T00:00:00.000Z');
    const siblingFailure = run(worker(sibling), 'failed', '2026-02-01T00:00:00.000Z', sibling);
    const foreignFailure = run(worker(foreign), 'failed', '2026-02-01T00:00:00.000Z', foreign);
    const store = new OfficeStore(database.db, 'synthetic-scaling-owner');
    let captured: { sql: string; values: unknown[] } | undefined;
    const all = store.all.bind(store);
    store.all = (sql, values = []) => { captured = { sql, values }; return all(sql, values); };
    const rows = await store.actionableCollection('runs', project, 80);
    const ids = rows.map(row => String(row.id));
    expect(rows).toHaveLength(85);
    expect(ids[0]).toBe(active);
    for (const id of [failed, cancelled, incomplete, errorWorker]) expect(ids).toContain(id);
    for (const id of [oldFailure, latestCompleted, siblingFailure, foreignFailure]) expect(ids).not.toContain(id);
    const terminalDates = rows.slice(1).map(row => String(row.created_at));
    expect(terminalDates).toEqual([...terminalDates].sort().reverse());
    expect(captured).toBeDefined();
    // No wall-clock promise: check the actual SQLite plan has no diagnostic list
    // correlated to the outer history row. The per-worker latest scalar remains.
    const plan = sqlite.prepare('EXPLAIN QUERY PLAN ' + captured!.sql).all(...captured!.values as string[]).map(row => String(row.detail));
    expect(plan.some(detail => detail.includes('CORRELATED LIST SUBQUERY'))).toBe(false);
    expect(plan.some(detail => detail.includes('LIST SUBQUERY'))).toBe(true);
    expect(await store.actionableCollection('runs', foreign, 80)).toEqual([]);
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });
});
