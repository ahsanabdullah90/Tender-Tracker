# P-0: Profiles survey (read-only, no code changed)

Status: survey of main at `55e0bce` on 2026-12-23, written for Plan 7. It lists every query, route and screen that reads or writes the per-profile data in section 2 of [R-0](2026-12-17-profile-data-model-R0.md), so P-1 to P-5 can be cut into chunks. Nothing here is built; P-1 to P-5 wait for Ahsan's approval.

**How it was counted.** A script scanned `src/` and `scripts/` for the per-profile column, table and setting names and attached each hit to the function (or route handler) around it. `[W]` means the function body holds an INSERT, UPDATE or DELETE, `[R]` that it only reads. Function lines are the line the function starts on. The lists are complete for direct references; the "via service" route list is approximate (it matches service function names). Where one SQL constant is shared by many functions (for example the tender SELECT in `tenderQueriesRepo.ts`) it counts once, under the nearest function above it.

## 1. Counts per layer

| Layer                             | What was found                                                                                                                                                                                                                                                                                     |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schema (`db/schema*.ts`)          | `tenders` is created at `schema.ts:37`; the 11 tables that get `profile_id` are created at the lines in section 4. 8 schema and migration files mention the per-profile columns.                                                                                                                   |
| Repositories (`db/repositories/`) | **165** functions reference per-profile data in 49 files: **81 write**, **76 read-only**, 8 private or module-level. 98 touch the per-profile `tenders` columns, 69 touch the tables that get `profile_id`, and 19 only use `pipeline_status` to ask "is this tender still open?" (see section 5). |
| Domain (`domain/`)                | 16 functions: eligibility, Studio pre-flight, priority learner, tender removal, fit, filtered recovery, Vault readiness.                                                                                                                                                                           |
| Services (`services/`)            | 76 functions.                                                                                                                                                                                                                                                                                      |
| Scrapers and runtime              | 11 scraper and 15 runtime functions (ingest, rescan, rescore, scheduler tasks, alert refresh).                                                                                                                                                                                                     |
| Shared (`src/shared/`)            | 11 places: `types.ts`, `priorityModel.ts`, `tenderFit.ts`, `eligibility.ts`, `filteredTypes.ts`, `bidControlTypes.ts`, `vaultExpiry.ts`.                                                                                                                                                           |
| Routes (`routes/`)                | **193** handlers in total; **69 touch per-profile data directly** and about **25 more reach it through a service**. Busiest files: `firmVault.routes.ts` 14, `tenders.routes.ts` 11, `tenderBidControlRoutes.ts` 10, `proposals.routes.ts` 8 (+6 via service).                                     |
| Client (`src/client/`)            | 35 files, 152 lines read the per-profile tender fields (Inbox, Pipeline, Today, tender detail, Vault, Studio).                                                                                                                                                                                     |
| Tests and scripts                 | 119 test files mention these names; 5 lines in `scripts/`. All of these need a profile in their fixtures.                                                                                                                                                                                          |

Per-profile `tenders` columns, with their line counts (lines / layers): match fields (`domain_tracks`, `matched_keywords`, `match_score`) 161 lines, mostly `db/repositories` 97; fit fields 135, mostly `db/repositories` 67 and `shared` 33; stage fields (`pipeline_status`, `status_notes`, `passed_at`) 268, the widest spread (client 94, repositories 104, services 29); flags (`is_bookmarked`, `viewed`) 82; review flag (`needs_review`, `review_reason`) 61; eligibility and gap report 51.

Per-profile tables, with their line counts: `domain_tracks` 81 (shares its name with the tenders column), `triage_decisions` 25, `companies` 108 (many are the word in text), `tender_bid_teams` 4, `tender_checklist_items` 11, `tender_milestones` 11, `proposal_drafts` 17, `proposal_snapshots` 8, `rfp_forms` 8, `tender_chat_messages` 7, `keyword_changes` 9, Vault tables (`knowledge_base_*`, `knowledge_cards`) 37. Settings: `ai_fit_profile` is read in 1 place and `priority_ml_*` in 1 file (`triageDecisionsRepo.ts:226-237`); `bid_folders_*` is in 15 lines (repositories 7, services 8).

## 2. Tables that get `profile_id`, and where they are created

| Table                            | Created                            | Repository functions                                                                                                           |
| -------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `domain_tracks` (keyword groups) | `schema.ts:96`                     | `tracksRepo.ts` (7), `trackChangesRepo.ts` (3), `trackRescoreRepo.ts` (2), `keywordHealthRepo.ts` (1), `trackRulesRepo.ts` (1) |
| `keyword_changes`                | `schemaKeywordMigrations.ts:60`    | `trackChangesRepo.ts`, `keywordHealthRepo.ts`                                                                                  |
| `triage_decisions`               | `schemaTriageMigrations.ts:12`     | `triageDecisionsRepo.ts` (9), `machineSecretsRepo.ts` (sync stats)                                                             |
| `companies`                      | `schemaVaultMigrations.ts:10`      | `firmVaultRepo.ts` (list, get, upsert, delete, readiness, bid team)                                                            |
| `tender_bid_teams`               | `schemaVaultMigrations.ts:73`      | `firmVaultRepo.ts:456` `getTenderBidTeam`, `:470` `setTenderBidTeam`                                                           |
| `tender_checklist_items`         | `schemaBidControlMigrations.ts:9`  | `bidChecklistRepo.ts` (7)                                                                                                      |
| `tender_milestones`              | `schemaBidControlMigrations.ts:25` | `bidMilestonesRepo.ts` (7)                                                                                                     |
| `proposal_drafts`                | `schemaVaultMigrations.ts:105`     | `proposalsRepo.ts` (13), `firmVaultRepo.ts:470`                                                                                |
| `proposal_snapshots`             | `schemaVaultMigrations.ts:127`     | `proposalsRepo.ts`, `tenderLifecycleRepo.ts` (delete and slim), `exclusionSweepRepo.ts:11`                                     |
| `rfp_forms`                      | `schemaVaultMigrations.ts:88`      | `proposalsRepo.ts`, `tenderLifecycleRepo.ts:191`                                                                               |
| `tender_chat_messages`           | `schemaChatMigrations.ts:77`       | `tenderChatRepo.ts` (3), `tenderLifecycleRepo.ts:191`                                                                          |

Not in the R-0 list but touched by the same code and worth a decision in P-1: `tender_chat_corpus` (5 lines, shared by design), Vault documents and cards (`knowledge_base_items`, `knowledge_base_chunks`, `knowledge_cards`: 26 repository lines in `firmVaultRepo.ts`, and they follow their company), and the new `tender_profile_state` table, which will take over the per-tender columns.

## 3. What is in the way (read before cutting chunks)

1. **The stage is read everywhere.** `pipeline_status` appears in 29 repository files, 8 services, 4 shared files and 30 client files. Reads that list a profile's Inbox or Pipeline must move to `tender_profile_state`; reads that only ask "is it still open?" (doc queue, dedup, portal stats, agency history, digest, retention) must mean "not Passed in every profile" (R-0 section 4). That second group should go through one new helper, not 19 separate edits.
2. **`tenders` is read through one shared SELECT** (`tenderQueriesRepo.ts:14` `mapTenderRow`, `:41` column list, `:211` `buildTenderListWhere`). Joining `tender_profile_state` here covers most list and detail reads, but the filter code (`:211`) and the FTS search need the active profile.
3. **Writes to the tender row are spread over seven places:** ingest (`tenderIngestRepo.ts`), manual add (`tendersRepo.ts:362`), re-score (`trackRescoreRepo.ts:87`), filtered restore (`filteredRestoreRepo.ts:33`), fit (`tenderFitRepo.ts`, 13 functions), eligibility (`eligibilityRepo.ts`, 4) and status or notes (`tendersRepo.ts:134-216`). Each becomes a write to the state row.
4. **Scans match against groups.** `trackMatcher` and `upsertScrapedTender` (`tenderIngestRepo.ts:264`) now match one group list; with profiles they match each profile's list and make one state row per match. The scraper side (`scrapers/ingest/`, 12 lines) is small but its ingest rules decide when a listing is stored at all.
5. **Retention and slimming** (`tenderLifecycleRepo.ts:93, 191, 297, 358, 386`) must act only when every profile has the tender Passed or aged out. This is the one place where a mistake deletes data.
6. **Shared logic in `src/shared/`** (`priorityModel.ts`, `tenderFit.ts`, `types.ts`) is used by both client and server; the profile id has to reach it as an input, not a global.
7. **Settings.** `ai_fit_profile` and `priority_ml_*` become `key:<id>` settings (R-0 section 3); `bid_folders_*` (`systemRepo.ts`, services 8 lines) becomes a per-profile path.

## 4. Repository functions (every query)

Format: `file:line function [W|R] {names it touches}`. Private helpers are marked.

```text
src/server/db/repositories/agencyHistoryRepo.ts:45 pruneOrphanAgencyNames [W] {pipeline_status}
src/server/db/repositories/agencyHistoryRepo.ts:73 getAgencyHistorySummary [R] {pipeline_status}
src/server/db/repositories/alertDecisionsRepo.ts:49 loadPending (private) [R] {review_reason}
src/server/db/repositories/alertDecisionsRepo.ts:66 clearDeadlineReview (private) [W] {needs_review, review_reason}
src/server/db/repositories/alertsRepo.ts:60 toAlert (private) [R] {pipeline_status}
src/server/db/repositories/alertsRepo.ts:150 insertPendingAlert [W] {viewed}
src/server/db/repositories/alertsRepo.ts:253 writeCorrigendumFieldAlert (private) [W] {viewed}
src/server/db/repositories/bidChecklistRepo.ts:11 listChecklistItems [R] {tender_checklist_items}
src/server/db/repositories/bidChecklistRepo.ts:22 getChecklistItemById [R] {tender_checklist_items}
src/server/db/repositories/bidChecklistRepo.ts:32 getChecklistSummaryMap [R] {tender_checklist_items}
src/server/db/repositories/bidChecklistRepo.ts:67 createChecklistItem [W] {tender_checklist_items}
src/server/db/repositories/bidChecklistRepo.ts:100 upsertSeededChecklistItem [W] {tender_checklist_items}
src/server/db/repositories/bidChecklistRepo.ts:129 updateChecklistItem [W] {tender_checklist_items}
src/server/db/repositories/bidChecklistRepo.ts:154 deleteChecklistItem [W] {tender_checklist_items}
src/server/db/repositories/bidMilestonesRepo.ts:6 listMilestones [R] {tender_milestones}
src/server/db/repositories/bidMilestonesRepo.ts:17 getMilestoneById [R] {tender_milestones}
src/server/db/repositories/bidMilestonesRepo.ts:27 listUpcomingMilestones [R] {pipeline_status, tender_milestones}
src/server/db/repositories/bidMilestonesRepo.ts:68 createMilestone [W] {tender_milestones}
src/server/db/repositories/bidMilestonesRepo.ts:96 upsertAutoMilestone [W] {tender_milestones}
src/server/db/repositories/bidMilestonesRepo.ts:122 updateMilestone [W] {tender_milestones}
src/server/db/repositories/bidMilestonesRepo.ts:147 deleteMilestone [W] {tender_milestones}
src/server/db/repositories/digestRepo.ts:28 getAlertsDigest [R] {is_bookmarked, pipeline_status}
src/server/db/repositories/docStateQueueRepo.ts:22 queueNotCheckedTenders [W] {pipeline_status}
src/server/db/repositories/docStateQueueRepo.ts:86 queueFixableTenders [R] {pipeline_status}
src/server/db/repositories/docStateQueueRepo.ts:140 retryMissingDocuments [W] {pipeline_status}
src/server/db/repositories/docStateRepo.ts:142 recomputeOpenDocStates [R] {pipeline_status}
src/server/db/repositories/eligibilityRepo.ts:7 setTenderEligibility [W] {eligibility_checked_at, eligibility_report, eligibility_status}
src/server/db/repositories/eligibilityRepo.ts:14 clearTenderEligibility [W] {eligibility_checked_at, eligibility_report, eligibility_status, fit_score, pipeline_status}
src/server/db/repositories/eligibilityRepo.ts:33 getTenderIdsNeedingEligibility [R] {pipeline_status}
src/server/db/repositories/eligibilityRepo.ts:54 getEligibilityQueueCounts [R] {eligibility_report, eligibility_status}
src/server/db/repositories/exclusionSweepRepo.ts:11 getExcludedTenderIds [R] {fit_rescued, is_bookmarked, pipeline_status, proposal_snapshots, status_notes}
src/server/db/repositories/filteredRestoreRepo.ts:33 restoreFilteredTender [W] {domain_tracks, match_score, matched_keywords, needs_review, review_reason}
src/server/db/repositories/filteredTendersRepo.ts:159 listFilteredTenders [R] {fit_score}
src/server/db/repositories/firmVaultRepo.ts:74 listCompanies [R] {companies}
src/server/db/repositories/firmVaultRepo.ts:80 getCompanyById [R] {companies}
src/server/db/repositories/firmVaultRepo.ts:85 upsertCompany [W] {companies}
src/server/db/repositories/firmVaultRepo.ts:139 deleteCompany [W] {companies}
src/server/db/repositories/firmVaultRepo.ts:176 listKnowledgeItems [R] {knowledge_base_items}
src/server/db/repositories/firmVaultRepo.ts:187 getKnowledgeItemById [R] {knowledge_base_items}
src/server/db/repositories/firmVaultRepo.ts:192 createKnowledgeItem [W] {knowledge_base_items}
src/server/db/repositories/firmVaultRepo.ts:226 deleteKnowledgeItem [W] {knowledge_base_items}
src/server/db/repositories/firmVaultRepo.ts:245 replaceItemChunks [W] {knowledge_base_chunks, knowledge_base_items}
src/server/db/repositories/firmVaultRepo.ts:268 getKnowledgeChunksNeedingModelEmbedding [R] {knowledge_base_chunks}
src/server/db/repositories/firmVaultRepo.ts:278 countKnowledgeChunksNeedingModelEmbedding [R] {knowledge_base_chunks}
src/server/db/repositories/firmVaultRepo.ts:286 setKnowledgeChunkModelEmbedding [W] {knowledge_base_chunks}
src/server/db/repositories/firmVaultRepo.ts:294 listChunksForRetrieval [R] {knowledge_base_chunks, knowledge_base_items}
src/server/db/repositories/firmVaultRepo.ts:337 listKnowledgeCards [R] {knowledge_cards}
src/server/db/repositories/firmVaultRepo.ts:367 getKnowledgeCardById [R] {knowledge_cards}
src/server/db/repositories/firmVaultRepo.ts:372 upsertKnowledgeCard [W] {knowledge_cards}
src/server/db/repositories/firmVaultRepo.ts:413 setKnowledgeCardVerified [W] {knowledge_cards}
src/server/db/repositories/firmVaultRepo.ts:421 deleteKnowledgeCard [W] {knowledge_cards}
src/server/db/repositories/firmVaultRepo.ts:428 getExpiringStatutoryCards [R] {knowledge_cards}
src/server/db/repositories/firmVaultRepo.ts:456 getTenderBidTeam [R] {companies, tender_bid_teams}
src/server/db/repositories/firmVaultRepo.ts:470 setTenderBidTeam [W] {companies, proposal_drafts, tender_bid_teams}
src/server/db/repositories/ingestJobsRepo.ts:108 claimDueJobs [W] {is_bookmarked, pipeline_status}
src/server/db/repositories/ingestJobsRepo.ts:378 backfillTenderDocumentJobsInTx (private) [R] {pipeline_status}
src/server/db/repositories/ingestJobStatusRepo.ts:255 getFailedSppraTendersNeedingPublishedDocDiscovery [R] {pipeline_status}
src/server/db/repositories/keywordHealthRepo.ts:15 getKeywordHealth [R] {domain_tracks, keyword_changes, matched_keywords, pipeline_status}
src/server/db/repositories/machineSecretsRepo.ts:122 getSyncSnapshotStats [R] {knowledge_cards, pipeline_status, proposal_drafts, triage_decisions}
src/server/db/repositories/portalActivityRepo.ts:49 getPortalListingStats [R] {pipeline_status}
src/server/db/repositories/portalsRepo.ts:220 cleanupDeletedPortalResources [W] {is_bookmarked, pipeline_status}
src/server/db/repositories/proposalsRepo.ts:18 listRfpForms [R] {rfp_forms}
src/server/db/repositories/proposalsRepo.ts:24 replaceRfpFormsForTender [W] {rfp_forms}
src/server/db/repositories/proposalsRepo.ts:63 updateRfpFormStatus [W] {rfp_forms}
src/server/db/repositories/proposalsRepo.ts:89 listProposalDrafts [R] {proposal_drafts}
src/server/db/repositories/proposalsRepo.ts:97 countProposalDraftsByTender [R] {proposal_drafts}
src/server/db/repositories/proposalsRepo.ts:105 getProposalDraftById [R] {proposal_drafts}
src/server/db/repositories/proposalsRepo.ts:110 getNextDraftVersion [R] {proposal_drafts}
src/server/db/repositories/proposalsRepo.ts:117 createProposalDraft [W] {proposal_drafts}
src/server/db/repositories/proposalsRepo.ts:157 updateProposalDraft [W] {proposal_drafts}
src/server/db/repositories/proposalsRepo.ts:222 markProposalDraftsStale [W] {proposal_drafts}
src/server/db/repositories/proposalsRepo.ts:232 deleteProposalDraft [W] {proposal_drafts}
src/server/db/repositories/proposalsRepo.ts:240 listProposalSnapshots [R] {proposal_snapshots}
src/server/db/repositories/proposalsRepo.ts:257 createProposalSnapshot [W] {proposal_drafts, proposal_snapshots}
src/server/db/repositories/republishedDuplicatesRepo.ts:23 listSamePortalReferenceRows [R] {is_bookmarked, pipeline_status, status_notes}
src/server/db/repositories/republishedDuplicatesRepo.ts:48 mergeRepublishedDuplicates [W] {is_bookmarked, pipeline_status, status_notes}
src/server/db/repositories/supportDeskRepo.ts:20 listSupportProblemRows [R] {pipeline_status}
src/server/db/repositories/systemRepo.ts:78 getDesktopAlertSummary [R] {fit_review, match_score, pipeline_status, viewed}
src/server/db/repositories/systemRepo.ts:120 getKpiStats [R] {pipeline_status, viewed}
src/server/db/repositories/systemRepo.ts:198 getStorageStats [R] {pipeline_status}
src/server/db/repositories/systemRepo.ts:221 pruneDossiersForPassed [W] {pipeline_status}
src/server/db/repositories/systemRepo.ts:244 clearAllTenders [W] {is_bookmarked, pipeline_status}
src/server/db/repositories/tenderChatRepo.ts:79 listTenderChatMessages [R] {tender_chat_messages}
src/server/db/repositories/tenderChatRepo.ts:99 insertTenderChatMessage [W] {tender_chat_messages}
src/server/db/repositories/tenderChatRepo.ts:121 clearTenderChatMessages [W] {tender_chat_messages}
src/server/db/repositories/tenderDedupRepo.ts:11 syncReferenceNorm [W] {is_bookmarked, pipeline_status}
src/server/db/repositories/tenderDedupRepo.ts:187 mergeDuplicateTenders [W] {domain_tracks, matched_keywords}
src/server/db/repositories/tenderFitRepo.ts:59 getTendersAwaitingFit [R] {domain_tracks, matched_keywords}
src/server/db/repositories/tenderFitRepo.ts:89 countAwaitingFit [R] {fit_checked_at, fit_reason, fit_score, fit_sector, fit_work_type}
src/server/db/repositories/tenderFitRepo.ts:103 saveTenderFit [W] {fit_review}
src/server/db/repositories/tenderFitRepo.ts:116 saveListingFit [W] {fit_checked_at}
src/server/db/repositories/tenderFitRepo.ts:124 invalidateGenericFitScore [W] {fit_checked_at, fit_reason, fit_rescued, pipeline_status}
src/server/db/repositories/tenderFitRepo.ts:147 rescueFilteredListing [W] {fit_rescued, fit_review}
src/server/db/repositories/tenderFitRepo.ts:160 moveReviewTenderToInbox [W] {fit_review}
src/server/db/repositories/tenderFitRepo.ts:168 countReviewTenders [R] {fit_review, pipeline_status}
src/server/db/repositories/tenderFitRepo.ts:180 markTenderForFitRecheck [W] {fit_checked_at, pipeline_status}
src/server/db/repositories/tenderFitRepo.ts:188 resetFitChecks [W] {fit_checked_at, pipeline_status}
src/server/db/repositories/tenderFitRepo.ts:201 getFitExamples [R] {pipeline_status, triage_decisions}
src/server/db/repositories/tenderFitRepo.ts:329 describeFitEngine [R] {fit_reason, fit_score, fit_sector, fit_work_type, triage_decisions}
src/server/db/repositories/tenderFitRepo.ts:354 listFitDisagreements [R] {fit_reason, fit_score, fit_sector, fit_work_type, triage_decisions}
src/server/db/repositories/tenderIngestRepo.ts:19 setTenderIngestionStatus [W] {needs_review, review_reason}
src/server/db/repositories/tenderIngestRepo.ts:32 setTenderProvenance [W] {needs_review, review_reason}
src/server/db/repositories/tenderIngestRepo.ts:55 clearTenderReviewFlag [W] {needs_review, review_reason}
src/server/db/repositories/tenderIngestRepo.ts:68 updateTenderTracks [W] {domain_tracks, matched_keywords}
src/server/db/repositories/tenderIngestRepo.ts:200 setTenderTracksAndRelease [W] {domain_tracks, match_score, matched_keywords}
src/server/db/repositories/tenderIngestRepo.ts:221 clearFilteredListing (private) [W] {domain_tracks, match_score, matched_keywords, needs_review, review_reason}
src/server/db/repositories/tenderIngestRepo.ts:264 upsertScrapedTender [W] {domain_tracks, match_score, matched_keywords, needs_review, pipeline_status, review_reason}
src/server/db/repositories/tenderIngestRepo.ts:337 deleteStagedTender [W] {pipeline_status}
src/server/db/repositories/tenderLifecycleRepo.ts:93 deleteTenders [W] {pipeline_status, proposal_snapshots}
src/server/db/repositories/tenderLifecycleRepo.ts:191 slimPassedTenders [W] {eligibility_report, fit_reason, gap_report, matched_keywords, proposal_drafts, proposal_snapshots, rfp_forms, tender_chat_messages}
src/server/db/repositories/tenderLifecycleRepo.ts:297 getPassedTendersPendingSlim [R] {passed_at, pipeline_status}
src/server/db/repositories/tenderLifecycleRepo.ts:321 getExpiredTenderIdsInStage (private) [R] {is_bookmarked, needs_review, pipeline_status}
src/server/db/repositories/tenderLifecycleRepo.ts:358 retireExpiredWatchingTenders [W] {passed_at, pipeline_status, status_notes}
src/server/db/repositories/tenderLifecycleRepo.ts:386 getAgedOutPassedTenderIds [R] {passed_at, pipeline_status}
src/server/db/repositories/tenderQueriesRepo.ts:14 mapTenderRow (private) [R] {domain_tracks, eligibility_report, gap_report, matched_keywords}
src/server/db/repositories/tenderQueriesRepo.ts:41 buildFts5PrefixQuery [R] {domain_tracks, eligibility_checked_at, eligibility_report, eligibility_status, fit_checked_at, fit_reason, fit_rescued, fit_review, fit_score, fit_sector, fit_work_type, gap_report, is_bookmarked, match_score, matched_keywords, needs_review, passed_at, pipeline_status, review_reason, status_notes, viewed}
src/server/db/repositories/tenderQueriesRepo.ts:122 escapeLike (private) [R] {eligibility_report, gap_report}
src/server/db/repositories/tenderQueriesRepo.ts:211 buildTenderListWhere (private) [R] {domain_tracks, is_bookmarked, pipeline_status, viewed}
src/server/db/repositories/tenderQueriesRepo.ts:333 getPortalTenderSummary [R] {pipeline_status, viewed}
src/server/db/repositories/tendersRepo.ts:87 setTenderGapReport [W] {gap_report}
src/server/db/repositories/tendersRepo.ts:134 updateTenderStatus [W] {passed_at, pipeline_status, status_notes}
src/server/db/repositories/tendersRepo.ts:189 toggleTenderBookmark [W] {is_bookmarked}
src/server/db/repositories/tendersRepo.ts:205 updateTenderNotes [W] {status_notes}
src/server/db/repositories/tendersRepo.ts:216 markTenderViewed [W] {viewed}
src/server/db/repositories/tendersRepo.ts:362 createManualTender [W] {domain_tracks, match_score, matched_keywords, pipeline_status}
src/server/db/repositories/tendersRepo.ts:438 getAllTendersWithDossiers [R] {review_reason}
src/server/db/repositories/tendersRepo.ts:459 getEarlierDeadlineReviewTenders [R] {needs_review, review_reason}
src/server/db/repositories/tenderSummaryRepo.ts:69 getTendersNeedingSummary [R] {pipeline_status}
src/server/db/repositories/tenderSummaryRepo.ts:119 getTenderSummaryQueueCounts [R] {pipeline_status}
src/server/db/repositories/trackChangesRepo.ts:235 applyKeywordChanges [W] {keyword_changes}
src/server/db/repositories/trackChangesRepo.ts:290 listKeywordChanges [R] {keyword_changes}
src/server/db/repositories/trackChangesRepo.ts:318 undoKeywordChange [W] {keyword_changes}
src/server/db/repositories/trackRescoreRepo.ts:87 prepareRescoreUpdateStmt (private) [W] {domain_tracks, match_score, matched_keywords}
src/server/db/repositories/trackRescoreRepo.ts:105 rescoreSingleTender (private) [R] {domain_tracks, fit_rescued, match_score, matched_keywords}
src/server/db/repositories/trackRulesRepo.ts:51 getMatchTracks [R] {domain_tracks}
src/server/db/repositories/tracksRepo.ts:25 getTracksNeedingModelEmbedding [R] {domain_tracks}
src/server/db/repositories/tracksRepo.ts:39 countTracksNeedingModelEmbedding [R] {domain_tracks}
src/server/db/repositories/tracksRepo.ts:54 setTrackEmbeddingIfUnchanged [W] {domain_tracks, matched_keywords, pipeline_status}
src/server/db/repositories/tracksRepo.ts:78 getTendersForKeywordStats [R] {domain_tracks, matched_keywords, pipeline_status}
src/server/db/repositories/tracksRepo.ts:89 getAllDomainTracks [R] {domain_tracks}
src/server/db/repositories/tracksRepo.ts:120 saveDomainTrack [W] {domain_tracks}
src/server/db/repositories/tracksRepo.ts:192 deleteDomainTrack [W] {domain_tracks}
src/server/db/repositories/triageDecisionsRepo.ts:77 recordTriageDecision [R] {pipeline_status}
src/server/db/repositories/triageDecisionsRepo.ts:88 recordReviewKeep [R] {pipeline_status}
src/server/db/repositories/triageDecisionsRepo.ts:92 insertTriageDecision (private) [W] {domain_tracks, fit_checked_at, fit_reason, fit_score, match_score, matched_keywords, pipeline_status, triage_decisions}
src/server/db/repositories/triageDecisionsRepo.ts:147 markUndone (private) [W] {triage_decisions}
src/server/db/repositories/triageDecisionsRepo.ts:166 listTriageDecisions [R] {domain_tracks, matched_keywords, triage_decisions}
src/server/db/repositories/triageDecisionsRepo.ts:191 listTriageTrainingData [R] {domain_tracks, fit_score, fit_sector, fit_work_type, match_score, matched_keywords, triage_decisions}
src/server/db/repositories/triageDecisionsRepo.ts:226 getPriorityMlSettings [R] {priority_ml_enabled, priority_ml_reset_at}
src/server/db/repositories/triageDecisionsRepo.ts:233 setPriorityMlEnabled [R] {priority_ml_enabled}
src/server/db/repositories/triageDecisionsRepo.ts:237 setPriorityMlResetAt [R] {priority_ml_reset_at}
src/server/db/repositories/vaultCardMergeRepo.ts:124 mergeKnowledgeCards [W] {companies, knowledge_cards}
src/server/db/schemaAlertMigrations.ts:19 backfillAlertsFromCorrigendumLogs [W] {review_reason}
src/server/db/schemaAlertMigrations.ts:52 backfillEarlierDeadlineAlerts [W] {needs_review, review_reason}
src/server/db/schemaBidControlMigrations.ts (no functions) lines: 9,23,25,38,39
src/server/db/schemaChatMigrations.ts:27 migrateSavedRoutingToHaikuFirst [W] {tender_chat_messages}
src/server/db/schemaEligibilityMigrations.ts (no functions) lines: 10,11,12
src/server/db/schemaFitMigrations.ts (no functions) lines: 10,11,12,13,14,16,18,19
src/server/db/schemaFitSnapshotMigrations.ts (no functions) lines: 10,11,12,14
src/server/db/schemaKeywordMigrations.ts (no functions) lines: 60,70,80,81,82,83
src/server/db/schemaPassReasonMigrations.ts (no functions) lines: 4,13
src/server/db/schemaRelativePathMigrations.ts:12 relativizeStoredPath [W] {companies, knowledge_base_items, proposal_drafts}
src/server/db/schemaTriageMigrations.ts (no functions) lines: 12,21,23,24,31,32
src/server/db/schemaVaultMigrations.ts (no functions) lines: 10,28,30,42,44,46,47,55,56,58,60,63,71,73,75,88,103,105,125,127,134,140,146,147,148
src/server/db/seeders.ts:10 seedDefaultDomainTracks [W] {domain_tracks}
```

## 5. Domain, service, scraper, runtime and shared functions

Format as above; `name()` means a call to a repository function from section 4.

```text
src/server/services/proposal/proposalDraftActions.ts:85 requireDraft (private) {getProposalDraftById()}
src/server/services/proposal/proposalDraftActions.ts:125 frozenReason (private) {listProposalSnapshots()}
src/server/services/proposal/proposalDraftActions.ts:170 deleteDraftWithFiles {deleteProposalDraft()}
src/server/services/proposal/proposalDrafting.ts:17 draftMarkdownWithAiOrFallback {gap_report}
src/server/services/proposal/proposalDrafting.ts:32 deterministicBuild (private) {companies}
src/server/services/proposal/proposalPromptContext.ts:17 sanitizeCompanyForAi (private) {companies}
src/server/services/proposal/proposalPromptContext.ts:34 buildFirmVaultPrefix (private) {companies}
src/server/services/proposal/proposalPromptContext.ts:62 cleanExtracted (private) {eligibility_report}
src/server/services/proposal/proposalPromptContext.ts:84 buildSharedBidContextPrefix {companies}
src/server/services/proposal/proposalPromptContext.ts:117 generateAiCustomOutline {companies}
src/server/services/proposal/proposalRedraft.ts:27 redraftProposalSection {companies}
src/server/services/proposal/proposalShared.ts:46 resolveTeamContext {getCompanyById(), getTenderBidTeam(), listKnowledgeCards()}
src/server/services/proposal/proposalShared.ts:67 buildTenderStudioPreflight {companies, getTenderBidTeam(), listCompanies()}
src/server/services/bidChecklistService.ts:30 getTenderExpiryWarnings {companies, getTenderBidTeam(), listCompanies()}
src/server/services/bidChecklistService.ts:77 syncOneDriveDeliverablesToChecklist {listChecklistItems(), updateChecklistItem()}
src/server/services/bidChecklistService.ts:106 seedTenderChecklist {gap_report, listChecklistItems(), listRfpForms(), upsertSeededChecklistItem()}
src/server/services/bidFolderStageSync.ts:69 followStage {pipeline_status}
src/server/services/bidFolderStageSync.ts:111 observeStage {pipeline_status}
src/server/services/bidFolderStageSync.ts:150 closedCheck (private) {pipeline_status}
src/server/services/bidFolderSync.ts:79 adoptStatusInDb (private) {pipeline_status, updateTenderStatus()}
src/server/services/bidMilestonesService.ts:11 seedTenderMilestones {listMilestones(), upsertAutoMilestone()}
src/server/services/bidMilestonesService.ts:64 syncMilestonesFromAcceptedAlert {listMilestones(), upsertAutoMilestone()}
src/server/services/bidPrepService.ts:51 runPrepareBidWorkspace (private) {companies, gap_report, getTenderBidTeam(), listCompanies(), listProposalDrafts(), listRfpForms(), setTenderBidTeam()}
src/server/services/calendarExport.ts:30 generateTenderIcs {pipeline_status}
src/server/services/documentApply.ts:53 applyDocumentResultToTender {deleteTenders(), domain_tracks, getMatchTracks(), is_bookmarked, matched_keywords, needs_review, pipeline_status, review_reason, setTenderProvenance(), updateTenderTracks()}
src/server/services/documentApply.ts:199 reconcilePostDocumentDuplicate {pipeline_status}
src/server/services/documentApply.ts:207 documentHashes (private) {is_bookmarked, mergeDuplicateTenders(), pipeline_status}
src/server/services/dossierMaintenance.ts:56 migrateDossierFilenames {getAllTendersWithDossiers()}
src/server/services/dossierMaintenance.ts:179 reclassifyExistingDossiersFromText {getAllTendersWithDossiers()}
src/server/services/dossierOtherPc.ts:32 markDocumentsOnOtherPc {getAllTendersWithDossiers()}
src/server/services/eligibilityService.ts:78 checkTenderEligibility {companies, eligibility_report, listCompanies(), listKnowledgeCards(), setTenderEligibility()}
src/server/services/embeddingBackfill.ts:66 runBackfill (private) {getKnowledgeChunksNeedingModelEmbedding(), getTracksNeedingModelEmbedding(), setKnowledgeChunkModelEmbedding(), setTrackEmbeddingIfUnchanged()}
src/server/services/fitProfileTuner.ts:54 runFitProfileTuneUp {listFitDisagreements()}
src/server/services/fitProfileTuner.ts:127 applyFitProfileSuggestion {resetFitChecks()}
src/server/services/gapAnalyzer.ts:96 buildDeterministicGapReport (private) {companies}
src/server/services/gapAnalyzer.ts:157 storedGaps (private) {eligibility_report, gap_report}
src/server/services/gapAnalyzer.ts:221 analyzeTenderComplianceGaps {companies, getCompanyById(), getTenderBidTeam(), listKnowledgeCards(), setTenderGapReport()}
src/server/services/keywordAssistant.ts:105 inDomain (private) {domain_tracks}
src/server/services/keywordAssistant.ts:116 isSemanticOnlyInDomain (private) {matched_keywords}
src/server/services/keywordAssistant.ts:127 sampleDomain (private) {pipeline_status}
src/server/services/keywordAssistant.ts:321 suggestKeywords {getAllDomainTracks(), getTendersForKeywordStats()}
src/server/services/onedriveSync.ts:144 getOneDriveSyncStatus {getSyncSnapshotStats()}
src/server/services/onedriveSync.ts:242 pushOneDriveSnapshot {getSyncSnapshotStats()}
src/server/services/portalWatch.ts:27 buildPortalActivity {getPortalListingStats()}
src/server/services/priorityModelService.ts:25 updatePriorityModelSettings {setPriorityMlEnabled(), setPriorityMlResetAt()}
src/server/services/proposalGenerator.ts:35 generateProposalPack {createProposalDraft(), getNextDraftVersion(), listProposalDrafts(), listRfpForms()}
src/server/services/proposalGenerator.ts:146 ensureWorkingCopy {getProposalDraftById(), listRfpForms(), updateProposalDraft()}
src/server/services/proposalGenerator.ts:186 createCustomOutlineDraft {createProposalDraft(), getNextDraftVersion()}
src/server/services/proposalGenerator.ts:219 createCustomOutlineDraftWithAi {companies, createProposalDraft(), getNextDraftVersion()}
src/server/services/proposalGenerator.ts:274 approveAndBuildCustomDocument {getProposalDraftById(), listRfpForms(), updateProposalDraft()}
src/server/services/proposalGenerator.ts:343 freezeSubmittedSnapshot {createProposalSnapshot(), listProposalDrafts()}
src/server/services/proposalOneDriveExport.ts:75 exportProposalDraftToOneDrive {getProposalDraftById(), listRfpForms()}
src/server/services/ragService.ts:146 ingestKnowledgeDocument {createKnowledgeItem(), replaceItemChunks()}
src/server/services/ragService.ts:227 removeKnowledgeDocument {deleteKnowledgeItem()}
src/server/services/ragService.ts:258 cleanQuery (private) {listChunksForRetrieval()}
src/server/services/republishedDuplicates.ts:15 isEngaged (private) {is_bookmarked, pipeline_status, status_notes}
src/server/services/republishedDuplicates.ts:26 keeperRank (private) {pipeline_status}
src/server/services/republishedDuplicates.ts:53 sweepRepublishedDuplicates {listSamePortalReferenceRows(), mergeRepublishedDuplicates()}
src/server/services/retention.ts:96 runRetentionCycle {deleteTenders(), getAgedOutPassedTenderIds(), getExcludedTenderIds(), getPassedTendersPendingSlim(), passed_at, pruneOrphanAgencyNames(), retireExpiredWatchingTenders(), slimPassedTenders()}
src/server/services/retention.ts:254 getRetentionStatus {getAgedOutPassedTenderIds(), getPassedTendersPendingSlim()}
src/server/services/rfpFormsDetector.ts:169 detectRfpPrescribedForms {replaceRfpFormsForTender()}
src/server/services/rfpFormsDetector.ts:222 detectRfpPrescribedFormsWithAi {replaceRfpFormsForTender()}
src/server/services/supportDesk.ts:48 getSupportDesk {listSupportProblemRows()}
src/server/services/tenderChat.ts:42 askTenderChat {insertTenderChatMessage()}
src/server/services/tenderFit.ts:78 fitExamples (private) {getFitExamples()}
src/server/services/tenderFit.ts:156 applyTenderVerdicts (private) {getMatchTracks(), saveTenderFit()}
src/server/services/tenderFit.ts:170 applyListingVerdicts (private) {rescueFilteredListing(), saveListingFit()}
src/server/services/tenderFit.ts:203 planFor (private) {getMatchTracks(), getTendersAwaitingFit()}
src/server/services/tenderFit.ts:288 buildFitStatus {countAwaitingFit(), countReviewTenders(), describeFitEngine()}
src/server/services/tenderSummary.ts:139 refreshTenderSummary {invalidateGenericFitScore()}
src/server/services/tenderSummary.ts:169 runTenderSummaries {getTendersNeedingSummary()}
src/server/services/tenderSummary.ts:185 onError (private) {invalidateGenericFitScore()}
src/server/services/valueRestore.ts:57 runValueRestore {getMatchTracks(), restoreFilteredTender()}
src/server/services/vaultBulkImport.ts:61 resolveImportTarget (private) {getCompanyById(), listCompanies(), listKnowledgeItems()}
src/server/services/vaultCardExtractor.ts:82 extractCardsFromVaultDocument {getKnowledgeItemById(), listKnowledgeCards(), upsertKnowledgeCard()}
src/server/services/vaultCardExtractor.ts:182 promoteDraftToVault {domain_tracks, getCompanyById(), getProposalDraftById(), getTenderBidTeam(), listCompanies(), pipeline_status, upsertKnowledgeCard()}
src/server/runtime/alertRefresh.ts:46 refreshTenderAfterAlert (private) {gap_report, listRfpForms(), markTenderForFitRecheck()}
src/server/runtime/awaitingScopeRelease.ts:23 discoverSppraPublishedDocsForTender {pipeline_status}
src/server/runtime/awaitingScopeRelease.ts:59 recoverFailedSppraDocumentJobs {getFailedSppraTendersNeedingPublishedDocDiscovery()}
src/server/runtime/awaitingScopeRelease.ts:84 remainingUrls (private) {deleteTenders()}
src/server/runtime/awaitingScopeRelease.ts:119 decideAwaitingScope {deleteTenders(), getMatchTracks(), setTenderTracksAndRelease()}
src/server/runtime/backgroundTaskBuilders.ts:142 buildTenderSummariesTask (private) {getTenderSummaryQueueCounts()}
src/server/runtime/backgroundTaskBuilders.ts:260 buildEmbeddingBackfillTask (private) {countKnowledgeChunksNeedingModelEmbedding(), countTracksNeedingModelEmbedding()}
src/server/runtime/backgroundTasksService.ts:64 getBackgroundTasksSnapshot {getEligibilityQueueCounts(), getTenderSummaryQueueCounts()}
src/server/runtime/eligibilityTaskBuilder.ts:6 buildEligibilityTask {getEligibilityQueueCounts()}
src/server/runtime/eligibilityWorker.ts:34 runEligibilityBatch {getTenderIdsNeedingEligibility()}
src/server/runtime/ingestJobProcessor.ts:44 processJob {pipeline_status, setTenderProvenance()}
src/server/runtime/ingestWorker.ts:50 resolveCrawlerPorts (private) {claimDueJobs()}
src/server/runtime/schedulerTasks.ts:41 recheckEarlierDeadlineReviewTenders {clearTenderReviewFlag(), getEarlierDeadlineReviewTenders()}
src/server/runtime/schedulerTasks.ts:100 runDocumentQueueStartupHygiene {countAwaitingFit(), queueFixableTenders(), queueNotCheckedTenders()}
src/server/runtime/schedulerTasks.ts:318 latestBackupAt (private) {countAwaitingFit()}
src/server/scrapers/ingest/ingestRescan.ts:43 applyRescannedDeadline {needs_review, review_reason, setTenderProvenance()}
src/server/scrapers/ingest/ingestRescan.ts:98 applyRescanToExistingTender {is_bookmarked, pipeline_status, setTenderTracksAndRelease()}
src/server/scrapers/ingest/ingestScope.ts:38 buildScrapedTenderPayload {domain_tracks, match_score, matched_keywords, needs_review, review_reason, upsertScrapedTender()}
src/server/scrapers/ingest/ingestScope.ts:171 holdForDocumentScope {upsertScrapedTender()}
src/server/scrapers/ingest/ingestShared.ts:86 rejectNewTender {deleteStagedTender()}
src/server/scrapers/crawlerEngine.ts:304 scanExecution (private) {getMatchTracks()}
src/server/scrapers/crawlerEngine.ts:329 runPortalPhase (private) {queueNotCheckedTenders()}
src/server/scrapers/ingestPipeline.ts:72 processAndSaveTender {domain_tracks, match_score, matched_keywords, needs_review, review_reason, upsertScrapedTender()}
src/server/scrapers/tenderAnalysis.ts:81 runFetchDocumentsForTender (private) {pipeline_status, setTenderProvenance()}
src/server/scrapers/tenderAnalysis.ts:169 candidateRank (private) {setTenderProvenance()}
src/server/scrapers/tenderAnalysis.ts:266 analyzeTenderById {invalidateGenericFitScore()}
src/server/domain/eligibilityGate.ts:254 soloMetCount (private) {companies}
src/server/domain/eligibilityGate.ts:271 evaluateEligibility {companies}
src/server/domain/eligibilityGate.ts:273 today (private) {companies}
src/server/domain/filteredRecovery.ts:156 pickBestTrack (private) {fit_sector}
src/server/domain/filteredRecovery.ts:248 suggestRecoveryForFilteredListing {fit_sector}
src/server/domain/priorityLearner.ts:362 eff (private) {domain_tracks, fit_score, fit_sector, fit_work_type, is_bookmarked, match_score, matched_keywords}
src/server/domain/studioPreflight.ts:20 countIndexedClientDocs {companies}
src/server/domain/studioPreflight.ts:26 collectExpiredRegistrations {companies}
src/server/domain/studioPreflight.ts:46 roleOf (private) {companies}
src/server/domain/studioPreflight.ts:55 evaluateStudioPreflight {companies}
src/server/domain/studioPreflight.ts:57 todayIso (private) {companies}
src/server/domain/tenderFit.ts:196 isAlwaysKept {domain_tracks, matched_keywords}
src/server/domain/tenderRemoval.ts:32 isOperatorEngaged {is_bookmarked, pipeline_status, status_notes, viewed}
src/server/domain/tenderRemoval.ts:75 formatRemovalLine {pipeline_status}
src/server/domain/tenderSummary.ts:262 parseSummaryReply {getTendersNeedingSummary()}
src/server/domain/vaultReadiness.ts:206 evaluateVaultReadiness {companies}
src/shared/bidControlTypes.ts (module level) lines: 57
src/shared/eligibility.ts (module level) lines: 77,78
src/shared/filteredTypes.ts (module level) lines: 35,36,37,38,39
src/shared/priorityModel.ts:180 computeLearnedAdjustment (private) {domain_tracks, fit_score, fit_sector, fit_work_type, matched_keywords}
src/shared/priorityModel.ts:278 priorityScore {fit_rescued, fit_score, is_bookmarked, match_score}
src/shared/priorityModel.ts:299 priorityReasons {domain_tracks, fit_rescued, fit_score, is_bookmarked, match_score}
src/shared/priorityModel.ts:348 explainPriorityRanking {fit_score, fit_sector, fit_work_type, is_bookmarked, match_score}
src/shared/tenderFit.ts:112 isReviewTender {fit_review, pipeline_status, triage_decisions}
src/shared/types.ts (module level) lines: 78,83,108,109,110,120,121,123,125,126,140,141,145,371
src/shared/vaultExpiry.ts:47 diffCalendarDays (private) {companies}
src/shared/vaultExpiry.ts:57 collectRegistrationExpiryWarnings {companies}
```

## 6. Routes

### 6a. Handlers that touch per-profile data directly (69)

```text
src/server/routes/firmVault.routes.ts:182 GET /companies -> companies, listCompanies
src/server/routes/firmVault.routes.ts:196 GET /readiness -> listCompanies, listKnowledgeCards, listKnowledgeItems
src/server/routes/firmVault.routes.ts:202 POST /companies -> companies, upsertCompany
src/server/routes/firmVault.routes.ts:253 DELETE /companies/:id -> companies, deleteCompany
src/server/routes/firmVault.routes.ts:260 GET /documents -> listKnowledgeItems
src/server/routes/firmVault.routes.ts:265 POST /documents -> getCompanyById
src/server/routes/firmVault.routes.ts:289 POST /documents/:id/extract-cards -> getKnowledgeItemById
src/server/routes/firmVault.routes.ts:310 GET /cards -> listKnowledgeCards
src/server/routes/firmVault.routes.ts:327 POST /cards/merge -> mergeKnowledgeCards
src/server/routes/firmVault.routes.ts:337 POST /cards -> getCompanyById, getKnowledgeItemById, upsertKnowledgeCard
src/server/routes/firmVault.routes.ts:371 PATCH /cards/:id/verify -> getKnowledgeCardById, setKnowledgeCardVerified
src/server/routes/firmVault.routes.ts:380 DELETE /cards/:id -> deleteKnowledgeCard
src/server/routes/firmVault.routes.ts:387 GET /warnings -> getExpiringStatutoryCards
src/server/routes/firmVault.routes.ts:392 GET /expiry-warnings -> listCompanies
src/server/routes/portals.routes.ts:160 DELETE /:portalId -> cleanupDeletedPortalResources
src/server/routes/proposalDraftActionsRoutes.ts:36 GET /drafts/:draftId/preview -> getProposalDraftById
src/server/routes/proposals.routes.ts:104 GET /draft-counts -> countProposalDraftsByTender
src/server/routes/proposals.routes.ts:108 GET /:tenderId -> companies, getTenderBidTeam, listCompanies, listProposalDrafts, listProposalSnapshots, listRfpForms
src/server/routes/proposals.routes.ts:120 PUT /:tenderId/bid-team -> getCompanyById, setTenderBidTeam
src/server/routes/proposals.routes.ts:176 PATCH /forms/:formId -> updateRfpFormStatus
src/server/routes/proposals.routes.ts:210 POST /drafts/:draftId/working-copy -> getProposalDraftById
src/server/routes/proposals.routes.ts:235 POST /drafts/:draftId/promote-to-vault -> getProposalDraftById
src/server/routes/proposals.routes.ts:277 POST /drafts/:draftId/approve-outline -> getProposalDraftById
src/server/routes/proposals.routes.ts:297 GET /drafts/:draftId/download -> getProposalDraftById
src/server/routes/scan.routes.ts:65 POST /start -> getDesktopAlertSummary
src/server/routes/system.routes.ts:142 POST /tenders/clear -> clearAllTenders
src/server/routes/system.routes.ts:159 GET /storage -> getAlertsDigest, getStorageStats
src/server/routes/system.routes.ts:186 POST /dossiers/prune-passed -> pruneDossiersForPassed
src/server/routes/systemExportRoutes.ts:24 GET /export/csv -> domain_tracks, matched_keywords, pipeline_status, status_notes, viewed
src/server/routes/systemExportRoutes.ts:97 GET /export/ics -> listUpcomingMilestones
src/server/routes/tenderBidControlRoutes.ts:70 GET /milestones/upcoming -> listUpcomingMilestones
src/server/routes/tenderBidControlRoutes.ts:75 GET /:id/checklist -> listChecklistItems
src/server/routes/tenderBidControlRoutes.ts:84 POST /:id/checklist -> createChecklistItem
src/server/routes/tenderBidControlRoutes.ts:105 POST /:id/checklist/sync-onedrive -> listChecklistItems
src/server/routes/tenderBidControlRoutes.ts:116 PATCH /:id/checklist/:itemId -> getChecklistItemById, updateChecklistItem
src/server/routes/tenderBidControlRoutes.ts:126 DELETE /:id/checklist/:itemId -> deleteChecklistItem, getChecklistItemById
src/server/routes/tenderBidControlRoutes.ts:135 GET /:id/milestones -> listMilestones
src/server/routes/tenderBidControlRoutes.ts:140 POST /:id/milestones -> createMilestone
src/server/routes/tenderBidControlRoutes.ts:160 PATCH /:id/milestones/:milestoneId -> getMilestoneById, updateMilestone
src/server/routes/tenderBidControlRoutes.ts:170 DELETE /:id/milestones/:milestoneId -> deleteMilestone, getMilestoneById
src/server/routes/tenderChatRoutes.ts:13 GET /:id/chat -> listTenderChatMessages
src/server/routes/tenderChatRoutes.ts:40 DELETE /:id/chat -> clearTenderChatMessages
src/server/routes/tenderDocumentRoutes.ts:102 POST /retry-missing-documents -> retryMissingDocuments
src/server/routes/tenderDocumentRoutes.ts:153 PATCH /:id/review -> clearTenderReviewFlag
src/server/routes/tenderEligibilityRoutes.ts:12 POST /:id/eligibility -> eligibility_report
src/server/routes/tenderFilteredRoutes.ts:36 GET /filtered -> listFilteredTenders
src/server/routes/tenderFilteredRoutes.ts:51 POST /filtered/restore -> getMatchTracks, restoreFilteredTender
src/server/routes/tenderFitRoutes.ts:68 POST /ai/fit/recheck -> resetFitChecks
src/server/routes/tenderFitRoutes.ts:101 GET /ai/fit/disagreements -> listFitDisagreements
src/server/routes/tenderFitRoutes.ts:111 POST /:id/fit-keep -> moveReviewTenderToInbox, recordReviewKeep
src/server/routes/tenders.routes.ts:189 GET /portal-summary -> getPortalTenderSummary
src/server/routes/tenders.routes.ts:229 GET /:id/agency-history -> getAgencyHistorySummary
src/server/routes/tenders.routes.ts:235 DELETE /:id -> deleteTenders, pipeline_status
src/server/routes/tenders.routes.ts:257 PATCH /:id/status -> pipeline_status, recordTriageDecision, status_notes, updateTenderStatus
src/server/routes/tenders.routes.ts:305 PATCH /:id/notes -> updateTenderNotes
src/server/routes/tenders.routes.ts:324 PATCH /:id/bookmark -> toggleTenderBookmark
src/server/routes/tenders.routes.ts:330 PATCH /:id/viewed -> markTenderViewed, viewed
src/server/routes/tenders.routes.ts:376 POST / -> createManualTender, domain_tracks, getMatchTracks, match_score, matched_keywords
src/server/routes/tenders.routes.ts:430 GET /:id/bid-team -> getTenderBidTeam
src/server/routes/tenders.routes.ts:435 PUT /:id/bid-team -> setTenderBidTeam
src/server/routes/tenders.routes.ts:450 POST /:id/gaps -> gap_report
src/server/routes/trackChangeRoutes.ts:118 POST /apply -> applyKeywordChanges
src/server/routes/trackChangeRoutes.ts:135 GET /health -> getKeywordHealth
src/server/routes/trackChangeRoutes.ts:139 GET /history -> listKeywordChanges
src/server/routes/trackChangeRoutes.ts:144 POST /history/:id/undo -> undoKeywordChange
src/server/routes/tracks.routes.ts:78 GET / -> getAllDomainTracks
src/server/routes/tracks.routes.ts:83 POST / -> applyKeywordChanges
src/server/routes/tracks.routes.ts:96 DELETE /:id -> applyKeywordChanges
src/server/routes/tracks.routes.ts:110 GET / -> getKpiStats
```

### 6b. Handlers that reach it through a service (about 25, approximate)

```text
src/server/routes/alerts.routes.ts:76 POST /:id/accept => (via service) syncMilestonesFromAcceptedAlert
src/server/routes/firmVault.routes.ts:303 DELETE /documents/:id => (via service) removeKnowledgeDocument
src/server/routes/portals.routes.ts:122 GET /activity => (via service) buildPortalActivity
src/server/routes/proposalDraftActionsRoutes.ts:69 DELETE /drafts/:draftId => (via service) deleteDraftWithFiles
src/server/routes/proposals.routes.ts:156 POST /:tenderId/forms/detect => (via service) detectRfpPrescribedFormsWithAi
src/server/routes/proposals.routes.ts:183 POST /:tenderId/generate => (via service) generateProposalPack
src/server/routes/proposals.routes.ts:266 POST /:tenderId/custom-outline => (via service) createCustomOutlineDraftWithAi
src/server/routes/proposals.routes.ts:328 POST /drafts/:draftId/export-onedrive => (via service) exportProposalDraftToOneDrive
src/server/routes/proposals.routes.ts:343 POST /:tenderId/snapshot => (via service) freezeSubmittedSnapshot
src/server/routes/proposals.routes.ts:364 POST /:tenderId/redraft-section => (via service) redraftProposalSection
src/server/routes/system.routes.ts:295 GET /system/logs/:filename => (via service) getRetentionStatus, runRetentionCycle
src/server/routes/system.routes.ts:396 PUT /system/priority-model => (via service) updatePriorityModelSettings
src/server/routes/systemSupportRoutes.ts:12 GET /system/support-desk => (via service) getSupportDesk
src/server/routes/systemSyncRoutes.ts:28 GET /sync/onedrive/status => (via service) getOneDriveSyncStatus
src/server/routes/systemSyncRoutes.ts:57 POST /sync/onedrive/push => (via service) getOneDriveSyncStatus, pushOneDriveSnapshot
src/server/routes/systemTasksRoutes.ts:30 GET /system/tasks => (via service) getBackgroundTasksSnapshot
src/server/routes/tenderBidControlRoutes.ts:99 POST /:id/checklist/seed => (via service) seedTenderChecklist
src/server/routes/tenderBidControlRoutes.ts:154 POST /:id/milestones/seed => (via service) seedTenderMilestones
src/server/routes/tenderBidFolderRoutes.ts:30 PUT /bid-folders/settings => (via service) getOneDriveSyncStatus
src/server/routes/tenderChatRoutes.ts:23 POST /:id/chat => (via service) askTenderChat
src/server/routes/tenderDocumentRoutes.ts:67 POST /:id/analyze => (via service) analyzeTenderById
src/server/routes/tenderDocumentRoutes.ts:85 POST /:id/refresh => (via service) analyzeTenderById
src/server/routes/tenderFitRoutes.ts:57 PUT /ai/fit => (via service) buildFitStatus
src/server/routes/tenderFitRoutes.ts:84 POST /ai/fit/suggestion => (via service) applyFitProfileSuggestion, buildFitStatus
src/server/routes/tracks.routes.ts:49 POST /suggest => (via service) suggestKeywords
```

## 7. Suggested chunk boundaries for P-1 to P-5 (for the Planner)

These follow the file groups above and keep chunks that share files together.

- **P-1 schema and migration:** `profiles`, `tender_profile_state`, `company_profiles`, `profile_id` columns, copy of today's data (the live, always-ask step in R-0 section 6). Files: `schema.ts` and the six migration files in section 2, plus a new repository for profiles.
- **P-2 repositories:** make the 81 write and 76 read functions in section 4 take a profile id, plus the one "open in any profile" helper from section 3 item 1. Largest chunk; split by file group: tenders and queries, tracks and keywords, fit and eligibility, Vault and bid control, proposals and chat.
- **P-3 matching, scan and retention:** scrapers ingest, `trackMatcher` use, rescore, fit queue, slimming and retention (section 3 items 4 and 5).
- **P-4 routes and client:** the `X-Profile` request header, the 69+25 route handlers, the sidebar switcher, the "Also in" tag and the 35 client files.
- **P-5 per-profile settings and folders:** `ai_fit_profile:<id>`, `priority_ml_*:<id>`, `bid_folders_*` and the second-profile folder move.

Tests: 119 files will need a default profile in their setup. Add that to the shared test helper once (in `tests/`) rather than to each file.
