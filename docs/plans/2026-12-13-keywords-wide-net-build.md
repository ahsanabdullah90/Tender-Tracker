# Build plan: keywords as a wide net, AI fit as the judge (Option B)

Approved by Ahsan on 2026-12-13 (project chat): Option B. Remove the fit-check budget cap for now. Bid folder names and Pipeline titles may go to the AI as examples. Construction supervision consultancy and civil works not for education buildings are not our work. **Inbox target: 10-15 new tenders a day.**

Background and measurements: [`2026-12-13-keywords-wide-net.md`](2026-12-13-keywords-wide-net.md).

## Rules for every worker

- Work in a worktree under `.worktrees\`, on a new branch off the latest `main`. Read `AGENTS.md` first.
- Docs travel with each commit: `docs/12`, `docs/14` §0, and the rows of `AGENTS.md` §4 that apply. Run targeted tests while working and `npm run verify` once at the end.
- Never read or change `data/`, except where a step below names it and Ahsan has said go.
- Do not merge. Report the branch to the coordinator, who asks Ahsan before merging.
- The fit check must never send Firm Vault data, and firm-private features keep their Claude-only rule (`isFallbackAllowed`).

## Chunks

| # | Chunk | Can start | Touches |
|---|---|---|---|
| 1 | Fit check engine: no cap, better examples, one placement rule | now | `services/tenderFit.ts`, `domain/tenderFit.ts`, `shared/tenderFit.ts`, `db/repositories/tenderFitRepo.ts`, `routes/tenderFitRoutes.ts`, `sources/TenderFitSection.tsx` |
| 2 | Today card: fit check health and scorecard | now, alongside 1 | new `db/repositories/fitScorecardRepo.ts`, new `routes/fitScorecard.routes.ts`, new `today/FitCheckCard.tsx`, `today/todayData.ts`, `TodayScreen.tsx` |
| 3 | Weekly tune-up suggestion for the line-of-work text | after 1 is merged | new `services/fitProfileTuner.ts`, new `domain/fitProfileTuner.ts`, `runtime/schedulerTasks.ts`, `sources/TenderFitSection.tsx`, `routes/tenderFitRoutes.ts` |
| 4 | Calibrate the Inbox cut and widen the keyword net (live data) | after 1 and 2 are merged and the app has run 3-4 days; **needs Ahsan's go** | `shared/tenderFit.ts` (one constant), live keyword groups through `/api/tracks/preview` + `/api/tracks/apply` |

Chunks 1 and 2 share no files. Chunk 2 only reads `TenderFitStatus` fields that chunk 1 keeps (`state`, `runsNow`, `pending`, `reviewCount`, `lastRun`, `engineLabel`). Chunk 3 waits for 1 because both edit `TenderFitSection.tsx` and `tenderFitRoutes.ts`. Shared docs (`docs/04`, `docs/10`, `docs/12`, `docs/14`) will conflict at merge; the merging thread resolves those by hand.

### Chunk 1: Fit check engine (Sonnet High, one thread, three commits)

Paths are under `src/server/` unless they start with `src/`.

**1a. Remove the monthly budget cap.**
- `runTenderFitCheck` no longer stops for spend. Drop the `budget_used` skip and its message (`src/client/components/sources/TenderFitSection.tsx` line ~21).
- Remove the "Monthly budget" field from Settings, and `monthlyCapUsd` from `PUT /api/ai/fit` (reject it as an unknown field or ignore it; say which in `docs/04`).
- Keep "Spent this month: US$x" as plain information.
- Remove `getFitMonthlyCapUsd`/`setFitMonthlyCapUsd`, `FIT_DEFAULT_MONTHLY_CAP_USD`, `FIT_MAX_MONTHLY_CAP_USD` and the `ai_fit_monthly_cap_usd` setting key from code and from `docs/03`, `docs/11` and `docs/13` MATCH-10. The key has no row in live data, so no migration is needed.
- The AI processing window, the 2-hour back-off after a failure and the batch limit per run stay as they are.

**1b. Better examples and line-of-work text.**
- `getFitExamples` returns up to 30 "pursued" and up to 30 "passed" titles. Pursued means:
  - Track/keep decisions
  - tenders now in `Under Review`, `Planned`, `Preparing Bid`, `Submitted`, `Won` or `Lost` (a lost bid was still our kind of work)
  - OneDrive bid folder names that have no linked tender (e.g. `Freelancing_Bootcamp_PITB`, `NAVTTC IC`, `UET CBE RFP`)

  Strip `DNK-26-0xx` prefixes from folder names. Read the folder names in the service layer (`services/tenderFit.ts` via the bid-folder service, folder root from its existing setting) and pass them into `FitContext`. `tenderFitRepo` must not import services (`GOV-9`). Passed means non-bulk Pass decisions.
- `DEFAULT_FIT_PROFILE` in `src/shared/tenderFit.ts`:
  - Add: "We do not bid on construction supervision or design-supervision consultancy, or on civil works for buildings that are not schools, colleges, universities or training institutes."
  - Add, from the tracked list: "We do bid on supplying school science, STEAM and robotics labs and kits, foundation learning kits, and printing of learning material when bought for schools."

  Live data has no saved `ai_fit_profile`, so the default is what runs.
- Keep the prompt's fixed part first (`cachePrefix`) so caching starts working once it is long enough.

**1c. One placement rule for matched and filtered listings.**
- Replace `FIT_KEEP_MIN`, `FIT_RESCUE_REVIEW_MIN` and `FIT_RESCUE_INBOX_MIN` with `FIT_INBOX_MIN = 60` and `FIT_REVIEW_MIN = 40`.
- Keyword-matched tender:
  - 60+ stays in the Inbox
  - below 60 goes to Review (never Filtered out)
- Filtered-out listing:
  - 60+ comes back to the Inbox
  - 40-59 goes to Review
  - below 40 stays Filtered
- Buyer-list and starred-word tenders always stay in the Inbox (`isAlwaysKept`, unchanged). Operator-engaged tenders are never moved (`OPERATOR_ENGAGED_SQL`, unchanged).
- `fit_rescued` stays as a record of "found by AI" (chunk 2 counts it), but no longer changes the threshold.
- Existing scores are not re-placed by code. Chunk 4 re-scores everything once with Ahsan's go.
- Update `docs/13` MATCH-10 (operator decision changed, so this is allowed), `docs/10` (what Inbox and Review mean now) and `docs/12`.

**Tests**
- `tests/unit/tender-fit-*`: placement table, examples builder with folder names, no budget skip.
- `tests/db/tender-fit*`: examples query with Pipeline statuses.
- `tests/api/tender-fit-*`: PUT without the cap.
- `tests/ui/tender-fit*`: Settings without the budget field.

**After merge** (merging thread): restart the app. The next fit run scores the ~1,230 waiting items, at about $0.10 on Haiku.

### Chunk 2: Today card (Sonnet High, parallel with 1)

One card on Today, "Finding good fits", below the portal watch line.

**Health line**
- Shows "Fit check: last ran <time>, <n> waiting" from `GET /api/storage` → `ai_fit` (existing `buildFitStatus`).
- Shows a warning when:
  - the check is not connected
  - its last run ended in an error
  - it has not run for more than 24 hours while items wait

  This is the warning that would have caught the 9 Dec stall.

**Scorecard** (last 30 days, new read-only endpoint `GET /api/fit/scorecard` in a new `routes/fitScorecard.routes.ts`, SQL in a new `db/repositories/fitScorecardRepo.ts`):
- Tracked tenders split three ways:
  - found by keywords (`fit_rescued = 0`, portal not `manual`)
  - found only by AI (`fit_rescued = 1`)
  - added by hand (`portal_id = 'manual'`)

  Use `triage_decisions` (decision `track`/`keep`) joined to `tenders`, plus tenders now in Pipeline stages.
- Inbox pass rate: non-bulk Pass ÷ (Pass + Track) decisions.
- New Inbox tenders per day, 7-day average, against the 10-15 target. "New in Inbox" means created or rescued into the Inbox that day and not in Review; use `created_at` and the rescue time `fit_checked_at` with `fit_rescued = 1`.

**Files and docs**
- Client: new `today/FitCheckCard.tsx`, data loading in `today/todayData.ts`, one line in `TodayScreen.tsx`. Keep each file at or under 500 lines.
- Docs: `docs/04` (endpoint), `docs/02` (new modules), `docs/10` (Today card), `docs/12`, `docs/14`.

**Tests**
- `tests/db/fit-scorecard*`, `tests/api/fit-scorecard*`, `tests/ui/today-screen*`
- `npm run test:visual` and `npm run test:a11y` for the card

### Chunk 3: Weekly tune-up suggestion (Sonnet High, after chunk 1 merges)

**What it does**
- Once a week (`runtime/schedulerTasks.ts`, inside the AI processing window), when there are at least 5 new disagreements since the last suggestion, one `tender_fit` AI call drafts an edit to the line-of-work text. Disagreements are tracked tenders scored under 60, or passed ones scored 60+; use `domain/fitDisagreements.ts` and the fit snapshot saved on each decision (merged 13 Dec).
- The prompt gets:
  - the current text
  - up to 20 disagreement titles with score and decision

  Never Firm Vault data.
- The AI returns the whole new text plus up to 3 one-line reasons, for example "You passed 4 supervision consultancies scored 80+".

**How it is shown**
- Settings → AI Tools, fit section: "Suggested change" with a word diff, **Use this** / **Dismiss**.
- Use this saves through `setFitProfile` and marks all open items for a fresh score (`resetFitChecks`).
- Nothing changes without a click.
- Storage: one `app_settings` key (e.g. `ai_fit_profile_suggestion`, JSON with text, reasons, created_at, based_on_decision_count). No schema change.

**Files, cost, docs and tests**
- Files: new `domain/fitProfileTuner.ts` (prompt, reply parsing), new `services/fitProfileTuner.ts`, `runtime/schedulerTasks.ts`, `routes/tenderFitRoutes.ts` (GET/POST suggestion, dismiss), `sources/TenderFitSection.tsx`.
- Cost: one call a week, ~3,000 tokens, well under $0.01 a month.
- Docs: `docs/03` and `docs/11` (setting key), `docs/04`, `docs/10`, `docs/13` MATCH-10 (suggestion only, operator applies), `docs/12`, `docs/14`.
- Tests: unit tests for prompt/parse, an api test for use/dismiss, a ui test for the Settings panel, and a scheduler test for the weekly gate.

### Chunk 4: Calibrate and widen the net (Opus High planning thread, with Ahsan's go; about 3-4 days after 1 and 2 are live)

1. Take a safety copy (`npm run backup:safety -- pre-wide-net`).
2. Re-score once with the new prompt: the existing `POST /api/ai/fit/recheck` (`resetFitChecks`). That is ~1,800 items, about $0.15.
3. Read the Today scorecard and the live database read-only: new Inbox per day at the 60 cut-off.
   - Estimate from today's old-prompt scores: 46 of ~1,775 scored listings (2.6%) are 60+ and 84 are 40-59. At ~300 new listings a day that is about 8 a day at 60+, plus buyer-list ones, so close to 10-15.
   - Move `FIT_INBOX_MIN` between 55 and 65 to hit 10-15 a day (a one-line code change on a branch).
4. Widen the net:
   - Through the keyword preview, keep the nine groups but drop ignore words the AI now handles (for example "stationery" hid the AJK exam-printing tender).
   - Keep only hard exclusions: M&R, PKR 25M (already `MATCH-12`), medical, legal, audit, vehicles, food, uniforms/cloth.
   - Preview first, show Ahsan the in/out counts, apply only on his go, undoable in Recent changes.

## Monthly AI cost after all chunks

Haiku 5.5 at $0.10 in / $0.50 out per 1M tokens:

| | Cost |
|---|---|
| Fit check scoring ~10-12k listings a month | ~$0.80-1.00 |
| Re-scores after text changes | ~$0.15 each |
| Weekly tune-up | under $0.01 |
| **Total** | **about $1-1.50 a month** |

No budget cap, as Ahsan chose. "Spent this month" stays visible in Settings.

## Follow-up

Reminder set for 17 Dec 2026 to check that the keyword updates work as Ahsan wants. That check is chunk 4.

This plan and the measurement plan live on branch `plan/keyword-wide-net` (worktree `.worktrees\plan-keyword-wide-net`). The thread that merges chunk 1 also merges that branch (docs only).
