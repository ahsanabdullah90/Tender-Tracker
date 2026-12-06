# 10. Operator Guide

## Daily Workflow for Ahsan Abdullah

This guide outlines the day-to-day routine for managing and tracking tenders using **Tender Tracker**.

---

### 1. Starting the Application

On Windows 11:

- **Standalone Desktop App & System Tray (Recommended):** Double-click **`Launch Tender Tracker.lnk`**, your Desktop shortcut (create or refresh via `npm run shortcut`), **`start-tender-tracker.bat`**, or run **`npm run desktop`**.
  - Builds missing bundles if needed, starts the production server silently in the background (zero console window), and opens Tender Tracker in a dedicated frameless window (**Microsoft Edge first**, **Google Chrome fallback**) using an isolated `data/app-profile` directory.
  - Closing the app window leaves background scans and document ingestion running in the **Windows System Tray** icon:
    - **Double-click tray icon:** Re-open / focus the standalone Tender Tracker window.
    - **Right-click menu:** _Open Tender Tracker_, _Open in Default Browser_, _Run Quick Scan_, _Run Deep Scan_, _Recheck Network_, live status & network health summary, _Open Data Folder_, _Open Latest Log_, _Restart Server_, and _Quit Tender Tracker_ (triggers token-guarded graceful shutdown with SQLite WAL flush).
    - **Desktop alerts:** Shows deduplicated Windows balloon notifications when tenders are closing within `<=48h`, have unacknowledged corrigenda, or when scans are paused/held due to offline or slow connectivity. Since Upgrade 4.3 it also announces new unread tenders scoring at or above your threshold, tracked bids (Under Review, Preparing Bid, Watching) closing within 24 hours, and increases in unacknowledged corrigenda, each tender once per tray session. Turn these off or change the threshold (50–100, default 80) in **Settings → Alerts & export → Desktop tray notifications**.
- **Foreground Console Fallback:** Run `start-tender-tracker.bat --console`, `scripts/launch.cmd --console`, or `npm start` to run the production server in a visible terminal window.
- **Optional Logon Auto-Start:** Run `scripts/install-startup-task.ps1` to launch quietly in the system tray (`--minimized`) at Windows logon without opening a window.
- **Development Mode (Hot Reload):** Run **`npm run dev`** in PowerShell.
- The local SQLite WAL database initializes in `./data/tender_tracker.db` on `http://127.0.0.1:3000`.
- **Open it only as `http://127.0.0.1:3000` or `http://localhost:3000`.** Requests addressed any other way (a LAN IP, another hostname), and requests sent by other websites or other local ports, get `403 Forbidden` (`SEC-6`). If you deliberately need another hostname, add it to `TT_ALLOWED_HOSTS` in `.env`.

---

### 2. Configuring Google AI Studio (Gemini)

To enable automatic First-Look summaries, image/PDF OCR notice extraction, and Self-Healing AI DOM extraction:

1. Navigate to **Settings & data > AI & quotas** in the left sidebar.
2. Under **Google Gemini (scanned documents and keyword suggestions)**:
   - Paste your Gemini API key.
   - Click **"Save API key"**.
3. Status will display as `Connected (••••) · Gemini Flash (Multi-Model Failover)`.
4. The key is stored encrypted in your local `app_settings` SQLite table (sealed with a key only your Windows account can unlock, `SEC-8`; backups never contain it in plain text) and powers the 3-model failover chain (`gemini-flash-lite-latest` $\rightarrow$ `gemini-3.1-flash-lite` $\rightarrow$ `gemini-3.5-flash`).
5. **Claude Vision fallback** (Upgrade 5.3): if your **Text AI** engine is set to **Anthropic Claude**, the Gemini card shows _Claude Vision fallback: Active_. Claude then reads scanned notices and newspaper clippings (PNG, JPEG, WebP or PDF) whenever no Gemini key is saved or every Gemini model is cooling down after a rate limit. Each Claude read counts against **Vision calls per day**. If Claude itself is rate-limited, the card shows _Cooling down_ and the app uses offline OCR (`local_ocr`) until it recovers.

---

### 3. Monitoring Morning Alerts & KPIs

When you open Tender Tracker for the first time it starts on **Today** (first item in the sidebar). Afterwards it reopens the screen you last used; click **Today** at any time for the morning overview:

- **Key figures**: Total monitored, Closing in 72 hours, In pipeline, Amendments to review and Portals online (click it to open **Portals**). These cards are shown only on Today, not on the Inbox or Pipeline.
- **Closing in the next 7 days**: open tenders (Inbox and pipeline stages before submission), soonest first. Click one to open it in the Inbox or Pipeline.
- **New matches (last 24 hours)**: Inbox tenders first seen in the last day.
- **Amendments to acknowledge**: click the tender name to open it, or **Acknowledge** to clear the amendment.
- **Portals needing attention**: portals that need human verification (**Launch browser**) or are not responding, with **Open Portals →**.
- **Firm Vault certificates**: statutory certificates expired or expiring within 30 days, with **Open Firm Vault →**.

Each card says plainly when there is nothing to do. The alerts below also appear on every screen:

1. **Human Verification (HITL) Banner**:
   This is the only banner that stays at the top of the window, because a portal that needs verification (e.g., Cloudflare challenge or session expiration) stops scanning until you act:
   - Click **"Open <portal name>"**. A message confirms the verification browser opened.
   - A separate browser window opens directly to the portal and comes to the front.
   - Complete the Cloudflare verification or log in.
   - Close that window, or click **Done, resume scan** on the banner. Either way the login is saved and scanning resumes on that portal.
   - If the portal shows a page saying you are blocked (rather than a check to complete), the site's firewall is refusing the connection. Verifying cannot pass that. The portal is then listed under **Portals → Needs attention** as _The website's firewall blocked automated access_ (`WAF_BLOCKED`) instead of in this banner, and a blocked page is never saved as a login. Wait a few hours before trying again, or read the portal in your normal browser.
   - Click **×** to hide the banner for the rest of this browser session; it comes back if a different portal needs verification. The same portals stay listed in the notification bell.
2. **Notification bell (every page header)**:
   - The bell shows how many items need attention. Click it (or press Enter on it) to open the list; press **Escape** to close it and return to the bell.
   - **Amendments**: deadline extensions, scope revisions and document updates on your tenders. Click the tender name to open it, or **Acknowledge** to clear the amendment.
   - **Human verification**: portals waiting for you, each with **Launch browser**.
   - **Portals not responding**: the affected portals, with **Review portals →**.
   - The same amendment count appears on the **Amendments to review** card on **Today**; in the Inbox, the **Amended** filter shows only amended tenders.
3. **Activity status line & network status (Sidebar Footer)**:
   - The footer shows one status line (for example **Synced 10:40**, **Scanning KP PPRA (40%)** or **Offline · scans paused**) above **Scan now**, **Deep** and the theme switch. Small icons on the line flag documents being processed, network trouble, a full scan older than 24 hours or a paused scan.
   - Click the status line to open **Activity**: network health with **Recheck**, last sync and full-scan age, scan workers, deferred documents, the document queue (**Active now**, **Inbox queue**, **Scope queue**) and any pause reason. Escape or a click elsewhere closes it.
   - The network indicator inside Activity:
   - Displays shape-distinct status icons alongside labels (`Healthy`, `Slow`, `Offline`), supports Windows High Contrast (Forced Colors) borders, links status details directly to disabled **Scan now** / **Deep** buttons via assistive descriptions, and announces connectivity transitions or scan pauses cleanly without 60s background poll chatter:
   - **`Healthy`**: Normal high-speed mode; both quick and deep scans as well as background PDF downloads run automatically.
   - **`Slow`**: Heavy tasks (**Deep** multi-page scans, upfront PDF downloads, and the background document queue) are automatically held until connectivity recovers to protect data integrity. Lightweight **Quick Scans** (**Scan now** / single-portal refreshes) still run serially with extended timeouts, and all local browsing/editing/searching continues unaffected. Deferred deep scans and document jobs resume automatically once connectivity returns to **Healthy**.
   - **`Offline`**: All network scans and document downloads pause cleanly without corrupting portal health or partial files; local Inbox/Pipeline review, search, notes, and backups remain available.
   - Click **Recheck** next to the indicator in Activity (or **Recheck Network** in the tray menu) to probe connectivity immediately after switching networks.

---

### 4. Reviewing the Inbox & Provenance Badges

The **Inbox** holds newly discovered opportunities that matched your domain keywords:

- **Reading a row**: the title comes first, with the time left on the right (**red** with an alarm icon when it closes within 24 hours, **amber** with a clock within 3 days). The second line shows the organisation, portal and domain tracks, then any status chips, the match score as a short bar with its percentage, and icons for documents, amendments and bookmarks. A dot before the title marks a tender you have not opened yet. The time left updates by itself; very long lists (over 200 tenders) draw only the rows near where you are scrolled, so they stay quick, and j/k still moves through every tender.
- **Deadline Provenance Badges**: Below the closing date, a badge shows where the deadline came from (`Verified from corrigendum`, `Verified from tender document`, `Portal listing date`, `No deadline · Portal HTML only`, or `Fetching documents in the background…`).
- **Operator Review Banner (`Review: ...`)**: Tenders flagged because a corrigendum or re-scan moved the deadline earlier, cancelled the notice, or suggested an uncertain past deadline appear at the top of the list with a red **Review** chip:
  - Click **Confirm** to clear the review flag and keep the tender.
  - Click **Pass** in the action bar to move it to Passed; cancelled notices also offer **Pass as cancelled** in the banner.
- **Automatic Document Fetching & Live Processing Status**:
  - **Live Sidebar Queue Card**: Whenever documents are processing or queued (including unmatched background listings awaiting scope extraction), the sidebar Activity popover shows exact live counts for **Active now** (tenders & files currently processing), **Inbox queue** (files & tenders), and **Scope queue** (files & listings).
  - **Per-Tender Processing Status**: Each tender card and detail panel (`Saved documents` & `Summary`) explicitly distinguishes **Actively processing**, **Queued in background (`N` file(s))**, **Processed (`N` saved)**, **Download failed (`Retry docs`)**, and **Portal listing only (no files provided)** so you never confuse a queued/processing tender with an empty portal notice.
  - **Immediate Post-Scan Download**: As soon as a portal scan finishes (and 4 seconds after app startup), the background worker immediately downloads bidding documents and notices automatically—prioritizing starred/tracked tenders first, then Inbox tenders closing soonest, ahead of unmatched background listings—and pushes live progress to the sidebar (`Downloading Inbox docs (N left)`).
  - **Instant Auto-Fetch on Open**: If you click into an open tender whose documents have not yet been reached by the background queue (`0` saved documents), Tender Tracker automatically pulls its stored attachment links or detail page (`epms_ppra`, `fde`, `punjab_eproc`) right away and lists them under **Saved documents** with **Preview** / **Download** buttons—no need to open the portal in a browser to download files manually. Each row shows the name (two lines, hover for the full name), its type and file size; a type chip that only repeats the name (for example `NOTICE`) is hidden, and on a narrow side column the buttons move onto their own line. Images also show a small thumbnail.
  - **Reading a document**: **Preview** (or clicking the document's name; Ctrl+click still opens a new tab) opens a large viewer over the app. PDF pages fit the viewer's width; use **−** / **+** (or the `-` / `+` keys) to zoom and **Fit width** (or `0`) to go back, type a page number or use the up / down arrows to jump between pages, and the left / right arrows in the header to move to the tender's next document. **Open in new tab** and **Download** are in the header; Escape or × closes the viewer. If a PDF cannot be read, the viewer shows it in the browser's own PDF viewer instead. Files that cannot be previewed (for example Word or Excel) only offer **Download**.
  - **Clean Document Naming**: Saved and downloaded files automatically use a standardized, human-readable filename format (`{PORTAL}_{Ref_or_Title}_{DocType}-{N}.{ext}`, e.g. `PPPRA_PEIMA-North-Zone_Bidding-Document-1.pdf`, `..._Corrigendum-1.pdf`), inferred from portal URLs and PDF headings (`Bidding-Document`, `Corrigendum`, `Tender-Notice`, `RFP`, `BOQ`, `TOR`, `Drawings`, `Clarification`).
  - **Manual Refresh / Retry**: Open **More** in the detail action bar and choose **Fetch documents** to force a live re-check of the portal page at any time, or **Retry document fetch** if any download previously failed (the header then shows "Some documents failed: retry from More").
- **Filtering**: Use the FTS5-powered search bar (matches titles, agencies, references, and extracted PDF/DOCX text) and the single filter row under the Inbox title:
  - **Portal** dropdown: every portal with its tender count and unread badge, with a **Find portal** box.
  - **Domain** dropdown: one domain track at a time, or **All domains**.
  - Toggles: **Closing ≤48h**, **Watching**, **Unread**, **Bookmarked** and **Amended** (each shows as pressed while on).
  - Each active portal, domain, closing-date or search filter shows as a chip with an **×** to remove it; **Clear all** removes every filter.
  - **Sort:** popover: sort by closing soonest, best match or newest, **Show closed tenders**, and **Manage keywords →**.
- **Filtered out**: The **Filtered out** button in the Inbox title row shows how many scanned tenders your keywords kept out of the Inbox, and how many of those had one of your wanted words but were stopped by an ignore word ("N to check"). Click it to see each one with its title, buyer, portal, closing date and the reason. Tenders flagged **Worth a look** come first, then wanted-word ones. Once a day the app checks new titles on this list against your groups (one small Gemini call on titles only, or a similarity score without a key) and flags the ones that look like a fit. Search by title, buyer or reference, pick a portal, or show only **Had a wanted word** or **Worth a look**. The **Today** page shows how many tenders were filtered out today and how many are worth a look. **Bring back** moves a tender into the Inbox, fetches its documents, and it is never filtered out again; **Open on portal** shows the original notice. When you change a keyword group, open tenders on this list that now match return to the Inbox by themselves. A tender stays on the list until 7 days after it closes (90 days if it has no closing date).
- **Closing dates strip**: The **Closing in 15 days: N** button at the right of the filter row expands a 15-day strip (one cell per day with a count and red / amber / blue dots for closing within 24h / 3 days / later). Click a day to show only tenders closing then; click again or remove its chip to clear. The strip is collapsed by default and the app remembers whether you left it open.
- **Large screens**: At 1920px wide and above the Inbox uses three columns: the tender list (420–640px), the tender detail (up to 900px for comfortable reading), and a right column with **Documents** and **Notes**. Below 1920px the list and detail sit side by side as before. Pipeline columns stop growing at about 420px, and Portals, Keywords, Firm Vault and Settings pages widen at 1920px and above.
- **Keyboard shortcuts**: Press **?** or click the **?** button next to **Add tender** to see them: **J/K** or arrows to move, **T** track, **P** pass, **B** bookmark, **O** open on portal, **/** search. Portal health ("N of M sources checked") is on **Today** and **Portals**, not in the Inbox title.
- **Command palette (Ctrl+K)**: On any screen press **Ctrl+K** (**Cmd+K** on a Mac) to open a search box of commands: go to a section, **Scan now** or **Deep scan**, switch the theme or display size, or type at least two letters of a tender title or reference to find and open it. A tender you pick opens in a panel on top of the current screen, whatever its stage (even a Passed or long-closed one); **Show in Inbox** / **Show in Pipeline** in that panel takes you to its own screen. Use the arrow keys and **Enter**, or click; **Esc** or **Ctrl+K** again closes it.
- **Keyboard and screen readers**: the first **Tab** on any page shows **Skip to main content**, which jumps past the sidebar. Screen readers hear the Inbox as a list of tenders, with _Unread_ before tenders you have not opened and the open tender marked as current.
- **Go / No-Go Bid Brief**: Open the collapsible **Bid Brief** card inside the tender detail panel to inspect bid security, tender fee, required registrations/experience, bid method, and deliverables extracted from EPMS detail pages or tender PDFs (`BID-1`).
- **Agency History** (Upgrade 5.2): on the **Overview** tab, expand **Agency history** to see how many earlier tenders the same procuring agency has posted (names are matched loosely, so "HEC" variants group together), how often they carried a corrigendum, the agency's usual time from publication to closing, and your own results with it (Won, Lost, Submitted, Under review, Passed). Click a prior tender to open it in a panel on top (it works for Passed and long-closed tenders too, and links inside that panel open in the same panel). The card stays open for the next tender once you expand it; while collapsed it makes no request.
- **Track this bid**: Moves the tender out of the Inbox and into your active **Pipeline** under `Under Review`. With OneDrive bid folders on, it also makes a folder for the bid (see Settings & data → OneDrive folders).
- **Pass**: Archives the notice if it is not commercially viable (with an instant **Undo** toast).
- **Star (Bookmark)**: Pins high-priority opportunities so you never lose sight of them (bookmarked tenders are never auto-expired).
- **Refresh from Portal**: Choose **More → Refresh info** in the detail view to re-crawl the live portal page in real-time and regenerate the AI summary.
- **Detail action bar**: The title and actions stay at the top of the detail pane while you scroll. The main row holds **Track this bid**, **Watch for Extension** and **Pass** (in the Pipeline: the stage buttons and **Pass**), plus icon buttons for **Bookmark** and **Open on portal** (hover for the name and shortcut), and for tracked bids **Open folder** (opens its OneDrive folder in File Explorer; bids tracked before the feature show **Make folder**). **More** opens a menu (arrow keys to move, Escape to close) with **Fetch documents**, **Retry document fetch** (only after a failed download), **Refresh info**, **Copy summary**, **Add to calendar (.ics)** and **Delete tender**.
- **Inline Editing**: Click **"Edit details"** to update title, reference number, deadline, budget, or scope directly in the app.

---

### 5. Adding Manual Tenders & Uploading Documents

For newspaper clippings, direct WhatsApp leads, or PDF tenders from external sources:

1. In the Inbox, click **Add tender**. Choose **Upload notice** or **Paste URL**.
2. **Auto-Fill from File / Clipping**:
   - Under **Upload notice**, pick a JPEG, PNG, or PDF and click **Extract with AI**. Under **Paste URL**, paste the notice link and click **Fetch & Extract**.
   - The AI reads the document or page, extracting title, procuring organization, reference number, deadline, estimated value, and scope.
3. Review and adjust any pre-filled fields.
4. Click **Create tender**. The tender is immediately tracked in your Inbox and the uploaded document is cached in `./data/dossiers/`.

---

### 6. Working the Pipeline (Board & Gantt)

Switch to the **Pipeline** tab to manage active pursuits:

- **Kanban Board**: Drag or click tenders to advance through the stages:
  `Under Review` $\rightarrow$ `Preparing Bid` $\rightarrow$ `Submitted` $\rightarrow$ `Won` or `Lost`. Won and Lost bids share the **Outcome** column. **Moving cards:** drag a card to another column (drop on _Won_ or _Lost_ inside Outcome, or on **Passed and archived** to pass), use the arrow menu (**Move to…**) on each card, or focus a card and press **Alt+Right** / **Alt+Left** to move it one stage. Every move shows a notification with **Undo**; Lost and Pass ask you to confirm first. Empty columns read _Drop a tender here_. Choose **Lost** when you submitted a bid that went to someone else (you are asked to confirm); choose **Pass** only for tenders you decided not to bid on. **Win Rate** is won bids divided by won plus lost bids, and shows a dash until a result is recorded.
- **Bid value cards** (Upgrade 4.2): **Active pipeline value** (Under Review + Preparing Bid + Submitted), **Submitted value** and **Won value**, in PKR parsed from each tender's estimated value (`PKR`, `Rs.`, `Million`, `Crore`, `Lac`, `Billion`, `USD`). A line such as _4 of 5 bids valued_ shows how many estimates could be read; ranges and unclear values are left out rather than guessed. USD estimates are converted at the rate in **Settings → Alerts & export → Bid value currency** (default 278) and marked _approx._
- **Deadline Progress Bars**: Visual indicator of time remaining before the bid closing deadline. Turns into a red danger bar within 24 hours of closing.
- **Gantt View**: Switch between **Board** and **Gantt** tabs to view submission deadlines (diamonds) and expected award result milestones (bars) over a 5-, 8- or 12-week timeline (choose **5w / 8w / 12w** in the header). Click the calendar icon at the end of a row to set the expected result date without opening the tender.
- **Tender Slide-over**: Click any card to open the detail panel:
  - Add private notes (pricing notes, team reminders).
  - Set **Result Expected Date**.
  - Preview attached PDFs and notice images directly inline or download them.

---

### 7. Managing Firm Vault, Portals, Keywords & Settings

Use the grouped left sidebar (**Pursuit**: _Today_, _Inbox_, _Pipeline_, _Firm Vault_; **Watchdog**: _Portals_, _Keywords_; **System**: _Settings & data_):

1. **Firm Vault**:
   - Register your operating company and JV partners (including NTN, SECP, PEC/PSEB registrations, logos, and letterheads), batch-upload past proposals/CVs/work orders/certificates for RAG indexing, click **Extract cards** to generate typed unverified Knowledge Cards, verify cards to activate them for Gap Analysis, and use **Promote to Vault** on `Submitted` / `Won` bids in Proposal Studio to capture winning methodologies cleanly. Maintaining valid expiry dates surfaces 30-day warnings directly on the **Firm Vault** sidebar item. With no company yet, the Vault shows three steps (add your company, upload documents, verify facts) and an **Add company** button. Adding or editing a company, uploading documents and adding a card each open a dialog. Each card shows an expiry chip: _Expired …_ (red), _Expires in N days_ (amber, 30 days or less) or _Valid until …_.
   - **Auto-filled prescribed forms** (Upgrade 5.1): when you generate Pack 3 (Technical) or Pack 4 (Declarations) in Proposal Studio, every RFP form you left on **Include** that matches a standard format is added as a pre-filled Word table — `TECH-1` firm profile (lead and JV columns from the company profiles), `TECH-2` similar experience (project credentials), `TECH-5` / `TECH-6` team and CVs (personnel CVs) in Pack 3, and `FIN-1`, affidavits, undertakings and other declarations (statutory proofs, with reference numbers and expiry) in Pack 4. Only **verified**, unexpired cards of the bid team are used; every missing value appears as a yellow, bold `[ACTION REQUIRED: <field>]` cell so you can find it in Word. Set a form to **Skip** to leave its table out. Regenerating never overwrites your `-WORKING.docx`.
   - **Potential duplicate cards** (Upgrade 4.4): when several documents produce the same project credential or CV, an amber banner above **Verified facts** shows each pair side by side (primary kept, duplicate removed). **Merge into Primary** fills the primary card's empty fields from the duplicate, keeps the later expiry date, leaves the primary's verified status unchanged, and deletes the duplicate. Cards from different companies are never merged.
2. **Keywords**:
   - Add new domain tracks or customize positive and negative match terms (or jump directly from the Inbox **Sort:** popover via **Manage keywords →**). Each domain shows its first 12 words; **Show all (N)** expands the rest. The search box finds domains by name or by any word. In the edit dialog, type a word and press **Enter** or a comma to add it, paste a comma-separated list to add many at once, and use **×** (or Backspace in an empty box) to remove one.
   - **Group rules**: wanted words are looked for in the title, description and reference, and in the documents only when the listing itself says nothing about the work ("Tender Notice", "General Works"); never in the buyer's name, and never right after "non-" ("non-consultancy services"). **Buyers** lists organisations whose tenders the group always wants (checked against the buyer's name only). **Only together with** makes the group match only when one of those words is also present in the title, description, reference or buyer name, not in the documents (for example civil works only for schools, colleges and universities). Ignore words are checked in the title only, as exact phrases. **Always keep (starred words)** beat every ignore word. Tick **Also use the common ignore list** to apply the shared list you edit with the **Common ignore list** button. Common spellings match automatically (upgradation, maintainance, const., rehab, M & R), and the dialog shows which ones a word covers; plain phrases match in any word order.
   - **Preview, history and undo**: before a save, delete or on/off switch that would move tenders, a dialog shows how many leave the Inbox and how many come back; **Save changes** applies it, **Go back** keeps editing. Every change shows an **Undo** toast, and **Recent changes** lists the last 20 with an **Undo** button each. Saving a group no longer switches it on; use the **Switch on** / **Switch off** button on its row (a switched-off group says so next to its name).
   - **Warnings**: the page warns when a group has matched nothing new in 14 days, when one word brings in more than half of a large unreviewed Inbox, and when filtered-out tenders had a wanted word stopped by an ignore word.
   - Example: Add `inverter` or `photovoltaic` to _Solar & Clean Energy_; add `cleaning` or `janitorial` to the Ignore list.
   - **AI suggestions (Gemini)**: in **Add domain**, **Start from a sentence** lets you describe what you want in plain English and click **Draft domain** for a suggested name, positive keywords and ignore words (approve chips one by one or click **Add all suggested**). In the domain dialog, **Suggest words** asks Gemini for missing synonyms, abbreviations, spellings and tender phrasing; **Catch missed tenders** (saved domains only) finds words from tenders in this domain that were caught only by AI meaning rather than an exact keyword; and **Suggest ignore words** (saved domains only) looks at the tenders in this domain you marked **Passed** and proposes words that set them apart. Each suggestion shows how many tenders it would match, counted on your computer; an ignore word that would also hide other tenders in the domain is shown in amber with "also hides N". Hover a word to see why it was suggested, click it to add it, then **Save**. Nothing is added or saved on its own, and tender matching itself never uses AI.
   - Suggestions need the Gemini API key in **Settings → AI**. The **Keyword suggestions** block there turns them on or off and sets the daily limit (default 30). Each click is one small call to the cheapest Gemini Flash-Lite model; asking again with the same words reuses the saved answer for 30 days at no cost. Only the domain name, your words and public tender titles are sent. On Gemini's free tier Google may use them to improve its products.
   - **Organization Watchlist (`track-priority-orgs`)**: Tracks priority education, PPP, and TVET bodies (such as `PEF`, `PEIMA`, `SEF`, `PSDF`, `NAVTTC`, `TEVTA`s, `KPITB`, `BEF`, `NCHD`, `FDE`, `MOFEPT`, `Ignite`, `PSEB`, `HEC`) across all statutory portals while pairing strict negative exclusions for supply, civil works, solar, gas, uniforms, vehicles, and catering.
3. **Portals**:
   - Check the operational health, clickable website URL, and last scan yields of all active portals (any offline or HITL-blocked portals surface a warning badge directly on **Portals** in the sidebar). Portals are grouped by category; use the **All / Needs attention / Working** tabs (each with a count) and the search box (name, category or web address) to narrow the list. Problems are explained in plain words, for example _Couldn't reach the website_ or _The page loaded but no tenders were found_; hover the line to see the technical code and message.
   - **Self-Healing Recovery**: If a portal moves its tenders sub-page or changes its HTML layout, the scraper automatically runs the 5-step discovery process during the scan and updates the portal URL.
   - **Explicit Diagnostics**: If a portal cannot be reached even after self-healing, the exact failure reason (`Reason: <error>`) is displayed in red below its URL.
   - **Streamlined Adding & Editing**: Click **"Add portal"** or **"Edit"** on any portal to configure its **Portal name** and **Website address** (bare domains such as `irrigation.punjab.gov.pk/tenders` automatically normalize to `https://`, and validation errors are shown inline without closing the dialog). Built-in canonical portals include **"Reset to default URL"**, and renaming a portal immediately updates its display label across Inbox filter pills and tender cards.
   - **Clean Portal Deletion**: When deleting a portal, you can optionally check **"Also remove unreviewed inbox tenders from this portal"** to clean up its unreviewed Inbox listings while preserving bookmarked tenders and active Pipeline bids.
   - **Portal Login**: Enter your login credentials for **Tender Services Pakistan** (`https://tenderservice.pk/permits/login.php`).
4. **Settings & data** (six sections: tabs along the top on smaller windows, a list on the left from 1280px wide; at 1920px wide and above the cards in a section sit two to a row; a dot next to a section and a line above it say when it has unsaved changes):
   - **Appearance**: Display size (Compact, Default, Large).
   - **AI & quotas**: Configure Text AI (`DeepSeek`, native `Anthropic Claude`, or any `OpenRouter`/OpenAI-compatible endpoint via **Provider Preset**) and Vision OCR (`Gemini`), toggle offline `local_ocr` fallback (`local_ocr_enabled`), view daily call usage, and set upfront scan time budget, max file size, and Vision/AI-text caps.
   - **Alerts & export**: Configure the opt-in daily closing digest (sent once per Pakistan calendar day, at the first scheduler check that has something to report) over **Webhook** (`digest_enabled`, `digest_webhook_url`, `digest_within_hours` default 48h) and/or **Email (SMTP)** (`digest_smtp_*` host, port `587` STARTTLS / `465` SSL, credentials, sender, and recipients), trigger **Send test digest**, and export bids (All, Inbox, or Pipeline) to Excel-compatible UTF-8 BOM CSV.
   - **OneDrive folders**: Turn on **Make a OneDrive folder for every tracked bid** and check the **Opportunities folder** (default `OneDrive\DNK Work\Opportunities`) and **New folders go in** (default `To Be Decided`). Tracking a bid makes a folder named like `Supply of IT Equipment (KPITB-123)` (at most 50 characters) with the documents in `01 Tender Documents` and a `Portal page.url` shortcut; corrigenda and new uploads are copied in within about two minutes, never overwriting a file. Move or rename folders freely within the Opportunities folder (for example to `Planned`): a hidden `.tender-tracker.json` file lets the app find them. **Pass** at any stage, or moving a bid back to the Inbox, sends the whole folder, your own files included, to the Recycle Bin and adds a line to `.tender-tracker-log.txt` in the Opportunities folder; **Won** and **Lost** leave it alone. If a file in the folder is open, the folder stays, the bid shows a warning, and the app retries. The app never touches your `tender.md` files or the Excel tracker. **Check folders now** runs the check at once.
   - **Storage & logs**: Every tender the app removes is listed with its title, portal, deadline and reason in `data/logs/removed-tenders.log` (open it in Notepad); a tender you have opened, bookmarked, noted or tracked is never removed for matching no keyword group. Create database backups (`data/backups/`), restore a full `_bundle.zip` backup with **Restore** (type `RESTORE` to confirm; a `pre_restore` safety copy is saved first, then click **Reload now**; any other open tab or the desktop window shows a _Data restored from a backup_ notice with **Reload**), inspect failed document downloads (`Failed document downloads`) with one-click **Retry** / **Dismiss**, inspect/download the last 3 session logs, delete cached documents for passed tenders, run disk-to-DB file reconciliation (`Reconcile files on disk`), and configure automated background retention cleanup.
   - **Danger zone** (last, set apart): **Clear Inbox** (removes unbookmarked `New Opportunity` and `Passed` tenders while preserving active pipeline bids and starred bookmarks) and **Erase all data** (type `CLEAR` to confirm).

---

### 8. Interface Feedback & Display

- **Notifications (toasts)**: Results of background actions appear as small notifications in the bottom-right corner. Successes (e.g. _Domain added_) close after about 5 seconds; failures (e.g. _Couldn't update the bookmark_, _Couldn't start the scan_, _Couldn't refresh data_) stay for about 8 seconds and are read out immediately by screen readers. Hover or focus a notification to keep it open, or close it with its **×** button. Repeated failures of the same kind (for example while the server is unreachable) update a single notification instead of stacking.
- **Dialog errors stay in the dialog**: If saving or deleting a domain on the **Keywords** page fails, the dialog stays open and shows the reason inline so nothing you typed is lost.
- **Loading and error states**: While the Inbox or Pipeline loads for the first time you see grey placeholder rows instead of the "Your Inbox is clear" message. If that first load fails, the screen says so (_Couldn't load your Inbox_ / _Couldn't load your Pipeline_) with the reason and a **Retry** button. "Your Inbox is clear" only appears after a successful load that really returned nothing. Later automatic refreshes (after scans or document downloads) keep the current list on screen and report any failure as a notification.
- **Bulk actions ask first**: **Delete now** (on the "closed tender(s) hidden" bar) and **Archive expired (N)** (Inbox toolbar) open a confirmation showing how many tenders are affected and what happens. Delete permanently removes the hidden closed tenders and their saved documents and cannot be undone; Archive moves expired tenders to **Passed** (reopen them from Pipeline → _Passed and archived_). Afterwards a notification summarises the result, including how many failed if some could not be changed.
- **Theme on start-up**: the saved theme (and display size) is applied before the page first draws, so with Dark (or System on a dark computer) the window never flashes white while it loads.
- **Display size**: **Settings & data → Appearance → Display size** offers **Compact** (13px body text, more rows on screen), **Default** (14px, the standard look) and **Large** (16px, easier to read). All text, spacing and controls scale together; the smallest labels never go below 11px. The choice is saved in this browser and applied as soon as the app opens. Compact also tightens Inbox rows: one-line titles, less padding and no estimated value in the list (it stays in the detail). In every size an Inbox row is the title (up to two lines in Default and Large) and one line with the deadline, match score, organisation, portal and domains.
- **Fit-to-window Inbox**: On wide screens (1024px and up) the Inbox fills the window exactly: the alerts and toolbars take their natural height and the tender list and detail panes use all the remaining space, each with its own scrollbar. The window itself no longer scrolls, so the verification banner can never push the panes off the bottom. If the window is very short the panes keep a minimum height and the page area scrolls instead. Settings, Portals, Keywords, Firm Vault and the Pipeline scroll normally.
