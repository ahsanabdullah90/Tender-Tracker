# 07. Operations, Backups & Maintenance

## Production Data Protection Principles

The production operational environment contains Ahsan Abdullah's private bids, historical awards, and notes. The application enforces three iron rules:

1. **Strict Data Folder Boundary**:
   The live database lives in `data/tender_tracker.db`. Automated tests and seed scripts **never** access or mutate files in `data/`.
2. **Atomic Write-Ahead Logging (WAL)**:
   SQLite WAL ensures database integrity even during power outages or unexpected process terminations.
3. **No Irreversible Deletions Without Safe Confirmation**:
   **Clear Inbox** (Settings & data → Danger zone) deletes only `New Opportunity` and `Passed` tenders that are not bookmarked; `Watching`, active pipeline stages (`Under Review`, `Planned`, `Preparing Bid`, `Submitted`, `Won`, `Lost`) and starred bookmarks are strictly retained. The separate erase-everything action removes all tenders and the suppression list.

---

## Automated & Manual Database Backups

### Backup Creation

- **Automated**: The scheduler creates one daily rolling backup, `tender_tracker_YYYYMMDD_bundle.zip` (skipped if today's bundle, or an older loose `.db`, already exists), and then applies the rotation: every backup of the last 7 days, the newest backup of each of the last 4 ISO weeks and of each of the last 6 months are kept, the rest are deleted (dates are UTC, the clock the file names use). Only top-level `tender_tracker_*` files are rotated (bundles and older loose `.db`, daily and manual); `safety/` and any other file name are never touched, and leftover `-wal`/`-shm` files of backups whose `.db` is gone are removed. Total size is about 90 MB.
- **Manual**: Triggered on-demand via **Settings & data → Storage & logs → Back up now** (`POST /api/backups`), creating `tender_tracker_<timestamp>_manual_bundle.zip`.
- **Location**: Backups reside safely in `./data/backups/`.
- **Mechanism**: `writeCompactBundle` (`src/server/db/repositories/backupCompactRepo.ts`) copies the database with `VACUUM INTO` while the app keeps running, drops the `tenders_fts` search index (and its triggers) from that private copy, runs `VACUUM`, checks it (`integrity_check` ok, tender count matches the live count), bundles it with the Firm Vault, proposals and the operator's own uploaded tender files (`dossiers/<tenderId>/<file>`, at most 50 MB per file and 300 MB in all), verifies the bundle and deletes the temp copy. A failure leaves no partial file and the daily backup reports failure. A bundle is about 3 MB instead of 19 MB; the index is rebuilt on restore.
- **Pre-upgrade copy (UP-1)**: when the app starts and the database needs upgrading (a new schema version), it first writes `data/backups/pre-upgrade-v<N>-<yyyymmdd_hhmmss>/<same name>.zip` (N = the version being left; the same compact, verified bundle as a safety copy) and only then migrates. A copy is never overwritten: a second upgrade from the same version (after a restore, or a OneDrive Pull from a PC on the old version) makes a new dated folder; the newest 3 that hold a verified zip are kept; a failed attempt leaves no folder. If the copy cannot be made, no change is made and the app does not start: the tray says so (server exit code 78) and the cause is in the session log. Nothing is copied on a first start with an empty database. **Going back after a bad upgrade**: the bundle holds the old database, but any restore in the newer app upgrades it again straight away, and older code refuses a newer database. So quit the app, then either (a) install the fix and restore the bundle in the app (**Settings, Storage and logs, Backups** lists only normal backups, so first copy the zip into `data/backups/` as `tender_tracker_<yyyymmdd_hhmmss>_manual_bundle.zip`), or (b) with the previous version, move `data/tender_tracker.db`, `data/tender_tracker.db-wal` and `data/tender_tracker.db-shm` aside together, then put the `database/` file from the zip in place as `data/tender_tracker.db`. The previous version refuses a database the newer one has upgraded, so it cannot run route (a). Restoring a pre-upgrade copy is covered by `tests/api/backup-restore.test.ts`.
- **Safety copies**: before changing live data (a data fix, a clean-up script) run `npm run backup:safety -- <label>` (`scripts/backup-safety.ts`; before the Profiles migration also `npm run check:profile-migration -- <that copy>`; safe while the app runs, the database is opened read-only). It writes `data/backups/safety/<label>-<timestamp>.zip` in the same format. Safety copies (and the automatic `pre-restore` one) are kept 30 days, at most 5, oldest removed first; this applies only to `safety/`. Early hand-made zips there (one `<name>.db`, no manifest) are listed, downloaded and restored too (database only; Firm Vault and proposals are left alone).
- **Off-PC copy**: once a week the scheduler copies the newest bundle to `<OneDrive>\DNK Work\Tender Tracker Backups\` (OneDrive found as for the bid folders, `docs/10`) and keeps the newest 4 there. If OneDrive or the `DNK Work` folder is missing the copy is skipped quietly; the last outcome shows in the Backups panel.
- **OneDrive sync and PC clocks**: some sync checks compare one PC's times with the other's. If a PC's clock is behind, what its scans found just after a Pull may not be pushed on close, and the "snapshot is older than your last Push" question can be missed or shown wrongly. Keep both PCs on Windows automatic time. Your own unsynced changes are remembered without comparing clocks.
- **Monthly VACUUM**: once a month, between 03:00 and 05:00 local time and only when no scan or document download is running, the live database is vacuumed (about 43 MB down to about 25 MB). The last run is kept in `backup_vacuum_last_at` (`docs/03`).

### One-Click Restore from a `*_bundle.zip` (Upgrade 4.1)

Every daily or manual backup is a single verified `*_bundle.zip` holding the database, `data/firm-vault/`, `data/proposals/`, the operator's own uploaded tender files from `data/dossiers/` (uploads with **Client's document** ticked or not, and files on manual-entry tenders) and a SHA-256 `manifest.json`; documents downloaded from portals are not in a backup and are fetched again. The database is first copied to a temporary folder, bundled, the bundle re-read and verified, and the temporary copy removed, so no loose `.db` is left. Loose `.db` files from before bundles stay listed under "Older format" ("Database only", Download only) and are not cleaned automatically; delete them by hand when no longer needed. To restore one without stopping the app:

1. Open **Settings → Storage & logs → Backups** and click **Restore** on a `_bundle.zip` or safety-copy row (older plain `.db` rows have no Restore button).
2. Type `RESTORE` in the confirmation dialog and confirm. The server (`restoreBackupBundle` in `src/server/db/repositories/backupRepo.ts`, `POST /api/backups/:filename/restore`):
   - verifies the archive with `verifyBackupBundle` (`src/server/domain/zipArchive.ts`): CRC-32 per entry, every entry listed in `manifest.json` with a matching SHA-256 digest and size, only `database/`, `firm-vault/`, `proposals/` and `dossiers/` roots, exactly one SQLite file, and Zip-Slip rejection (`..`, absolute paths, drive letters, backslashes);
   - stages the files in `data/backups/.restore-staging-*` and runs `PRAGMA integrity_check` on the staged database;
   - writes a safety copy of the current state first: `data/backups/safety/pre-restore-<stamp>.zip`;
   - writes `data/backups/.restore-in-progress.json`, swaps `firm-vault/` and `proposals/` by directory rename, copies the database over the live connection with the SQLite backup API, recreates and rebuilds the search index (`ensureSearchIndex`, `src/server/db/searchIndex.ts`), runs schema migrations and writes the bundle's own uploaded tender files back (never replacing a file already there); any failure rolls the directories and the database back to the safety copy. If the app is closed in the middle, the marker makes the next start-up (`recoverInterruptedRestore`) put the previous database, Firm Vault and proposals back.
3. Click **Reload now** in the banner. To undo a restore, restore the `pre-restore-*.zip` safety copy the same way; that brings back the database, Firm Vault, proposals and own uploads, and the clean-up puts back any parked document folder of a returned tender (below).

**Tenders added after the backup:** after a restore their `data/dossiers/` folders are no longer matched by the database. The clean-up does not delete them: it parks them in `data/dossiers/.trash` (`data/proposals/.trash` for proposals) for 14 days, and puts a folder back when its tender returns (for example after undoing the restore). Documents downloaded from portals are not in a backup, so a restored tender whose folder is gone shows an empty document list until its documents are downloaded again.

**Restoring on another PC or in a different folder:** Firm Vault and proposal file paths are saved relative to the data folder (since `v26`, B2), so the restored files are found wherever the app's `data/` folder is. A backup made before `v26` holds full paths; the migration at the next start rewrites them, including paths from another PC whose file is not there but whose `firm-vault/` or `proposals/` folder is in the restored bundle.

A tampered, corrupted or unsafe bundle returns `400` and live data is not touched. Bundles kept outside `data/backups/` can be restored with `POST /api/backups/restore-upload` (`base64Data`, up to 10 MB decoded because of the 15 MB JSON body limit); larger bundles should be copied into `data/backups/` and restored from the list.

### Manual Backup Restoration (`.db` only)

To restore a plain `.db` backup by hand:

1. Stop the application cleanly so SQLite WAL checkpoints and closes:
   - **Desktop Tray Host:** Right-click the Tender Tracker tray icon and select **Quit Tender Tracker** (triggers graceful `/api/system/shutdown`).
   - **Console Fallback:** Press `Ctrl+C` in the terminal or terminate Node:
     ```powershell
     Get-Process -Name node | Stop-Process
     ```
2. Navigate to the `data/` directory.
3. Rename the current database:
   ```powershell
   Rename-Item tender_tracker.db tender_tracker.db.bak
   Remove-Item tender_tracker.db-wal, tender_tracker.db-shm -ErrorAction SilentlyContinue
   ```
4. Copy the chosen snapshot from `data/backups/`:
   ```powershell
   Copy-Item data/backups/tender_tracker_20261102.db data/tender_tracker.db
   ```
5. Restart the server (`start-tender-tracker.bat` / `npm start`, or `npm run dev` during development).

---

## Storage & Dossier Management

Bidding dossiers (PDFs, Word documents, scanned notices) are cached in `data/dossiers/<tenderId>/`.

### Storage Pruning, Automated Retention & Dossier Reconciliation

Over months of operation, passed and expired tenders can accumulate cached files.

- **Automated Retention Cycle (`src/server/services/retention.ts`)**: Runs every 5 minutes in the background, though its per-file check of the document lists runs at most hourly (at once after a tender is slimmed or removed, or a folder is parked or put back) so a large library does not stall the app (D4-3; the on-demand reconciliation below always checks every file) (when enabled in **Settings & data → Storage & logs**):
  1. **Passed Tender Slimming**: Purges cached dossier files from disk 2 minutes after a tender is marked `Passed`, while retaining the SQLite record for 10 days post-closing so Undo and historical notes keep working.
  2. **Expired Unreviewed Cleanup**: Auto-expires unreviewed, unbookmarked, unflagged `New Opportunity` rows after the configurable grace period (default 2 days past closing) and records them in `deleted_tenders`.
  3. **Aged-Out Undated Cleanup**: Retires undated, unreviewed notices 90 days after `COALESCE(publish_date, created_at)`.
  4. **Pending File Purges & Counter Cleanup**: Retries locked Windows file deletions (`pending_file_purges`) and prunes `ingest_vision_calls_YYYY-MM-DD` and `ingest_ai_text_calls_YYYY-MM-DD` counters older than 7 days. It also drops **Filtered out** rows 7 days after their closing date, or after 90 days when undated (`cleanExpiredFilteredTenders`).
- **On-Demand Dossier Reconciliation (`POST /api/system/dossiers/reconcile`)**: Audits `data/dossiers/` against `cached_dossiers` in SQLite, parking orphan folders older than 60 minutes in `.trash` (kept 14 days, put back when their tender returns) and pruning missing file references.
- **Document Ingest & Vision Budgets (Settings & data → AI Tools)**: Allows the operator to view daily Gemini Vision usage and adjust `upfrontTimeBudgetSec` (default 300s), `maxFileMb` (default 60 MB), `visionCallsPerScan` (default 20), and `visionCallsPerDay` (default 100).

---

## Daily Operational Health Checklist

At the beginning of each business day:

1. **Launch Tender Tracker**: Double-click **`Launch Tender Tracker.lnk`** (or **`start-tender-tracker.bat`** / **`npm run desktop`**) for the standalone window and system tray host, or run `npm run dev` during development.
2. **Check Network Status (Sidebar Footer)**:
   - Confirm the indicator shows **`Healthy`** (`Slow` pauses deep scans and background document queues while keeping quick scans available; `Offline` pauses all network tasks cleanly). Click **Recheck** if you just switched connections.
3. **Review the Today page and the notification bell**:
   - Check if any portal needs human verification (`hitl_required`). On the verification banner click **Open \<full portal name\>**, complete the challenge or sign in, and close the window (or click **Done, resume scan**); on the **Portals** page use **Verify now** → **I've finished**, or **Launch browser** on **Today**.
   - Check if any portal is in `error` state (Today → portals needing attention, or the **Portals** page).
4. **Review Corrigenda**:
   - Open **Alerts** (the sidebar badge counts waiting changes). Compare each change with the notice picture, then **Accept**, **Edit** or **Reject**.
5. **Process New Opportunities**:
   - Review the Inbox. For viable tenders, click "Track this bid" to move to `Under Review`. Pass unwanted notices.
   - For paper clippings or outside leads, click **Add tender** to create a manual notice or upload an image/PDF with AI auto-extraction.
6. **Update Pipeline**:
   - Update bid status, record proposal submission details, and note expected award dates.
