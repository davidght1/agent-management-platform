import Fastify from 'fastify';

export interface AppOptions {
  databaseProbe?: () => Promise<void>;
}

/** Foundation only: no management routes are mounted before authentication exists. */
export function createApp(options: AppOptions = {}) {
  const app = Fastify({
    logger: false,
    bodyLimit: 262_144,
    trustProxy: false,
  });
  app.get('/health/live', async () => ({ status: 'ok', phase: 'foundation' }));
  app.get('/health/ready', async (_request, reply) => {
    if (!options.databaseProbe) return reply.code(503).send({ status: 'not_ready' });
    try {
      await options.databaseProbe();
      return { status: 'ready' };
    } catch {
      return reply.code(503).send({ status: 'not_ready' });
    }
  });
  return app;
}
