# Roadmap (17 Dec): Ahsan's decisions and Planner notes

Roadmap: repo `docs/plans/2026-12-17-studio-profiles-and-ops-roadmap.md`. Gap review: Planner project file 2026-12-17-plans-gap-review.

## Decisions (Ahsan, 17 Dec 2026, 08:37 UTC, project chat)

Questions as asked in the Planner thread, with his exact words:
1. "Profiles first? ... I recommend a short profile design first (no code), then building to fit it." → "1. Good Idea. Add it to the plan."
2. "Bid folders: the new 4-subfolder layout and profile level clash with your existing OneDrive folder rules and the DNK update ..." → "2. We need to investigate and align the rules."
3. "Scheduled sync ... I recommend scheduling Push only, from one PC, and keeping at least 2 copies." → "3. Push at app close and Pull at app launch. If the database is older don't pull just push. If data base is new just pull dont push. We need to timestamp the last Action on database."
4. "Night shutdown ..." → "4. If the app is open fit check can keep running now?" Planner answer: yes; fit check runs on Claude Haiku at any hour; only the DeepSeek backup waits for off-peak. Missed jobs (scan, fit check) run at launch.

## Planner notes for chunking
- R-0 Profile data model design (no code), written by the Planner, reviewed by the Auditor, approved by Ahsan, before Workstream 1, 2A, 2B are built (G-1, G-2, G-3).
- R-1 Folder rules investigation, read-only (Worker 1): compare the operator's Folder Tracking Rules file, the DNK update behaviour, the app's five stage folders and marker file, and the roadmap's 4 subfolders and 6 stages; propose one aligned rule set (G-6).
- R-2 Sync on launch and close (Worker 1, heavy): store a "last changed" timestamp on every database write and in each snapshot. At launch: remote newer and local unchanged since last sync -> Pull; at close: local newer -> Push. If both changed since the last sync, do neither and ask. Keep exactly 1 sync copy on OneDrive (Ahsan, 17 Dec 08:39 UTC: "On Onedrive we need 1. So there is no confusion but tell me how to make it robust."); robustness from 5 safeguards listed in Plan 5 R-2. Regular backups unchanged. Builds on B1's protections (G-18).
- R-3 Night shutdown (W6): shutdown closes the app only; at launch run missed scan, fit check and daily backup (G-21, G-22).

## Decision (Ahsan, 17 Dec 2026, 08:40 UTC, project chat)
- Sync safeguards for the single OneDrive copy (R-2): "This plan is good. Update it." Approved: (1) local safety copy outside OneDrive before every Pull; (2) integrity check before Push and on the downloaded copy before Pull, refuse damaged or empty; (3) temp file outside OneDrive, then swap in one step; (4) marker of which PC pushed and when, Push refuses and asks if another PC pushed since this PC's last sync; (5) OneDrive version history as the last resort. Recorded in Plan 5 R-2.

## Decisions (Ahsan, 17 Dec 2026, R-0 & R-1)
- **Add & switch profiles:** Provide `+ Add profile` and sidebar profile switching.
- **Per-profile rules:** Each profile has its own independent rules (M&R, PKR 25M floor, keywords, fit profile) with no inheritance from another profile.
- **Cross-profile tag:** Show the `"Also in <profile>"` tag when a tender is tracked in another profile.
- **Opportunities folder & OneDrive structure (R-1):** Do not change the current structure in OneDrive (`Opportunities\<Stage>\<Opportunity Folder>\` stays untouched for Profile 1); each new profile asks for its own independent Opportunities folder path. `Applied → Submitted` is already renamed on OneDrive.
