/**
 * Finds SPPRA / KPPRA tenders that hold other tenders' files and repairs them (docs/07).
 * Dry run by default: it only prints what it would do.
 *
 *   $env:TENDER_DATA_DIR="C:\Tender_Tracker\data"; npx tsx scripts/cleanup-epads-foreign-files.ts
 *   ... npx tsx scripts/cleanup-epads-foreign-files.ts --apply
 *
 * With --apply it first copies the database to data/backups/pre-epads-cleanup-<time>.db, then moves
 * each wrong file to data/quarantine/epads-foreign-files/<time>/<tenderId>/ (nothing is deleted),
 * moves the earlier start-up purge's files (dossiers/.trash/sppra-template-links) there too so the
 * trash does not expire them, unlinks the wrong files, and clears the affected tenders' text, Summary and quick brief so they are rebuilt.
 */
import fs from 'node:fs';
import path from 'node:path';

const apply = process.argv.includes('--apply');
const dataDir = path.resolve(process.env.TENDER_DATA_DIR || 'data');
const dbFile = path.join(dataDir, 'tender_tracker.db');
if (!fs.existsSync(dbFile)) {
  // Opening a missing database would create an empty one; stop instead.
  console.error(`No database at ${dbFile}. Set TENDER_DATA_DIR to the data folder.`);
  process.exit(1);
}
process.env.TENDER_DATA_DIR = dataDir;

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const { db } = await import('../src/server/db/connection.js');
const { planEpadsFileCleanup, applyEpadsFileCleanup } = await import('../src/server/services/epadsFileCleanup.js');

const plan = planEpadsFileCleanup();
for (const t of plan.tenders) {
  const reasons = [...new Set(t.foreign.map(f => f.reason))].join('; ') || 'none now';
  console.log(
    `${t.referenceNo ?? t.id}: ${t.foreign.length} wrong link(s), ${t.foreignFiles} saved file(s) [${reasons}]` +
      `${t.hadTrashedFile ? ', had a template file before' : ''}${t.resetText ? ', text/Summary/brief rebuilt' : ''}`
  );
}
console.log(
  `\n${plan.tenders.length} tender(s): ${plan.foreignLinks} wrong link(s), ${plan.foreignFiles} saved file(s) to quarantine, ` +
    `${plan.trashedFiles} file(s) from the earlier start-up purge to quarantine, ${plan.textResets} tender(s) to rebuild.`
);

if (!apply) {
  console.log('Dry run: nothing changed. Re-run with --apply to carry it out.');
} else {
  const backupDir = path.join(dataDir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, `pre-epads-cleanup-${stamp}.db`);
  db.pragma('wal_checkpoint(PASSIVE)');
  await db.backup(backupPath);
  console.log(`Backup: ${backupPath}`);
  const result = applyEpadsFileCleanup(plan, path.join(dataDir, 'quarantine', 'epads-foreign-files', stamp));
  console.log(
    `Applied: ${result.filesMoved + result.trashedFilesMoved} file(s) moved to quarantine, ${result.linksRemoved} link(s) and ${result.jobsRemoved} job(s) removed, ` +
      `${result.textReset} tender(s) reset, ${result.filesRequeued} file(s) queued to be read again.`
  );
  console.log(`Manifest: ${result.manifestPath}`);
}
db.close();
