/**
 * Read-only report (D-3c): lists the listings on the Filtered out list because their estimated value was at or
 * below PKR 25M, so the operator can check whether the value was really a bid-security figure (the D-3 bug
 * read "Bid security 2% of the bid cost" as the tender value). Nothing is changed or restored: "Bring back"
 * on a listing queues its documents again and the fixed extractor reads the value afresh.
 * Usage: `npm run report:value-filtered` (set TENDER_DATA_DIR to use another data folder).
 */
import Database from 'better-sqlite3';
import { DB_PATH } from '../src/server/domain/paths.js';
import { listValueFilteredListings } from '../src/server/db/repositories/valueFilteredReportRepo.js';

const source = new Database(DB_PATH, { readonly: true, fileMustExist: true });
try {
  const rows = listValueFilteredListings(source);
  console.log(`Filtered out for value (PKR 25M or less): ${rows.length} listings, lowest value first.`);
  console.log(
    'Values under PKR 3M are the likeliest bid-security mistakes (a 2% to 5% security on a PKR 25M+ tender).'
  );
  for (const r of rows) {
    const flag = r.valuePkr !== null && r.valuePkr < 3_000_000 ? '*' : ' ';
    console.log(
      `${flag} ${r.id} | ${r.estimatedValue ?? '?'} | ${r.portalId} | ${r.title.slice(0, 90)} | filtered ${r.filteredAt}`
    );
  }
} finally {
  source.close();
}
