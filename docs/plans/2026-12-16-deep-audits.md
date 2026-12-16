# Deeper audits after the 16 Dec Fable audit (plan)

**Status:** D1-D6 done 2026-12-16 (results below; full reports in the project files under `audit/deep/`). D7 waits for Ahsan. Read-only: no code changes, no live data.
**Why:** the 10 Dec audit read each area once and the 16 Dec Fable audit read the newer work, but older areas were only sampled, and most findings came from reading code, not running it. These audits go deeper on what would hurt the operator most: a missed or wrongly hidden tender, a wrong deadline, lost data, a surprise AI bill. Fixes they find join [`2026-12-16-fable-audit-fixes.md`](2026-12-16-fable-audit-fixes.md) as new chunks.

## Rules for every audit

- Work on `main` (or a scratch copy) in a temporary `TENDER_DATA_DIR`; never read or print `data/`. Prefer running things (tests, scripts, a seeded database) over reading, and say which findings were reproduced and which were only read.
- Output: one file per audit in the project files, `audit/deep/D<n>-<area>.md`: at most 15 findings, each with ID (`D<n>-<k>`), severity (High / Med / Low), effort (S / M / L), `file:line`, what goes wrong for the operator, the fix, and the evidence (command and output, or the lines read). Then a short "checked and fine" list.
- Do not repeat F-1 to F-12 or the 10 Dec findings; confirm or widen them only where the audit's run adds evidence.
- After each audit, add its fix chunks to the fix plan and move on to the next one.

## The audits, in order

| #   | Audit                                        | Question                                                                | Method                                                                                                                                                                                                                                                                                                                                                                                      | Where |
| --- | -------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| D1  | Time, dates and deadlines                    | Are closing dates right, and does anything break as the calendar moves? | Run the whole suite with the clock moved forward (`libfaketime` +30 and +90 days) to list every time bomb (feeds batch A). Read deadline parsing, the PKT/UTC handling of SQL `'now'` (UTC day starts at 05:00 PKT), closing-soon windows, past-deadline hiding, corrigendum extensions, `.ics` export.                                                                                     | cloud |
| D2  | Data safety end to end                       | Can backup, restore, sync and migrations lose data?                     | Simulate two PCs with two temp data dirs: seed, Push, Pull, run the retention cycle, Push back; restore a bundle into a fresh dir and a dir at another path; run every migration from the oldest supported `user_version`; kill a restore half way. Turns F-3 to F-6 into reproduced cases.                                                                                                 | cloud |
| D3  | Capture: does a good tender reach the Inbox? | Can a relevant tender be dropped, hidden or merged away?                | Trace listing → keyword match → M&R and PKR 25M exclusions → fit check → re-published dedup → hiding, with crafted listings (amounts like "2.5 crore", "Rs. 25 M", "repair of school"; AI down or slow; two different tenders with the same reference). Check every exit path leaves a trace in Filtered out or the removed-tenders log.                                                    | cloud |
| D4  | Background work and speed                    | What blocks the app, and how does it scale?                             | Seed a synthetic database at about 5x today's size, run the scheduler ticks and the main API calls, measure event-loop stalls and slow SQL (`EXPLAIN QUERY PLAN` on the hot queries), check overlapping jobs and memory. Gives the baseline for F-7.                                                                                                                                        | cloud |
| D5  | AI spend and failures                        | Can the AI bill run away, or a failure leave work stuck?                | Read every AI call path for caps, retries, timeouts and backups; check the daily spend cap covers every feature (fit check, summaries, chat, Vault import, OCR); check cost estimates against current published prices; check that portal and document text sent to the AI cannot change what the app does with the answer. Unit harness with fake providers for 429, timeout and bad JSON. | cloud |
| D6  | Screens added since 10 Dec                   | Do the new screens work and read clearly at 1080p and 4K?               | Built-in browser on sample data (`TENDER_DATA_DIR=data-sample`, port 3001, started by Remote Control): OneDrive sync card, Firm Vault import and readiness, bid checklist and milestones, Alerts step 2 pictures, Pass dialog, Today milestones.                                                                                                                                            | PC    |
| D7  | Live portals (optional)                      | Does each portal's parser still read what the portal shows today?       | One quick scan per portal into the sample data dir; compare listing counts, dates and document counts with the portal page; flag portals saving 0 documents. Only if Ahsan wants it after D1-D6.                                                                                                                                                                                            | PC    |

## Results

Reproduced unless marked (read). Fix chunks are in [`2026-12-16-fable-audit-fixes.md`](2026-12-16-fable-audit-fixes.md).

| ID   | Sev  | Finding                                                                                                                          |
| ---- | ---- | -------------------------------------------------------------------------------------------------------------------------------- |
| D1-1 | High | "2:30 P.M." (dotted) is read as 02:30 at night, so a tender leaves the Inbox 12 hours early on its closing day.                  |
| D1-2 | Med  | Times written "at 3:00 PM", "(11:00 AM)", "11.00 AM" or before the date are dropped from listing dates.                          |
| D1-3 | Med  | A date with no time is shown as "02:00 PM PKT"; a real 2:00 PM counts as "no time".                                              |
| D1-4 | High | 11 tests fail by 23 Dec, 23 within 30 days, 25 within 90 days (widens F-1).                                                      |
| D1-5 | Low  | Manual publish date, CSV file name and Vault "valid until" use the UTC day (read).                                               |
| D2-1 | High | A restore deletes the documents (incl. own uploads) of tenders added after that backup; undo cannot bring them back.             |
| D2-2 | High | Orphan document folders are deleted at once, not after 24 h (widens F-3).                                                        |
| D2-3 | High | A stale Push then a Pull silently reverts the other PC's work (completes F-4).                                                   |
| D2-4 | Med  | Own uploaded files are in no backup (read).                                                                                      |
| D2-5 | Med  | Restore and Pull do not pause scans, documents or auto-push (read).                                                              |
| D2-6 | Low  | A crash mid-restore is not recovered at start-up (read).                                                                         |
| D2-7 | Med  | Company logo and letterhead paths are absolute too (widens F-5, read).                                                           |
| D2-8 | Low  | A snapshot from a newer app version fails late with a technical error (read).                                                    |
| D3-1 | High | Generic references ("Tender Notice 2026") and rule citations ("SPP Rules-2010") merge unrelated tenders; the new one disappears. |
| D3-2 | High | "Bid security @ 2% of the estimated cost Rs. 500,000" is read as the value and the tender is filtered out, even from the Inbox.  |
| D3-3 | High | The M&R rule filters out consultancy, monitoring, study, training and new construction that mention repair or rehabilitation.    |
| D4-1 | Med  | The Inbox list carries every summary and brief (17 MB at 3,500 rows) and reloads in full during document downloads.              |
| D4-2 | Med  | The daily backup freezes the app for about 1.6 s, like the push (widens F-7).                                                    |
| D4-3 | Low  | The 5-minute file check grows with document count (confirms F-7).                                                                |
| D4-4 | Low  | A search with few hits scores every Inbox row (about 0.3 s).                                                                     |
| D5-1 | Med  | Firm-private features on "Auto" (or with no Claude key) send company documents to DeepSeek.                                      |
| D5-2 | Med  | No AI spend ceiling unless the operator sets one (read).                                                                         |
| D5-3 | Low  | Paid replies with no text, or cut off by the timeout, are not counted (read).                                                    |
| D6-1 | Med  | The sync card does not say documents are not copied; the "local changes" badge is always on.                                     |
| D6-2 | Low  | Today shows "Portals online 0/21" and "All portals are responding" together.                                                     |
| D6-3 | Low  | Vault folder import says "must be an absolute path" when OneDrive is not found.                                                  |

## Afterwards

When D1-D6 are done, one short summary goes to Ahsan with the new fix chunks and a recommended build order, merged with batches A to C.
