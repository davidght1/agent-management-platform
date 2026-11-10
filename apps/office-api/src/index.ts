import { createApp } from './app.js';
import { serveAsset } from './assets.js';
import type { OfficeEnv } from './types.js';

const app = createApp();
export default {
  fetch(request: Request, env: OfficeEnv, context: ExecutionContext) {
    if (new URL(request.url).pathname.startsWith('/api/')) return app.fetch(request, env, context);
    return serveAsset(request) ?? new Response('Not found', { status: 404 });
  },
};
