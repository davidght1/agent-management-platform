import { createApp } from './app.js';
import { serveAsset } from './assets.js';
import type { OfficeEnv } from './types.js';

const app = createApp();
export default {
  fetch(request: Request, env: OfficeEnv, context: ExecutionContext) {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/api/') || path === '/mcp') return app.fetch(request, env, context);
    return serveAsset(request) ?? new Response('Not found', { status: 404 });
  },
};
