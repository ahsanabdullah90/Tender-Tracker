# Finding good fits: keywords as a wide net, AI as the judge (2026-12-13, planning only)

No code has changed. Numbers below were measured read-only on the live database and the OneDrive bid folders on 13 Dec 2026.

## What the app already does

The idea "keywords cast a wide net, the AI decides" is half built already (`MATCH-10`, `services/tenderFit.ts`):

- Keyword groups decide what lands in the Inbox; everything else goes to **Filtered out** (since 5 Dec).
- The **AI fit check** (Claude Haiku, DeepSeek Flash backup) scores every open Inbox tender and every Filtered-out listing 0-100 against the line-of-work text in Settings, plus the last 10 Track and Pass titles.
  - Keyword match scoring under 50 moves to **Review**.
  - Filtered-out listing scoring 70+ comes back to the Inbox, 50-69 to Review.
  - The buyer list ("Priority education & tech organizations") and starred words are always kept, whatever the AI says.
- **Learned priority** (`priorityLearner.ts`, live since 12 Dec, 54 decisions) only ranks the Inbox; it never hides anything.
- M&R and up-to-PKR-25M tenders are never scored (`MATCH-12`).

## What the data says

| Finding | Number |
|---|---|
| Tracked tenders the keywords missed and only the AI found | **3 of 11** (27%): STEAM labs (PQ), STEAM robotics kits, Sindh foundation learning kits. All three are now bid folders DNK-26-021, 022, 023. |
| Tracked tenders the AI scored low (kept only by the buyer list) | 2 of 11: PITB contact-centre agents (40), PSEB AI Markaz CRM (35) |
| Inbox decisions that were Pass | **43 of 54** (80%) |
| Noisiest group | Education consultancy & services: 4 Track, 17 Pass (words like "evaluation", "assessment", "feasibility") |
| AI false alarms | 6 tenders scored 70+ that you passed: construction *supervision* consultancies (85, 82), small civil works for non-education buyers (75, 70), special-education civil works (80), an academic EOI (80) |
| Firm Vault | **Empty** (0 cards, 0 documents) |
| Past bids available as examples | 16 OneDrive bid folders (5 Applied, 1 In Progress, 1 Planned, 9 To Be Decided), 14 Pipeline tenders, 11 Track decisions |
| New listings per day | about 200-470 Filtered + 10-50 Inbox, roughly **10,000-12,000 a month** |

### The fit check has been stopped since 9 Dec

On 9 Dec its first run checked 649 items and logged **$3.01**, which is its whole $3 monthly budget, so it has skipped every run since ("budget used"). That run was priced before the 10 Dec price-list fix. At today's Haiku price ($0.10 in / $0.50 out per 1M tokens) the same tokens cost **about $0.10**. The cost is stored per call, so the old price stays on the books until January.

Waiting for a score right now: **39 Inbox tenders and 1,190 open Filtered-out listings**. Among them: "Establishment of 100 Primary School in Merged Districts" (KPPRA), "Citizen Experience Design Lab – training recording studio" (PDA), "Feasibility Study of Mini and Micro Grids" (BPPRA).

**Conclusion:** the keywords are not the only problem. The safety net that catches what they miss has been switched off by a stale price for four days, and it was never told about your past bids.

## Cost per listing

Measured on the 9 Dec run: about 290 input and 100 output tokens per listing (25 per call, no cache hits, because the fixed part of the prompt is shorter than Claude's caching minimum).

At Haiku 5.5 prices that is **about $0.00008 per listing**, so roughly **$0.80-1.00 a month** to score everything. Cost does not limit this; accuracy does.

## Three approaches

### A. Repair and tune (keywords stay in charge)

1. Fix the stall: count the fit spend at the current price list, and show a warning on Today when the check stops for budget, failure or no connection.
2. Send better examples: bid folder names and Pipeline titles as "what we pursued", recent Passes as "what we pass". Up to 30 each, instead of 10 Track/Pass titles.
3. Add your pass patterns to the line-of-work text: no construction supervision consultancy, no civil works unless for an education building, no goods-only purchases for schools unless labs, kits or learning material.

- **Cost:** about $1 a month.
- **Effort:** small (1 worker thread).
- **Leaves:** keyword upkeep as painful as today. The Inbox is still keyword-driven, so noise stays near 80% Pass.

### B. Wide net, AI decides (recommended)

A, plus:

1. **Keywords become a wide sector net**, not the judge. Keep a few broad groups (education and schools, skills and TVET, IT and EdTech, solar and energy) plus the buyer list. Ignore words shrink to hard exclusions you never want scored (M&R, up to PKR 25M, medical, legal, audit, vehicles). Fine-tuning words stops being your job.
2. **Inbox entry = AI fit**, for keyword matches and Filtered-out listings alike: fit 60+ goes to the Inbox, 40-59 to Review, below 40 stays Filtered out (still searchable). The buyer list and starred words still always go to the Inbox.
3. **Inbox order = learned priority**, which already uses the fit score and your Track/Pass history.
4. **Weekly tune-up suggestion:** once a week the app compares the AI's scores with what you did (the disagreements list exists already) and drafts edits to the line-of-work text, for example "you passed 4 supervision consultancies scored 80+". You accept or ignore. Cost is pennies, one Haiku call a week.
5. **A scorecard on Today:** "Of what you tracked in the last 30 days: X found by keywords, Y found only by AI, Z added by hand", and "Inbox pass rate". This shows whether it works without you reading logs.

- **Cost:** about $1-1.50 a month (everything scored once, plus re-scores after profile edits).
- **Effort:** 2-3 worker threads. Keyword-group simplification goes through the existing preview/undo, so nothing is lost.
- **Risk:** the AI under-scores some real fits (2 of 11 so far). The buyer list, the Review list, and a 40 cut-off rather than 50 cover that. Nothing is deleted; Filtered out keeps everything for 7 days after closing.

### C. Two-step AI with a document read

B, plus a second, deeper look for the ~10% that pass step 1. Haiku reads the tender's existing 500-word Summary (`SUM-1`, already made from the documents, so no extra document reading) and returns:

- fit
- "can we qualify?" (experience, turnover, JV rules)
- one line on why

Once the Firm Vault has content, that check also sees a short firm-capability summary, on Claude only and never DeepSeek, as agreed on 8 Dec.

- **Cost:** about $1.50-2 a month (about 1,000 deeper checks of ~3,000 tokens each).
- **Effort:** 1 more worker thread after B.
- **Leaves:** the qualification check is only as good as the Firm Vault, which is empty today.

## Recommendation

- **Now:** step A1 (the budget stall) as a bug fix, so the 1,229 waiting items get scored.
- **Then:** build **B**.
- **Later:** add **C's** second step after you have put your firm's key projects and turnover into the Firm Vault.

Success measures after 30 days:

- every tender you track reached your Inbox or Review list without you searching for it (today 3 of 11 needed the AI, which is stopped)
- Inbox pass rate drops from 80% to under 50%
- the Inbox holds about 5-10 new tenders a day

## Build order for B (independent chunks)

1. **Fit spend fix + Today warning** (`tenderFitRepo.ts`, `aiUsageRepo.ts`, `today/`). Small, can go first on its own.
2. **Examples and profile** (`tenderFitRepo.getFitExamples`, `services/bidFolderListings.ts` read-only, `domain/tenderFit.ts` prompt, `shared/tenderFit.ts` default text).
3. **Placement thresholds** (`shared/tenderFit.ts`, `domain/tenderFit.ts` place functions, `MATCH-10` in docs/13 after your approval) and the keyword-group simplification preview (data change through `/api/tracks/preview` and `/api/tracks/apply`, safety backup first).
4. **Weekly tune-up suggestion + Today scorecard** (new service, `routes/tenderFitRoutes.ts`, `today/`).

Chunks 1 and 4 touch `today/`, so they run one after another. Chunk 3 changes live data and needs your go.
