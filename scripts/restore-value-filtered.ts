/**
 * F2-14: brings back the Filtered out listings held for a value that is worded as a deposit (the D-3 bid-security bug); real stored figures stay filtered. Dry run by default:
 * it reads each listing's documents (nothing is saved) and prints what it would do. `--apply` restores the
 * listings that pass. Hidden: repair work, expired deadlines, listings no keyword group matches, and listings
 * whose re-read value is known and PKR 25M or less. Shown: above PKR 25M, or value unreadable or not stated.
 * Take a safety copy first: `npm run backup:safety -- value-restore`.
 * Usage: `npm run restore:value-filtered` (dry run) or `npm run restore:value-filtered -- --apply`.
 */
import { closeDatabase } from '../src/server/db/connection.js';
import { runValueRestore } from '../src/server/services/valueRestore.js';

const apply = process.argv.includes('--apply');
try {
  const rows = await runValueRestore({ apply });
  const counts = new Map<string, number>();
  for (const r of rows) {
    const key = r.decision.action === 'restore' ? 'restore' : `keep: ${r.decision.reason}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  console.log(`${apply ? 'APPLIED' : 'DRY RUN (nothing written)'}: ${rows.length} listings under PKR 3M rechecked.`);
  for (const [key, n] of counts) console.log(`  ${key}: ${n}`);
  for (const r of rows) {
    const d = r.decision;
    const what = d.action === 'restore' ? `restore, value ${d.valueLabel ?? 'none stated'}` : `keep (${d.reason})`;
    console.log(`- ${r.id} | was ${r.storedValue ?? '?'} | ${what} | ${r.portalId} | ${r.title.slice(0, 80)}`);
  }
} finally {
  closeDatabase();
}
