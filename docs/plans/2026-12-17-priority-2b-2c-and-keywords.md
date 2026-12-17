# Priority Learner 2B/2C & Education / LMS / AI Keyword Mapping Plan

Date: 2026-12-17
Status: Implemented and merged into `main` (2026-12-17, branch `feat/priority-2b-2c`); track & keyword updates applied to live DB after safety backup (`before-keywords-solar-tighten-20261217_064556.zip`)
Related: [2026-12-13-fit-disagreements-and-learned-priority.md](2026-12-13-fit-disagreements-and-learned-priority.md), [`docs/14-active-backlog.md`](../14-active-backlog.md)

## 1. Live Baseline (2026-12-17)

- **Decision threshold reached:** `triage_decisions` holds **262** deduplicated non-bulk, non-restore, non-undone decisions (**244 Pass**, **18 Track**) — well past the ~150-decision threshold for Priority Learner options `2B` and `2C`.
- **Fit coverage:** **215** of those decisions carry an AI fit score, and **197** carry `v23` fit snapshots (`fitScore`, `fitSectors`, `fitWorkTypes`).
- **Top 60+ passed sectors (why good-fit noise was still landing in Inbox):**
  - Solar & Energy: **28** passed
  - Education / Skills & TVET: **20** passed
  - Buildings & Civil: **19** passed
  - EdTech & IT: **14** passed

## 2. Option 2B — "Why ranked here" Priority Explanation

Goal: surface a concise, plain-English explanation of why a tender sits at its current Inbox priority rank without cluttering the card.

- **Pure explanation helper (`src/shared/priorityModel.ts`):**
  - Export `explainPriorityRanking` (re-exported via `src/client/components/inbox/priority.ts`) that takes the active priority inputs and learned model weights and returns the top 2–3 human-readable drivers (e.g., AI fit score, sector/track affinity, portal history, keyword match, closing deadline urgency).
- **UI integration (`src/client/components/inbox/DetailOverview.tsx`):**
  - Render a compact **"Why ranked here"** line in the detail overview panel using `explainPriorityRanking`.
- **Verification:**
  - Add unit tests for `explainPriorityRanking` and UI tests for `DetailOverview.tsx` under `tests/unit/` and `tests/ui/`.

## 3. Option 2C — Independent Fit Score & Fit-Affinity Learning

Goal: let the priority learner weigh AI fit signals (`fitScore`, `fitSectors`, `fitWorkTypes`) directly from historical Track/Pass decisions instead of relying only on keyword/track/portal weights.

- **Shared model types & scoring (`src/shared/priorityModel.ts`):**
  - Extend `PriorityWeights` and `LearnedPriorityAffinities` with `fitSlope` (learned fit-score weight) and shrunk `fitSectors` / `fitWorkTypes` affinities, keeping backward-compatible loading when older saved weights omit those fields.
  - Update `priorityScore` and `priorityReasons` to incorporate `fitSlope` and `fitSectors` / `fitWorkTypes` when present.
- **Learner & repository (`src/server/domain/priorityLearner.ts`, `src/server/db/repositories/triageDecisionsRepo.ts`, `src/server/services/priorityModelService.ts`):**
  - Feed `fitScore` and `v23` fit-snapshot sectors/work types from `triage_decisions` into `prepareSamples` and `fitContinuousWeights` with shrinkage/cold-start guards so sparse categories do not overfit.
  - Keep every modified `.ts`/`.tsx` file under `src/` at or below 500 lines (`GOV-10`).
- **Verification:**
  - Add unit and DB tests covering `fitSlope`, `fitSectors`/`fitWorkTypes` shrinkage, cold-start fallback, and backward-compatible weight deserialization.

## 4. Tailored Track & Keyword Mapping (Applied 2026-12-17)

Applied on 17 Dec 2026 after the safety copy `before-keywords-solar-tighten` (06:45 UTC). This section records what was changed, checked against that copy and the live data (P4-1).

### A. Track Toggles

1. **`Solar & Clean Energy` is OFF**, and its 5 starred words (`solarization`, `solar system`, `pv system`, `photovoltaic`, `net metering`) were removed. The 4 solar-titled tenders already in the Inbox at 06:45 are all still there; none was removed or hidden.
2. **`School, college & university works` stays ON but is tightened.** Wanted words cut from 22 to 10: removed `renovation`, `repair`, `M&R`, `maintenance`, `upgrade`, `boundary wall`, `missing facilities`, `AR/SR`, `building`, `refurbishment`, `whitewash`, `roof treatment`; added `campus development`, `new building`, `school building`. Ignore words grew by 18: `repair`, `M&R`, `maintenance`, `AR/SR`, `whitewash`, `roof treatment`, `boundary wall`, `water tank`, `washroom`, `toilet`, `plumbing`, `electrification`, `supervision`, `construction supervision`, `design supervision`, `painting`, `tiling`, `plaster`.
3. **`examination printing` stays starred** in `Curriculum, teaching & assessment` (added 05:18 UTC, 3 tenders returned; the keyword history logs only this change, the 06:45 changes were not logged there).

### B. Keyword Additions (as applied)

- **`Education consultancy & services` +10:** `education reform`, `foundational learning`, `out of school children`, `oosc`, `literacy program`, `numeracy`, `school improvement`, `education management`, `early childhood education`, `ece`
- **`Curriculum, teaching & assessment` +11:** `early childhood care and education`, `ece`, `ecce`, `instructional design`, `curriculum development`, `online course`, `course development`, `short course`, `training program`, `capacity building`, `courses`
- **`Technical education & skills training` +7:** `skills development`, `vocational training`, `workforce development`, `cbt`, `navttc`, `tevta`, `technical training`
- **`LMS, learning platforms & EdTech` +8:** `educational platform`, `e-learning`, `elearning`, `moodle`, `sis`, `online course`, `ai tutor`, `ai learning`
- **`Technology services` +9:** `ai platform`, `machine learning`, `generative ai`, `ai training`, `ai literacy`, `chatbot`, `intelligent tutoring`, `educational platform`, `lms`

### Effect (checked 17 Dec, read-only)

88 tenders came back from Filtered out to the Inbox after 06:45 (87 as New Opportunity; this counts every restore since, not only the keyword change); 3 brand-new tenders were scraped in that time. New by arrival date, Inbox / Review list: 15 Dec 4 / 9, 16 Dec 6 / 11, 17 Dec 92 / 87 so far.

### C. Profile Tune-Up Synergy

- Once the track/keyword changes above are confirmed and applied, run **Profile Tune-up** (`src/server/services/fitProfileTuner.ts`) so the AI tender-fit profile reflects the non-solar, Education / ECE / TVET / LMS / AI focus and the 262 live Track/Pass decisions.
