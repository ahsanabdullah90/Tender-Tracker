# R-0: Profile data model (design, no code)

Status: Approved by owner (2026-12-17); unblocks V-1, S-3, S-4, and P-1.. Answers gap review G-1, G-2, G-3. Gates Plan 5 chunks S-3, S-4, V-1 and all Profiles (2B) work.

## 1. What a profile is
A profile is one line of work (for example "Education & training" and a second line later). It has its own wanted work, its own decisions and its own companies. Listings, documents and the scanners stay shared, so nothing is scraped twice.

## 2. Shared vs per profile

| Thing | Where it lives today | With profiles |
|---|---|---|
| Listing data (title, buyer, dates, value, location, URLs) | `tenders` | **Shared** |
| Documents, extracted text, OCR, Summary (`structured_summary`), quick brief (`bid_brief`) | `tenders`, files in `data/` | **Shared** (facts about the tender, not about the firm) |
| Corrigenda / Alerts, deadline fixes | `corrigendum_logs`, `tenders` | **Shared** (alert decisions apply to the listing) |
| Portals, scan runs, portal health, AI connections, AI budgets, backups, sync | various | **Shared** |
| Keyword groups (`domain_tracks`), keyword history (`keyword_changes`) | shared today | **Per profile** (`profile_id` column) |
| Matched groups, matched words, match score | `tenders.domain_tracks`, `matched_keywords`, `match_score` | **Per profile** |
| Fit description (`ai_fit_profile` setting), fit score, fit reason, Review flag | settings, `tenders.fit_*`, `needs_review` | **Per profile** |
| Stage (Inbox/Passed/Pipeline stages), notes, star, viewed, passed time | `tenders.pipeline_status` etc. | **Per profile** |
| Track/Pass log, learned priorities (`priority_ml_*`) | `triage_decisions`, settings | **Per profile** |
| Eligibility and gap reports | `tenders.eligibility_*`, `gap_report` | **Per profile** (they depend on the profile's companies) |
| Own companies (1 Primary + 0..N Sister) | `companies` | **Per profile** |
| JV partners | `companies` | **Shared pool**, linked to profiles |
| Vault documents and cards | `knowledge_base_*`, `knowledge_cards` | Follow their company (so per profile for own companies, shared for JV partners) |
| Bid team, checklist, milestones, proposal drafts, snapshots, RFP forms | `tender_bid_teams`, `tender_checklist_items`, `tender_milestones`, `proposal_*`, `rfp_forms` | **Per profile** (`profile_id` column) |
| Document chat corpus / messages | `tender_chat_*` | Corpus **shared**, messages **per profile** |
| Bid folder root and stage folders | `bid_folders_*` settings | **Independent path per profile** (asked on `+ Add profile`); Profile 1 keeps its existing OneDrive structure untouched (per R-1) |
| M&R rule and PKR 25M floor | code + settings | **Independent per profile** (no inheritance; each new profile configures its own rules) |

## 3. Tables
- New `profiles`: `id`, `name`, `folder_name`, `fit_description`, `is_default`, `created_at`.
- New `tender_profile_state` (one row per tender per profile that matched it): `tender_id`, `profile_id`, stage, notes, star, viewed, passed_at, matched groups/words, match score, fit score/reason/sector/work type/checked time, Review flag and reason, eligibility, gap report, updated_at. Primary key (tender_id, profile_id).
- `profile_id` column added to: `domain_tracks`, `keyword_changes`, `triage_decisions`, `companies` (NULL = shared JV partner), `tender_bid_teams`, `tender_checklist_items`, `tender_milestones`, `proposal_drafts`, `proposal_snapshots`, `rfp_forms`, `tender_chat_messages`.
- New `company_profiles` link for JV partners (`company_id`, `profile_id`).
- Per-profile settings keep the same keys with a profile suffix (for example `ai_fit_profile:<id>`); shared settings are unchanged.

## 4. Scanning and clean-up
- A scan matches each listing against every profile's groups. It is stored if **any** profile matches; a state row is made only for the profiles that matched. Filtered listings stay one shared table, filtered only when no profile matched.
- The fit check runs once per (listing, profile) pair that matched.
- Slimming and retention act on a listing only when it is Passed or aged out in **every** profile that has it. Never delete a listing that one profile still tracks.

## 5. Which profile the screen shows
- The active profile is chosen in the sidebar switcher and kept in the browser (each PC can sit on a different profile). Every request sends it; the server falls back to the default profile.
- A tender tracked in another profile shows a small "Also in <profile>" tag. Nothing else crosses over.

## 6. Moving today's data into the first profile (live migration, always-ask)
1. Safety copy (`npm run backup:safety -- before-profiles`), Auditor pass, Planner yes, merge lock.
2. Create profile 1 (name from Ahsan) with today's fit description, groups, rules and companies; mark today's Primary per V-1.
3. Copy today's per-tender columns into `tender_profile_state`. The old `tenders` columns stay read-only for one release, then are dropped on a set date (no two homes for one fact).
4. Check: counts per stage, Inbox, Review and Pipeline match before and after; the app shows the same screens.
5. With one profile the folder path does not change. A second profile triggers the folder move from R-1 (a live OneDrive move, always-ask).

## 7. Backups, restore, sync
Profiles live inside the one database, so backups, restore and the single OneDrive sync copy carry them with no change. A restore brings back all profiles together.

## 8. AI cost (G-3)
Fit check cost grows with the number of profiles that match a listing. Today's run is cheap on Haiku (about a dollar for a full re-score of 4,216 listings in F2-11's estimate), so a second profile adds roughly the same again, mostly for listings both profiles match. Proposal: show fit-check spend per profile on the AI Tools page, and warn (not stop) when a profile passes $1 in a day. Claude stays uncapped as Ahsan decided.

## 9. Owner Decisions Recorded (Ahsan, 17 Dec 2026)
1. **Profiles & switching:** Add an option to create a new profile (`+ Add profile`) and switch between profiles in the sidebar.
2. **Rules (M&R, 25M, keywords, fit):** Each profile has its own independent rules — no inheritance from another profile.
3. **Cross-profile visibility:** Show the small `"Also in <profile>"` tag when a tender is tracked in another profile (recommended).
4. **Opportunities folder:** Each new profile asks where to put its opportunities (independent path), while keeping the current OneDrive structure untouched for Profile 1.
