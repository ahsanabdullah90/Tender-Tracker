import { defineConfig } from 'vitest/config';

// The journey test against the built app (UP-7). Kept apart from `npm test` because it needs `npm run build` first:
// `npm run test:e2e` does both, and `npm run verify` runs it after its builds.
process.env.TZ = 'UTC';

export default defineConfig({
  test: {
    include: ['tests/e2e/**/*.test.ts'],
    environment: 'node',
    testTimeout: 90000,
    hookTimeout: 30000,
    fileParallelism: false
  }
});
