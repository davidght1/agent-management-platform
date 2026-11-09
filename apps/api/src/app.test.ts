import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';

describe('foundation API exposure', () => {
  it('is live without advertising database readiness', async () => {
    const app = createApp();
    try {
      expect((await app.inject('/health/live')).statusCode).toBe(200);
      expect((await app.inject('/health/ready')).statusCode).toBe(503);
      expect((await app.inject('/v1/agents')).statusCode).toBe(404);
    } finally { await app.close(); }
  });
  it('reports dependency failure without returning connection details', async () => {
    const app = createApp({ databaseProbe: async () => { throw new Error('private-credential'); } });
    try {
      const response = await app.inject('/health/ready');
      expect(response.statusCode).toBe(503);
      expect(response.body).not.toContain('private-credential');
    } finally { await app.close(); }
  });
  it('becomes ready when the database probe succeeds', async () => {
    const app = createApp({ databaseProbe: async () => {} });
    try { expect((await app.inject('/health/ready')).statusCode).toBe(200); }
    finally { await app.close(); }
  });
});
