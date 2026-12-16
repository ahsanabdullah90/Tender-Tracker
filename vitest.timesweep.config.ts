import { defineConfig } from 'vitest/config';

// Time-bomb sweep: the normal suite with the clock moved forward (see tests/setup/time-shift-setup.ts).
// `npm run test:timesweep -- 30` runs it for 30 days ahead. Never part of `npm run verify`.
process.env.TZ = 'UTC';

export default defineConfig({
  test: {
    testTimeout: 30000,
    projects: [
      {
        test: {
          name: 'node',
          testTimeout: 30000,
          include: ['tests/{unit,db,scraper,api}/**/*.test.ts'],
          // The agent-board test makes real git commits, whose timestamps the sweep cannot move.
          exclude: ['tests/unit/agent-board.test.ts'],
          environment: 'node',
          setupFiles: ['./tests/setup/node-setup.ts', './tests/setup/time-shift-setup.ts']
        }
      },
      {
        test: {
          name: 'jsdom',
          testTimeout: 30000,
          include: ['tests/ui/**/*.test.{ts,tsx}'],
          environment: 'jsdom',
          setupFiles: ['./tests/setup/jsdom-setup.ts', './tests/setup/time-shift-setup.ts']
        }
      }
    ]
  }
});
