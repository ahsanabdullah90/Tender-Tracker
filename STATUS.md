# Tender Tracker status

The one-page answer to "what is built, what is planned, what is happening now". Every coding agent (Claude, Codex, Cursor, Antigravity) updates this file in the same commit or PR as its change (`AGENTS.md` §4). Details live in `docs/12` (changelog) and `docs/14` (backlog).

Last updated: 2026-12-14 (version 1.9.0)

## Built

- **Scanning:** 21 Pakistani and donor procurement portals (PPRA EPMS, Punjab, Sindh SPPRA, KPPRA, BPPRA, Gilgit, AJK, UNDP, AKRSP and others), quick and deep scans on a schedule, self-healing links, document download with OCR.
- **Matching:** keyword groups with ignore words, M&R and PKR 25M-or-less exclusions, re-published duplicate merge, long-past deadlines hidden.
- **AI fit check:** every listing scored for fit (no spend cap), 60 goes to Inbox, 40 to Review; learned priority, fit disagreements list, weekly suggested change to the line-of-work text.
- **Screens:** Today (incl. "Finding good fits" card and portal watch), Inbox with Top picks, Track/Pass log, EPADS `#/tenders/Epadtenders` + copy-ref launch links, and optional Pass reason chips/notes, Pipeline with centred tender popup, Alerts (corrigenda to accept, edit or reject; blocked/WAF screenshots skipped), Sources and Settings (landscape form dialogs).
- **Per tender:** 500-word Summary (with consolidated bid security, tender fee, method & registrations), document chat with citations, Proposal Studio (with 1-click export to OneDrive), OneDrive bid folders (five stages, two-way), and Phase 2 live bid checklist & milestones (`feat/phase-2-bid-control-center`, awaiting merge).
- **AI setup:** Claude, DeepSeek and Gemini connections, one AI per feature with backups.
- **Data safety:** compact rotating backups, safety copies (`npm run backup:safety`), weekly OneDrive copy, monthly VACUUM, and OneDrive machine-to-machine snapshot sync (Push/Pull with per-machine DPAPI secret isolation).
- **Agent work board:** every coding agent claims its folders before editing; two agents cannot hold the same files; mirrored to the Notion "Agents at work" table (`docs/11`).

## Planned

- **17 Dec matching review** (wide-net chunk 4): calibrate the Inbox cut and drop soft ignore words. Touches live data, needs Ahsan's go.
- **Checks after the next restart:** AKRSP deep scan (closing dates and documents), EPADS duplicate shows once, 2023 KP-TEVTA tenders gone, Today fit card, weekly fit tune-up suggestion.
- **CI on GitHub:** the `css-what` audit fix is merged; check it goes green after the next push.
- **Notion table token:** Ahsan adds the `NOTION_TOKEN` secret on GitHub (steps in `docs/11`).
- **AJK:** restore AJKPPRA-6775 and star "exam printing" (option A chosen; needs the app running).
- **Open question:** should hand-made safety backups be exempt from pruning (recommended yes).
- **Approved roadmap** (plans merged into `main` 2026-12-13; see `docs/14`): Phase 0A & 0B merged 2026-12-14; Phase 2 (bid checklist, milestones and Proposal Studio bridge) built on `feat/phase-2-bid-control-center` (awaiting merge); Phase 1 Firm Vault and eligibility/JV gate next.

## Now

Who is working on what is live on the agent board: `npm run board -- list`, or the "Agents at work" table on the Notion Tender Tracker page.
