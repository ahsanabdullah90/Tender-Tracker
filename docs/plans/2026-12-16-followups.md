# Plan 2: follow-ups found while building, 16 Dec 2026

Status 17 Dec: every chunk is merged or done except F2-11, F2-22 (24 Dec) and the solar keep-words question (F2-10 is done). Approved as follow-ups of Plan 1 (`audit/2026-12-16-fable-audit-fixes.md`) or by Ahsan's decisions below. Queue: `worker-queue.md`, Plan 2.

| Chunk | What | Files | Source |
|---|---|---|---|
| F2-1 | Stop generic fiscal-year references (e.g. "2026-27") merging unrelated tenders; make the unrelated-tenders guard work within one portal too; tests. | `domain/referenceNo.ts`, `services/deduplicator.ts`, tests | `audit/reviews/2026-12-16-d3-capture.md` |
| F2-2 | Read-only list of live tenders wrongly filtered out by the bid-security value bug (D3-2). No changes. | read-only query; output to project files `audit/` | same review |
| F2-3 | Firm-private jobs (Proposal Studio, gap analysis, Vault extract/OCR) can only use Claude: remove other providers from their choices in AI Tools and refuse them in the server. | `src/shared/aiTools.ts`, `db/repositories/aiConfigRepo.ts`, `services/textAiClient.ts`, `sources/ToolModelRoutingPanel.tsx` | Decision 16 Dec |
| F2-4 | Show a notice on Today when the daily AI cap is hit (fit check, summaries and chat stop silently now). | `today/` (new notice), AI spend status from `aiConfigRepo.ts` | `audit/reviews/2026-12-16-d5-ai-privacy-cap.md` |
| F2-5 | Search fallback never finds tenders with an empty reference or description (likely NULL in a concatenation); fix with a test. | `db/repositories/tenderQueriesRepo.ts`, tests | Worker 3, 16 Dec |
| F2-6 | bid-folder-stages "retries its own move after a locked file" fails under full-suite load; make it wait on the retry, not a fixed time. Test-only if possible. | `tests/unit/bid-folder-stages*` (source `services/bidFolder*.ts` only if needed) | Worker 1, 16 Dec |
| F2-7 | `AGENTS.md` Â§0: "Merge to `main` only after the owner approves the plan". | `AGENTS.md` | `audit/instructions-audit.md` I-6 |
| F2-8 | Safety copies kept 30 days, at most 5 (was 90 days / 10), in `backupCompactRepo.ts`/`backupRepo.ts`; tests; docs 07, 10, 11. | `db/repositories/backupCompactRepo.ts`, `db/repositories/backupRepo.ts`, tests, docs 07/10/11 | Decision 16 Dec |
| F2-9 | One-time: delete the 9 loose old `.db` files (296 MB, Nov 29 to Dec 12) and the 2 manual Dec 11 bundles (37 MB) in `data\backups`; folder 498 MB to about 165 MB. List them by name on a card in Worker 1's thread first. | `data\backups` (live data, no code) | Decision 16 Dec |
| F2-10 | AJK: restore tender AJKPPRA-6775 and add "exam printing" as a starred word; safety copy first; app running. | live data via the app (no code) | Decision 13 Dec (option A) |
| F2-11 | 17 Dec matching review, wide-net chunk 4 (`docs/plans/2026-12-13-keywords-wide-net-build.md`): measure new Inbox tenders a day, set the fit cut-off for 10-15 a day, drop the soft ignore words. Show the exact change first. | live settings and keywords (no code) | Decision 16 Dec |
| F2-12 | When no Claude key is set, the four firm-private screens (Proposal Studio, gap analysis, Vault extract, Vault OCR) say "needs a Claude key" instead of failing. | the four screens' components, `src/shared/aiTools.ts` | `audit/reviews/2026-12-16-d5b-claude-only.md` |
| F2-13 | Re-add the Vault scan backup-path test dropped in D-5b. | `tests/unit/` Vault scan tests | same review |

## Chunks added after the table (all merged or done)

- F2-2/F2-18 list of tenders filtered by the bid-security bug; dry run: 196 re-read, 45 state a value (all 25M or less), 151 state none (merged)
- F2-14 tender 41 restored; one no-value tender restored with --only; F2-19 restores are sticky (merged/done)
- F2-15 5 scanned tenders re-read with the fixed OCR (done)
- F2-17 jszip declared as a dev dependency (merged)
- F2-21 refresh skips files it already has (merged)
- F2-25 no daily spend cap on Claude calls; DeepSeek and Gemini keep the $3/day default (merged)

## Decisions

- **16 Dec 2026, 08:18 UTC.** Q: "Should Worker 3 run the matching review tomorrow (17 Dec)?" Ahsan: "1. Yes". Q: "Phase 1Bâ€¦ Should Worker 3 start it after its current fixes?" Ahsan: "3. Yes" (moved to Worker 1 as heavy).
- **16 Dec 2026, 08:20 UTC.** Q: firm-private jobs can still be pointed at DeepSeek by hand; block or warn? Ahsan: "4. We need to keep Claude."
- **16 Dec 2026, 08:22 UTC.** Card "Clean up backups: delete old copies and shorten safety-copy keeping?" Ahsan chose "Clean up and tighten" (delete 11 old files, 333 MB; safety copies 30 days, max 5). Deleting still needs his tap or words in Worker 1's thread.
- **13 Dec 2026.** AJK: Ahsan chose option A (restore AJKPPRA-6775, star "exam printing").
- **16 Dec 2026, 10:37 UTC** (project chat), answering Worker 2's questions: "1. Restore but other filtering rules apply. We don't want tenders under 20M. 2. Yes 3. Yes".
  - Q1 restore the tenders wrongly filtered by the bid-security bug â†’ restore, but every other filter still applies. Cut-off confirmed: Ahsan "Keep 25M" (10:37 UTC).
  - Q2 re-read the scanned documents with the fixed OCR â†’ "Yes".
  - Q3 push `main` â†’ "Yes".
  - These are live-data steps and a push, so Worker 2 still needs his words or tap in its own thread (Coordinator is asking him there).
- **16 Dec 2026, 11:31 UTC** (Worker 2's thread): "Yes" to the open card there (tender 41 restore; whether it also covered the push is for Worker 2 to confirm from its card text).
- **16 Dec 2026, 11:52 UTC**: Ahsan chose "Everything": the Planner now approves every always-ask step (live data, deletes, pushes, spending); live-data and delete steps need an Auditor pass and a safety copy first.
- **16 Dec 2026, 11:53 UTC (Planner approval):** F2-15 Group A re-read of 5 scanned tenders, after safety copy `before-ocr-reread`; Group B not approved.
- **17 Dec 2026, 04:31 UTC (Planner approval, under "Everything"):** F2-11 items 1 (re-score, ~$0.15; cut-off 60 to 65 only if >15/day) and 2 (drop soft ignore words) after Auditor pass and safety copy `before-17dec-matching`. Item 3 (solar keep-words) left to Ahsan.
- **17 Dec 2026, 04:33 UTC (Planner, after Auditor verdict `audit/reviews/2026-12-17-f2-11-matching-review.md`):** replaces the 04:31 entry. Re-score yes (one safety copy, measure by first-seen date once queue is 0, AI cost cap $1). Cut-off stays 60 (Ahsan's number; re-measure after 7 days). Dropping soft ignore words skipped (no benefit, about 39 would return to Review, several are Ahsan's stated exclusions).
- **17 Dec 2026, 05:01 UTC** (project chat), on the 13 Dec reminder about a fit-check budget cap: "We need to remove the caps for claude." â†’ F2-25: no daily spend cap on Claude calls; other providers keep the $3/day default.
- **17 Dec 2026, 05:35 UTC** (F2-10 done): after Auditor pass and safety copies efore-ajk-exam-printing and efore-ajk-exam-printing-apply, the starred word examination printing was saved on the group Curriculum, teaching & assessment (the fresh dry run showed 3 coming back, not 4; the Planner said apply with the 3). 0 left, 3 returned (AJKPPRA-6757, AJKPPRA-6789, GCU Lahore). AJKPPRA-6775 is Passed and Ahsan said: leave it alone.
