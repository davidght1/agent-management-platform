import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '127.0.0.1',
    proxy: {
      // Local-only identity simulation. This configuration is not part of the hosted Worker.
      '/api': { target: 'http://127.0.0.1:8787', changeOrigin: true, headers: {
        'oai-authenticated-user-id': 'local-office-owner',
        'oai-authenticated-user-email': 'developer@localhost',
        'oai-authenticated-user-full-name': 'Local developer',
        origin: 'http://127.0.0.1:8787',
      } },
    },
  },
});
