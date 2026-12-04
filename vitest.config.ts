import { defineConfig } from 'vitest/config';

// Run every suite on UTC, like the GitHub CI runners, so a test that only passes on a PKT
// machine fails locally too. Dates must resolve to PKT explicitly, never via the host zone.
process.env.TZ = 'UTC';

export default defineConfig({
  test: {
    testTimeout: 30000,
    // Plain runs use Vitest's default worker count (scales with the CPU). Coverage runs pin one
    // worker on the command line (test:coverage) so V8 coverage stays deterministic.
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'html'],
      include: ['src/**/*.ts', 'src/**/*.tsx', 'server.ts'],
      exclude: ['src/client/main.tsx', 'src/shared/types.ts'],
      // QA-2 coverage floor: the measured baseline (2026-12-02: lines 84.37%, functions 82.87%,
      // statements 81.9%, branches 72.79%) minus about 2 points. Raise these as coverage
      // grows; never lower them.
      thresholds: {
        lines: 82,
        functions: 81,
        statements: 80,
        branches: 71
      }
    },
    projects: [
      {
        test: {
          name: 'node',
          testTimeout: 30000,
          include: ['tests/{unit,db,scraper,api}/**/*.test.ts'],
          environment: 'node',
          setupFiles: ['./tests/setup/node-setup.ts']
        }
      },
      {
        test: {
          name: 'jsdom',
          testTimeout: 30000,
          include: ['tests/ui/**/*.test.{ts,tsx}'],
          environment: 'jsdom',
          setupFiles: ['./tests/setup/jsdom-setup.ts']
        }
      }
    ]
  }
});
