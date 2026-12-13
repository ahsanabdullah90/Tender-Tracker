# Backup policy: options (2026-12-13, planning only)

## What backups hold today

- **Daily backup** (`tender_tracker_<date>_bundle.zip`, since today's merge): a full copy of the database (tenders, statuses, notes, keywords, settings, AI summaries, Filtered and Deleted lists) plus the Firm Vault and proposals (both empty today). The day before today's merge, each backup also left a loose `.db` copy.
- **Safety copies** (`before-*.db`, `pre-*.db`, the `pre-fit-check-…` folder): one-off full copies taken before a data fix. They are loose `.db` files, so the 15-day clean-up deletes them too.
- **Not in backups:** downloaded tender documents (`data/dossiers`, 469 MB). Pipeline bids already have copies in the OneDrive bid folders.

## Sizes (measured read-only on today's data)

| | Size |
|---|---|
| Backups folder now | **941 MB** (15 daily `.db` + bundle pairs, 5 safety copies at 41-48 MB each, 30 empty `-wal`/`-shm` leftovers) |
| Live database | 43.4 MB, of which **17.6 MB is empty space** never reclaimed and **12.3 MB is the search index** (rebuilt from the tenders) |
| One backup as made today (zipped) | about 18.7 MB |
| Compact copy (empty space removed), zipped | about 10 MB |
| Compact copy without the search index, zipped | **about 3.3 MB** (the index is rebuilt on restore) |

Free disk is 61 GB, so this is about keeping things tidy and recoverable, not about running out of space.

## Options

| | A. Lean and layered (recommended) | B. Simple trim | C. Bare minimum |
|---|---|---|---|
| Backup format | Compact, no search index, zipped (~3.3 MB) | Compact, zipped (~10 MB) | Compact, no search index, zipped (~3.3 MB) |
| Daily kept | 7 | 15 | 7 |
| Weekly kept | 4 (Sunday) | none | none |
| Monthly kept | 6 (1st of month) | none | none |
| Safety copies | Own `safety/` folder, zipped, kept 90 days, at most 10, never touched by the daily clean-up; Delete button in Settings | Kept 60 days | Kept 30 days |
| Off-PC copy | Weekly bundle also copied to OneDrive | No | No |
| Total disk | **about 90 MB** | about 200 MB | about 30 MB |
| How far back | 6 months | 15 days | 7 days |

All three also:
- Monthly, at a quiet hour, shrink the live database (it drops from 43 MB to about 25 MB and gets faster).
- One-off tidy-up of the current folder, which needs Ahsan's OK because it deletes files: remove the 30 empty `-wal`/`-shm` leftovers, and zip the 5 safety copies into `safety/`. This takes the folder from 941 MB to under 100 MB.
- Every backup is checked after it is written (it opens, and the tender count matches), and a restore rebuilds the search index.

## Build sketch (Option A, one Sonnet worker, about one thread)

`backupRepo.ts` (VACUUM INTO, drop search index in the copy, rotation rules, `safety/` folder and its own retention), a `createSafetyBackup(label)` helper that future data fixes call instead of hand-copying, restore rebuilding the search index, Settings > Data list showing Daily / Weekly / Monthly / Safety with Delete on safety copies, the OneDrive copy reusing the bid-folder OneDrive path. Tests for rotation, safety retention, restore with the index rebuilt. Docs: `docs/07`, `docs/10`, `docs/11` if a setting is added, `docs/12`, `docs/14`.
