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

## 4. Tailored Track & Keyword Mapping (Staged for Owner Confirmation)

No live database edits have been applied yet. Once approved (and after taking a safety backup via `npm run backup:safety`), apply the following changes:

### A. Track Toggles & Open Question

1. **Turn OFF `Solar & Clean Energy`:** pauses its 5 `always_keep_keywords` (`solarization`, `solar system`, `pv system`, `photovoltaic`, `net metering`) until the firm has a dedicated solar entity (eliminates the 28 passed Solar & Energy tenders).
2. **Owner decision needed on `School, college & university works`:** keep **ON** if campus construction/civil works remain in scope, or turn **OFF** / tighten if Buildings & Civil tenders (19 passed) are outside target work.

### B. Proposed Keyword Additions Across Existing Live Tracks

- **`Curriculum, teaching & assessment`:**
  `early childhood education`, `early childhood care and education`, `ece`, `ecce`, `teacher training`, `teacher professional development`, `instructional design`, `learning outcomes`, `curriculum development`, `online course`, `course development`, `short course`, `training program`, `capacity building`
- **`Technical education & skills training`:**
  `technical education`, `tvet`, `skills development`, `vocational training`, `apprenticeship`, `workforce development`, `competency based training`, `cbt`, `navttc`, `tevta`, `youth skills`, `digital skills`
- **`LMS, learning platforms & EdTech`:**
  `learning management system`, `lms`, `educational platform`, `learning platform`, `e-learning`, `elearning`, `edtech`, `moodle`, `digital learning`, `online learning`, `virtual classroom`, `blended learning`, `student information system`, `sis`, `mooc`
- **`Technology services`:**
  `artificial intelligence`, `ai platform`, `machine learning`, `generative ai`, `ai training`, `ai literacy`, `data analytics`, `chatbot`, `intelligent tutoring`
- **`Education consultancy & services`:**
  `education reform`, `foundational learning`, `out of school children`, `oosc`, `literacy program`, `numeracy`, `school improvement`, `monitoring and evaluation`, `third party validation`, `education management`

### C. Profile Tune-Up Synergy

- Once the track/keyword changes above are confirmed and applied, run **Profile Tune-up** (`src/server/services/fitProfileTuner.ts`) so the AI tender-fit profile reflects the non-solar, Education / ECE / TVET / LMS / AI focus and the 262 live Track/Pass decisions.
