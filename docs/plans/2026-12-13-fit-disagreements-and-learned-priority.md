# Plan: fit disagreements list and learned priorities (2026-12-13, planning only)

## What already exists (checked in the repo and, read-only, in live data)

- **Learned priorities are already live.** Branch `feat/learned-priority` was merged on 2026-12-12 (`docs/12`). It trains on `triage_decisions`, starts at 10 decisions (at least 3 Track and 3 Pass), reaches full confidence at an effective 50, and re-ranks only Top picks and the Priority sort. Settings > AI Tools shows its confidence and top boosts and penalties, with an on/off toggle and **Reset learning**. The decision log holds **54 decisions (43 Pass, 11 Track) from 7 to 12 Dec**, so the model is already active. At about 11 a day, 150 decisions arrive in roughly 9 days of use.
- **The disagreements list is mostly built but not merged.** Branch `feat/triage-feedback-helpers` (`bdce2db`, 12 Dec) adds `domain/fitDisagreements.ts`, `sources/FitDisagreementsPanel.tsx` on the Tender fit check card, and also a Filtered-out recovery helper (`domain/filteredRecovery.ts`, `inbox/FilteredRecoveryBanner.tsx`, "offer the missing word when a tender is brought back"). `docs/14` still lists both as "not built yet". On 2026-12-13 another session was found mid-merge of this branch in the main checkout (docs/02 in conflict). That needs settling first.
- 108 of 269 stored tenders have a fit score. Undo already logs as `restore`, and the learner ignores `restore`. But a Pass followed by Undo within 6 s still leaves a `pass` row, which counts as a decision for both features.

## 1. Fit disagreements list: options

| | What | Effort |
|---|---|---|
| **A (recommended)** | Finish the existing branch: review it, merge it on today's main, and ignore a decision undone within 6 s (drop the row, or mark it `undone`, so neither the list nor the learner counts it). The list shows "AI said Good fit, you Passed" and "AI said Poor fit, you Tracked", newest first, with a link to the tender. | 1 worker, small |
| B | A, plus store the fit score on each decision when it is made (EXT-7: new columns on `triage_decisions`, a migration). Re-checking fit later then cannot rewrite history, and the list can say "the AI changed its mind". | 1 worker, medium (migration on live data, so a safety backup first) |
| C | B, plus use the disagreements to tune the fit check: a weekly summary of patterns ("you pass most UNDP consultancies the AI rates Good"), and optionally a few recent disagreements added as examples to the fit prompt. Costs a little more AI per check. | Later, once there are 30 or more disagreements |

## 2. Learned priorities: options

| | What | Effort |
|---|---|---|
| **A (recommended)** | Keep the model as it is. Add the 6 s undo rule (shared with 1A), and show "based on N decisions, confidence X%" on the Top picks heading so you can see it working. Review at 150 decisions (about a week from now). | Part of the 1A worker |
| B | A, plus a "Why ranked here" line in the tender detail listing the top 3 learned boosts and penalties for that tender. | 1 worker, small (client + one field in the API) |
| C | B, plus the fit verdict as an input to the learner, so Top picks combine your history with the AI's reading of the documents. Only worth it once option 1B has stored fit at decision time and there are about 150 decisions. | Later |

## Suggested build (if A + A)

One Sonnet worker, own worktree: rebase or redo `feat/triage-feedback-helpers` on today's main, add the 6 s undo rule in `triageDecisionsRepo.ts` and the learner, add the confidence line to the Top picks heading, then tests and docs (`docs/10`, `docs/12`, `docs/14`). The Filtered-out recovery helper on the same branch comes along unless Ahsan says otherwise.
