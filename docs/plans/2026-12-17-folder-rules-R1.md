# R-1: Folder Rules Investigation & Aligned Standard

Date: 2026-12-17
Status: Complete (owner confirmed: keep current OneDrive structure untouched)
Related: [2026-12-17-plan5-roadmap-chunks.md](2026-12-17-plan5-roadmap-chunks.md), [2026-12-17-profile-data-model-R0.md](2026-12-17-profile-data-model-R0.md), [2026-12-17-roadmap-decisions.md](2026-12-17-roadmap-decisions.md)

## 1. Sources Compared

1. **Operator's Folder Tracking Rules (`Folder Tracking Rules for Tender Tracker App.md`, v1.1, 14 Dec 2026)** and the **DNK opportunity update (10:30 AM & 4:30 PM PKT)**:
   - Expects **five stage folders** directly under `OneDrive / DNK Work / Opportunities/`: `To Be Decided`, `Planned`, `In Progress`, `Submitted`, `Closed`.
   - Every opportunity folder sits directly inside one of those five stage folders (`"Folders more than one level down are not opportunities"`).
   - Inside each opportunity folder: `.tender-tracker.json` (app marker), `tender.md` (DNK update marker), `<ID> Executive Summary.pdf` (DNK update summary), `01 Tender Documents/` (client-issued files only), and `02`–`04` subfolders (ignored and never touched by the DNK update).
2. **App implementation (`src/server/domain/bidFolderStages.ts`, `src/server/services/bidFolderStageSync.ts`, `src/server/services/bidFolderCopy.ts`)**:
   - Already implements the exact five stage folders, `.tender-tracker.json` v2, `01 Tender Documents/`, `fs.renameSync` moves (preserving OneDrive `folder_id`), never moving out of `Closed`, never guessing `Won`/`Lost`/`Cancelled` from `Closed`, and logging Pass removals to `.tender-tracker-log.txt`.
3. **Plan 5 Roadmap (`docs/plans/2026-12-17-studio-profiles-and-ops-roadmap.md`)**:
   - Four-subfolder opportunity layout (`01 Tender Documents`, `02 Internal Analysis`, `03 Reference Documents`, `04 Submission Package`), Profile-level root, and stage mapping.

## 2. Aligned Stage-to-Folder Map

| App Status | OneDrive Stage Folder | DNK Tracker Status |
|---|---|---|
| `Under Review` | `To Be Decided` | `Identified` |
| `Planned` | `Planned` | `Planned` |
| `Preparing Bid` | `In Progress` | `Preparing Bid` |
| `Submitted` | `Submitted` | `Submitted` |
| `Won` / `Lost` / `Cancelled` | `Closed` *(app never guesses which; asks operator)* | `Won` / `Lost` / `Cancelled` |
| `Passed` | *(None — moved to Recycle Bin + logged in `.tender-tracker-log.txt`)* | `Not Pursued` |

## 3. Aligned Rule Set (Owner Decision: Do Not Change Current OneDrive Structure)

1. **Keep existing OneDrive structure untouched:** Profile 1 stays at `...\DNK Work\Opportunities\<Stage>\<Opportunity Folder>\` so none of the existing opportunity folders (14 observed on 2026-12-17: 3 in `To Be Decided`, 4 in `Planned`, 2 in `In Progress`, 5 in `Submitted`, 0 in `Closed`) move or break the 10:30 AM / 4:30 PM DNK update.
2. **Independent Opportunities path per Profile:** When creating a new profile (`+ Add profile`), the operator chooses an independent Opportunities folder path for that profile rather than nesting Profile 1 under a new subfolder.
3. **Inside each opportunity folder (`01`–`04`):**
   - `01 Tender Documents/` stays strictly client-published files only.
   - `02 Internal Analysis/`, `03 Reference Documents/`, and `04 Submission Package/` are created **lazily** when Proposal Studio generates or saves files there; the DNK update ignores `02`–`04` folders completely.
   - Existing `.tender-tracker.json`, `tender.md`, and `<ID> Executive Summary.pdf` are never modified or deleted by Proposal Studio.

## 4. `Applied → Submitted` Verification (`G-6`)

- **Verified on live OneDrive (2026-12-17):** `C:\Users\Ahsan Abdullah\OneDrive\DNK Work\Opportunities\Submitted` already exists (with 5 folders) and `Applied` is already gone. No manual rename remains.
- **In code (`src/server/domain/bidFolderStages.ts`):** `Submitted` is the canonical folder name; `Applied` remains in `LEGACY_STAGE_NAMES` as a read-only alias for older stored `bid_folders_stages` memory.
