# Tender Tracker status

The one-page answer to "what is built, what is planned, what is happening now". Every coding agent (Claude, Codex, Cursor, Antigravity) updates this file in the same commit or PR as its change (`AGENTS.md` §4). Details live in `docs/12` (changelog) and `docs/14` (backlog).

Last updated: 2026-12-24 (version 1.9.0)

## Built

- **Scanning:** 22 Pakistani and donor procurement portals (PPRA EPMS, PPRA EPADS, Punjab, Sindh SPPRA, KPPRA, BPPRA, Gilgit, AJK, UNDP, UNGM Pakistan, AKRSP and others), quick and deep scans on a schedule, self-healing links, document download with OCR.
- **Matching:** keyword groups with ignore words, M&R and PKR 25M-or-less exclusions, re-published duplicate merge, long-past deadlines hidden.
- **AI fit check:** every listing scored for fit (Claude uncapped, DeepSeek and Gemini held to $3 a day until Ahsan changes it), 60 goes to Inbox, 40 to Review; learned priority ("Why ranked here", AI fit score/sector/work-type learning), fit disagreements list, weekly suggested change to the line-of-work text.
- **Screens:** Today (incl. "Finding good fits" card and portal watch), Inbox with Top picks, Track/Pass log, EPADS `#/tenders/Epadtenders` + copy-ref launch links, and optional Pass reason chips/notes, Pipeline with centred tender popup, Alerts (corrigenda to accept, edit or reject; blocked/WAF screenshots skipped), Sources and Settings (landscape form dialogs).
- **Per tender:** 500-word Summary (with consolidated bid security, tender fee, method & registrations), document chat with citations, Proposal Studio (with 1-click export to OneDrive), OneDrive bid folders (five stages, two-way), and Phase 2 live bid checklist & milestones.
- **AI setup:** Claude, DeepSeek and Gemini connections, one AI per feature with backups; firm-private features (proposals, gap analysis, Firm Vault) use Claude only, enforced in AI Tools and the server (D-5, D-5b, merged 2026-12-16).
- **Code tidy-up (CI-D, 24 Dec):** merged into `main` 2026-12-25: dead code removed, one confirm dialog for Pass, Lost and Delete, `knip.json` added, time-sweep backup failures fixed.
- **Data safety:** compact rotating backups (with your own uploaded files), restore that keeps newer tenders' folders 14 days and recovers from a crash mid-restore (D-2, merged 2026-12-16), safety copies (`npm run backup:safety`, kept 30 days, at most 5; merged 2026-12-16), weekly OneDrive copy, monthly VACUUM, and OneDrive machine-to-machine snapshot sync (Push/Pull with per-machine DPAPI secret isolation).
- **Agent work board:** every coding agent claims its folders before editing; two agents cannot hold the same files; mirrored to the Notion "Agents at work" table (`docs/11`).

## Planned

- **CI-C (File splits and bundle, 24 Dec):** merged 2026-12-24: five near-limit files split and the start-up bundle cut from 627 kB to about 455 kB; the `types.ts` split waits for CI-A.
- **CI-B (profile governance checks, 24 Dec):** on branch `w1/ci-b`, awaiting merge: a test that every profile-table query names its profile, no SQL outside the db folder, a strict "no profile" error in tests, and personal paths removed from the docs with a check that keeps them out.
- **CI-A (Studio per profile, 24 Dec):** merged into main: each profile has its own bid checklist, milestones, proposal drafts and versions, submitted snapshots, RFP form choices and saved chat for the same tender; one profile can no longer see, change, delete or lock the other's. Nothing changes with one profile; no schema change.
- **P-5 (Backup, sync and docs, 23 Dec):** merged 2026-12-23: tests show a backup or OneDrive snapshot with two profiles comes back whole and an old backup lands as Profile 1; a Pull now asks before replacing a star or stage change made in a profile; the old per-tender columns can be dropped no earlier than 2027-01-22 (30 days after both PCs run Profiles), nothing dropped now.
- **P-4b (Companies and bid folder per profile, 23 Dec):** merged into `main` 2026-12-23 (firms, Vault records and bid folders per profile; no schema change), with the Vault "Also use in <profile>" button for JV partners. Live after the next restart.
- **P-4a (Per-profile rules and spend, 23 Dec):** merged into `main` 2026-12-23: each profile has its own "leave out repair works" and value floor (Keywords tab), keyword groups, history, Track/Pass log and learned priority are each profile's own, and AI fit-check spend is shown per profile with a $1 a day warning (never stops anything). P-4b (companies and bid folder per profile) follows.
- **P-4m (Group names per profile, 23 Dec):** merged 2026-12-23 after the Auditor's review: two profiles can each have a keyword group with the same name (schema `v38`, runs at the next restart after a safety copy).
- **S4 (Approved text library, 23 Dec):** merged 2026-12-23: reusable wording you have approved (firm background, methodology, quality plan) in the Vault, used first by proposal drafting with a list of what was reused, and Promote to Vault can save a draft section into it. Live after a restart (schema `v35`).
- **P-2a (Profile context, 23 Dec):** merged 2026-12-23 after the Auditor's review: every request names its profile (`X-Profile-Id`, refused when missing with 2+ profiles) and retention, eligibility and fit-check jobs run once per profile; nothing changes for one profile. **P-2b (23 Dec):** merged 2026-12-23 after the Auditor's review: the scan matches every profile's keyword groups and a profile sees only tenders it matched; the tray shows all profiles. **P-2c (23 Dec):** merged 2026-12-23 after the Auditor's review: the fit check runs per profile (own listing verdicts, spend per profile) and a profile that does not hold a tender sees defaults and gains no row by looking at it. **P-2d (23 Dec):** merged 2026-12-23: each profile settles its own fit rescue, so a profile that never scores blocks nobody. **P-2e (23 Dec):** merged 2026-12-23 after the Auditor's review: a tender that stops matching a profile leaves that profile only, and is hidden for everyone only when no profile holds it; the M&R and value clean-up and the value restore follow each profile's own rules. Next: P-3 client switcher.
- **V1 (Projects register, 23 Dec):** merged 2026-12-23 (live after a restart; schema `v33` runs then): confirmed past projects in the Vault (drafts from your project cards, confirmed one by one), best projects per RFP with reasons, and the similar-experience form filled from them (schema `v33`). S4 (approved text library) is next.
- **P-1c (Profiles follow-ups, 23 Dec):** merged 2026-12-23: automatic expiry leaves a tender another profile still wants, the duplicate merge keeps each profile's own stage, star and notes, and extra database connections get the profile function; nothing changes for one profile.
- **P-1b (Profiles data move, 23 Dec):** merged 2026-12-23 (live data moves at the first restart after a safety copy): schema `v31` copies today's per-tender state into Profile 1 with a count check that aborts on any difference; the app reads and writes it through a per-profile view; nothing changes for one profile. Live data moves at the first restart after a safety copy.
- **P-1a (Profiles schema, 23 Dec):** merged 2026-12-23, live after a restart: empty profile tables, the Profile 1 row, `profile_id` columns and one shared stage helper (schema `v30`); no data moves and nothing called the helper until P-1b.

- **P-0 (Profiles survey, 23 Dec):** merged 2026-12-23: read-only list of every query, route and screen that touches per-profile data (`docs/plans/2026-12-23-p0-profiles-survey.md`); P-1 to P-5 wait for Ahsan's approval.

- **P4-8 (keyword history, merged 2026-12-23):** every keyword change is recorded (a test stops scripts skipping it) and the missing 17 Dec 06:45 change is now in Recent changes, without Undo.
- **P4-4 (.xlsx draft export button, merged 2026-12-23):** already working since S-2/S-3; a test now guards it.
- **DR-5 (start-up document self-check, 20 Dec):** merged 2026-12-20, live after a restart: after an update, open tenders with failed, blocked or not-published documents are queued once at start-up.
- **DR-3 (daily document retries, 20 Dec):** merged 2026-12-20, live after a restart: after the quick retries, a failed file download is tried once a day for up to 5 days while the tender is open.
- **U-1 (UNGM ILO date, 20 Dec):** merged 2026-12-20: checked, not a bug. The portal extended the deadline 19 to 20 Dec and the app caught it in Alerts; a regression test pins the reading.
- **B-2 (duplicate check fix, 20 Dec):** merged 2026-12-20, live after a restart: two unrelated tenders with a short generic title ("Procurement of IT Equipment") no longer merge across portals, which had put an AJK file on a BPPRA tender. Removing the wrong file from live data still needs a safety copy and the owner's yes.
- **P4-7b (Vite security update, 20 Dec):** merged 2026-12-20: `npm audit fix` takes Vite to 8.4.4 and clears the critical advisory that kept CI red.

- **Personnel database and team match (V2, merged 2026-12-23, live after a restart):** Firm Vault **Personnel** (people, degrees, years, positions, drafts from CV cards you confirm) and Studio **Key positions and team match**; TECH-5/6 fill from confirmed people.
- **Compliance matrix (S1, merged into `main` 2026-12-23, live after a restart):** Studio panel listing what the RFP asks and how it is marked, with Covered / Partial / Missing, your own status edits and an Excel export.
- **Marking-scheme review (S2, merged):** Studio panel that scores your draft against the RFP's marked criteria and shows where marks are lost and what to add.
- **Profiles client (P-3, merged 2026-12-23):** profile switcher in the sidebar when there are two or more, **+ Add profile** in Settings, "Also in" tag, and a question (with count and cost) before a new profile takes old tenders.
- **Federal EPADS documents (EP-2, merged 2026-12-23, live after a restart):** the adapter also reads annexures shown in an embedded viewer, and tenders whose page has no document page now read "portal published no files" instead of "not checked yet".
- **Contact the Support Desk (DR-6, merged 2026-12-20, live after a restart):** when the app cannot fix a document problem itself it says so in the bell, on the portal row and under the Inbox tile, with Copy details and Save problem report; the contact is set in Settings & data > General.

- **Retry all missing on portal tiles (DR-4, merged 2026-12-20, live after a restart):** a button under each Inbox portal tile and on each Portals row puts that portal's failed or retrying documents back in the queue now.

- **Portal health counts only real failures (DR-2, merged 2026-12-20, live after a restart):** portal rows count a tender as missing only when its documents truly failed; "notice only" and "needs sign-in" show apart in small text, and tenders not checked yet are queued once at start-up and after a scan.

- **Document state per tender (DR-1, merged 2026-12-20, live after a restart):** each tender stores one clear document state (downloaded, portal published no files, needs sign-in, retrying, failed) with the reason; Plan 6 builds portal-tile counts, Retry all and the Support Desk notice on it.

- **EP-1 Federal EPADS portal (merged 2026-12-18):** `epads_federal` added next to EPMS with document download and EPADS-number dedupe; run both federal boards for 1-2 weeks of yield and duplicate comparison before deciding EPMS's future.

- **BP-1, ST-1, R-2, S-1, S-2, O-1, R-3a, R-3b, V-1, S-3 (merged 2026-12-17..18, live after a restart):** BPPRA "Documents failing" fix + `Portal notice` caching (`BP-1`), plain-English Storage & logs redesign (`ST-1`), launch/close OneDrive sync with 1 copy and 5 safeguards (`R-2`), Proposal Studio sidebar screen (`S-1`), Studio draft actions (`S-2`), Browse…/Open folder for Opportunities & Sync (`O-1`), missed jobs at launch (`R-3a`), Settings → General auto wake-up/shutdown (`R-3b`), Firm Vault company roles & dynamic registrations (`V-1`, `v27`), and Studio 4-subfolder layout + procurement-type naming + auto-save (`S-3`).
- **Plan 5 Round 1 (merged 2026-12-21):** `T-1` pass-reason learning (`v29`, live after restart), `V-3` registration expiry warnings on **Today** and **Submission checklist** (no migration), and `S-4` per-opportunity Lead Bidder / JV selector + non-blocking pre-flight strip in **Proposal Studio** (no migration).
- **Plan 5 remaining chunks (Profiles `P-1`..; `V-2` skipped by owner):** `R-1` folder rules investigation done (`docs/plans/2026-12-17-folder-rules-R1.md`) and `R-0` profile design approved (`docs/plans/2026-12-17-profile-data-model-R0.md`); chunks in `docs/plans/2026-12-17-plan5-roadmap-chunks.md`.
- **Follow-up plan 2 (`docs/plans/2026-12-16-followups.md`):** `F2-10` done 17 Dec (starred word "examination printing" saved; AJKPPRA-6757, AJKPPRA-6789 and one GCU Lahore tender came back; `AJKPPRA-6775` left Passed on Ahsan's word), `F2-11` / wide-net chunk 4 live re-score (cut-off 60, keep ignore words), and `F2-22` re-measure on 24 Dec.
- **B-1 (BPPRA Portal notice, merged 2026-12-20):** the saved BPPRA report keeps every field and item row, not a 3 KB digest; the 2 BPPRA tenders are refreshed once after the next restart (`B-0`).
- **KP-2b (notice-only tenders repaired, merged 2026-12-19):** the start-up backfill and Inbox auto-fetch count a tender's own files; the old "Tender Notice" link is dropped once a real file arrives.
- **EP-1a (federal EPADS documents, merged 2026-12-19):** federal EPADS tenders are queued for their bidding documents; the start-up backfill fills the 21 existing ones after the next restart.
- **KP-2 (KP/Sindh EPADS documents, merged 2026-12-19):** "Template" files are named from the real file (else "Bidding Document") and a tender with only the old "Tender Notice" link is fetched again; KP-3 (live re-queue of 2 tenders) waits for the Planner.
- **Keyword plan facts (P4-2, merged 2026-12-17):** section 4 of `docs/plans/2026-12-17-priority-2b-2c-and-keywords.md` records the applied keyword change.
- **Profile Tune-up (2026-12-17):** `Solar & Clean Energy` is OFF, `School, college & university works` is tightened, and Education / ECE / TVET / LMS / AI keywords are added; run Profile Tune-up in Settings → AI Tools when ready.
- **Open decisions & deferred checks:** exempt manual safety backups from pruning (recommended yes), make the GitHub repo private (`F-12`, recommended yes), `punjab_eproc` live subject-text check (portal timed out on 16–17 Dec probes), run first OneDrive sync Push, and check CI green on `main`.

## Now

Who is working on what is live on the agent board: `npm run board -- list`, or the "Agents at work" table on the Notion Tender Tracker page.
