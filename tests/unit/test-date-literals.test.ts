/**
 * Time-bomb guard (audit F-1 / D1-4). A test that types a future date ("closes 2026-12-28") passes until that
 * date arrives, then fails for no reason. New tests must build such dates with `tests/setup/dates.ts`
 * (`daysFromNow`, `pktClosing`, `pktDateText`, `uploadFolder`), or mark the line `// explicit-now` when the date is
 * handed to the code under test as its "now" or is compared with another literal only.
 *
 * Existing files keep the future-dated ISO literals they already had (`test-date-baseline.json`); the count per
 * file may only go down. Far-future sentinels (year 2090 or later) are always fine. Only `YYYY-MM-DD` literals are
 * checked; `npm run test:timesweep -- 90` finds the rest by moving the clock.
 *
 * To lower the baseline after cleaning a file: `UPDATE_DATE_BASELINE=1 npx vitest run tests/unit/test-date-literals.test.ts`.
 */
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const TESTS_DIR = path.resolve(__dirname, '..');
const BASELINE_FILE = path.join(__dirname, 'test-date-baseline.json');
const SENTINEL_YEAR = 2090;
const ISO_DATE = /(?<![\d-])(20\d{2})-(\d{2})-(\d{2})(?![\d])/g;

function listTestFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'fixtures' ? [] : listTestFiles(full);
    return /\.(test|spec)\.tsx?$/.test(entry.name) && entry.name !== 'test-date-literals.test.ts' ? [full] : [];
  });
}

/** Number of future-dated ISO literals in a file, ignoring lines marked `explicit-now`. */
function countFutureLiterals(file: string, today: string): number {
  let count = 0;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (line.includes('explicit-now')) continue;
    for (const m of line.matchAll(ISO_DATE)) {
      const iso = `${m[1]}-${m[2]}-${m[3]}`;
      if (Number(m[1]) >= SENTINEL_YEAR) continue;
      if (iso > today && Number(m[2]) >= 1 && Number(m[2]) <= 12) count += 1;
    }
  }
  return count;
}

describe('test date literals (F-1)', () => {
  const today = new Date().toISOString().slice(0, 10);
  const counts: Record<string, number> = {};
  for (const file of listTestFiles(TESTS_DIR)) {
    const n = countFutureLiterals(file, today);
    if (n > 0) counts[path.relative(TESTS_DIR, file).replace(/\\/g, '/')] = n;
  }

  if (process.env.UPDATE_DATE_BASELINE === '1') {
    fs.writeFileSync(BASELINE_FILE, `${JSON.stringify(counts, null, 2)}\n`);
  }

  it('adds no new future-dated literal to a test file', () => {
    const baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8')) as Record<string, number>;
    const over = Object.entries(counts)
      .filter(([file, n]) => n > (baseline[file] ?? 0))
      .map(([file, n]) => `${file}: ${n} future date literal(s), baseline ${baseline[file] ?? 0}`);
    expect(
      over,
      'Build future dates with tests/setup/dates.ts, or mark an explicit-now line `// explicit-now` (see the file header).'
    ).toEqual([]);
  });
});
