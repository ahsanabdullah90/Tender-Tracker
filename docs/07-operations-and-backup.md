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

- **Automated**: The scheduler creates one daily rolling backup, `tender_tracker_YYYYMMDD_bundle.zip` (skipped if today's bundle, or an older loose `.db`, already exists), and automatically prunes backups older than 15 days.
- **Manual**: Triggered on-demand via **Settings & data → Storage & logs → Back up now** (`POST /api/backups`), creating `tender_tracker_<timestamp>_manual_bundle.zip`.
- **Location**: Backups reside safely in `./data/backups/`.
- **Mechanism**: Uses the SQLite online backup API through `better-sqlite3` (`db.backup()` in `backupDatabase`, `src/server/db/repositories/backupRepo.ts`). It copies the database while the app keeps running and produces a consistent copy.

### One-Click Restore from a `*_bundle.zip` (Upgrade 4.1)

Every daily or manual backup is a single verified `*_bundle.zip` holding the database, `data/firm-vault/`, `data/proposals/` and a SHA-256 `manifest.json`. The database is first copied to a temporary folder, bundled, the bundle re-read and verified, and the temporary copy removed, so no loose `.db` is left. If bundling fails, the plain `tender_tracker_<date>.db` is kept and the failure logged. Loose `.db` files from before this change stay listed as "Database only (older format)" (Download only) and age out with the 15-day prune. To restore one without stopping the app:

1. Open **Settings → Storage & logs → Backups** and click **Restore** on a `_bundle.zip` row (older plain `.db` rows have no Restore button).
2. Type `RESTORE` in the confirmation dialog and confirm. The server (`restoreBackupBundle` in `src/server/db/repositories/backupRepo.ts`, `POST /api/backups/:filename/restore`):
   - verifies the archive with `verifyBackupBundle` (`src/server/domain/zipArchive.ts`): CRC-32 per entry, every entry listed in `manifest.json` with a matching SHA-256 digest and size, only `database/`, `firm-vault/` and `proposals/` roots, exactly one SQLite file, and Zip-Slip rejection (`..`, absolute paths, drive letters, backslashes);
   - stages the files in `data/backups/.restore-staging-*` and runs `PRAGMA integrity_check` on the staged database;
   - writes a safety copy of the current state first: `tender_tracker_<stamp>_pre_restore.db` and `tender_tracker_<stamp>_pre_restore_bundle.zip`;
   - swaps `firm-vault/` and `proposals/` by directory rename, copies the database over the live connection with the SQLite backup API, and runs schema migrations; any failure rolls the directories and the database back to the safety copy.
3. Click **Reload now** in the banner. To undo a restore, restore the `_pre_restore_bundle.zip` the same way.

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

- **Automated Retention Cycle (`src/server/services/retention.ts`)**: Runs every 5 minutes in the background (when enabled in **Settings & data → Storage & logs**):
  1. **Passed Tender Slimming**: Purges cached dossier files from disk 2 minutes after a tender is marked `Passed`, while retaining the SQLite record for 10 days post-closing so Undo and historical notes keep working.
  2. **Expired Unreviewed Cleanup**: Auto-expires unreviewed, unbookmarked, unflagged `New Opportunity` rows after the configurable grace period (default 2 days past closing) and records them in `deleted_tenders`.
  3. **Aged-Out Undated Cleanup**: Retires undated, unreviewed notices 90 days after `COALESCE(publish_date, created_at)`.
  4. **Pending File Purges & Counter Cleanup**: Retries locked Windows file deletions (`pending_file_purges`) and prunes `ingest_vision_calls_YYYY-MM-DD` and `ingest_ai_text_calls_YYYY-MM-DD` counters older than 7 days. It also drops **Filtered out** rows 7 days after their closing date, or after 90 days when undated (`cleanExpiredFilteredTenders`).
- **On-Demand Dossier Reconciliation (`POST /api/system/dossiers/reconcile`)**: Audits `data/dossiers/` against `cached_dossiers` in SQLite, removing orphan folders older than 60 minutes and pruning missing file references.
- **EPADS foreign-file repair (`scripts/cleanup-epads-foreign-files.ts`)**: For SPPRA/KPPRA tenders given other tenders' files. `npx tsx scripts/cleanup-epads-foreign-files.ts` (with `TENDER_DATA_DIR` set to the data folder) only lists them; `--apply` first copies the database to `data/backups/pre-epads-cleanup-<time>.db`, then moves the wrong files and the start-up purge's `dossiers/.trash/sppra-template-links/` into `data/quarantine/epads-foreign-files/<time>/` (with a `manifest.json`; nothing is deleted), and clears the affected tenders' text, Summary, quick brief, gap report and chat corpus so the worker rebuilds them from their own files.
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
