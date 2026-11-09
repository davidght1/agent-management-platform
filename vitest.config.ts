import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['apps/**/*.test.ts', 'packages/**/*.test.ts', 'agents/**/*.test.ts'],
    testTimeout: 15_000,
    hookTimeout: 30_000,
  },
});
