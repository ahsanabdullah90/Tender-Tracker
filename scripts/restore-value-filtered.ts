/**
 * F2-14 / F2-18: brings back Filtered out listings held for a value that is worded as a deposit (the D-3
 * bid-security bug); real stored figures stay filtered. Dry run by default: it reads each listing's documents
 * (nothing is saved) and prints what it would do. `--apply` restores the listings that pass, for good.
 * Hidden: repair work, expired deadlines, listings no keyword group matches, and listings whose re-read value
 * is known and PKR 25M or less. Shown: above PKR 25M, or value unreadable or not stated.
 * `--all-under-3m` (dry run only) rechecks every listing stored under PKR 3M, whatever its wording.
 * `--only <id>` limits the run to one listing (use it with `--apply`).
 * Take a safety copy first: `npm run backup:safety -- value-restore`.
 * Usage: `npm run restore:value-filtered` (dry run), `npm run restore:value-filtered -- --apply --only <id>`.
 */
import { closeDatabase } from '../src/server/db/connection.js';
import { runValueRestore } from '../src/server/services/valueRestore.js';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const scope = args.includes('--all-under-3m') ? ('under_3m' as const) : ('deposit_worded' as const);
const onlyIdAt = args.indexOf('--only');
const onlyId = onlyIdAt >= 0 ? args[onlyIdAt + 1] : undefined;
if (onlyIdAt >= 0 && (!onlyId || onlyId.startsWith('--'))) {
  console.error('--only needs a listing id, for example: --only tender-sppra-0123456789abcdef');
  process.exit(1);
}
try {
  const rows = await runValueRestore({ apply, scope, onlyId });
  const counts = new Map<string, number>();
  for (const r of rows) {
    const key = r.decision.action === 'restore' ? 'restore' : `keep: ${r.decision.reason}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const what = scope === 'under_3m' ? 'stored under PKR 3M' : 'with a deposit-worded or unreadable value';
  console.log(`${apply ? 'APPLIED' : 'DRY RUN (nothing written)'}: ${rows.length} listings ${what} rechecked.`);
  for (const [key, n] of counts) console.log(`  ${key}: ${n}`);
  const read = rows.filter(r => r.documentValue !== null).length;
  console.log(`  documents state a value: ${read}; state none: ${rows.length - read}`);
  for (const r of rows) {
    const d = r.decision;
    const verdict = d.action === 'restore' ? `restore, value ${d.valueLabel ?? 'none stated'}` : `keep (${d.reason})`;
    console.log(
      `- ${r.id} | was ${r.storedValue ?? '?'} | documents say ${r.documentValue ?? 'none'} | ${verdict} | ${r.portalId} | ${r.title.slice(0, 80)}`
    );
  }
} finally {
  closeDatabase();
}
