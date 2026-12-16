/**
 * Time-bomb sweep: runs the whole Vitest suite with the clock moved forward, to list tests whose fixture dates
 * only worked because "now" was recent (audit F-1 / D1-4).
 *
 *   npm run test:timesweep            # +30 days
 *   npm run test:timesweep -- 90      # +90 days
 *
 * See tests/setup/time-shift-setup.ts for what is shifted. Not part of `npm run verify`.
 */
import { spawnSync } from 'child_process';

const days = Number(process.argv[2] ?? '30');
if (!Number.isFinite(days)) {
  console.error('Usage: npm run test:timesweep -- <days ahead, e.g. 30>');
  process.exit(2);
}

const result = spawnSync('npx', ['vitest', 'run', '--config', 'vitest.timesweep.config.ts', '--reporter=dot'], {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, TT_TIME_SHIFT_DAYS: String(days) }
});
process.exit(result.status ?? 1);
