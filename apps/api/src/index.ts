import pg from 'pg';
import { createApp } from './app.js';

const port = Number(process.env.API_PORT ?? 4000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid API_PORT');
const pool = process.env.DATABASE_URL
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5, connectionTimeoutMillis: 3_000, query_timeout: 3_000 })
  : undefined;
// Idle connections can fail outside a readiness request; never serialize driver errors.
pool?.on('error', () => { console.error('Database connection unavailable.'); });
const app = createApp(pool ? { databaseProbe: async () => { await pool.query('SELECT 1'); } } : {});
app.addHook('onClose', async () => { await pool?.end(); });
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => { void app.close(); });
}
await app.listen({ port, host: process.env.API_HOST ?? '127.0.0.1' });
console.info(`API foundation listening on port ${port}; management endpoints are not implemented.`);
