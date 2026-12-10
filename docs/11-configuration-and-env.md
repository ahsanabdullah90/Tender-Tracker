# 11. Configuration & Environment Reference

## Runtime Requirement

- **Node.js**: **v22+ (LTS)** (matches `.github/workflows/ci.yml` `node-version: 22`; native SQLite binding `better-sqlite3` targets the active Node ABI).

## Environment Variables

Tender Tracker supports the following environment variables (defined in `.env` or set in the operating system shell):

| Variable                                                                                  | Type                        | Default          | Description                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------- | --------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                                                                                    | `number`                    | `3000`           | Port on which the Express web server listens.                                                                                                                                                                                                                                                                                                                                                                                 |
| `HOST`                                                                                    | `string`                    | `127.0.0.1`      | Network interface to bind. Defaults strictly to loopback for security.                                                                                                                                                                                                                                                                                                                                                        |
| `TT_SECRET_KEY`                                                                           | `string` (base64, 32 bytes) | _(empty)_        | Overrides the at-rest master key in `data/secret.key` (`SEC-8`). Normally left empty: on first use the app generates a random key and wraps it with Windows DPAPI for the current user. The test setup sets a fixed value so suites never call DPAPI. If you move the database to another Windows account or PC, the sealed secrets cannot be opened there; the app then treats them as not configured and you re-enter them. |
| `TT_ALLOWED_HOSTS`                                                                        | `string` (comma list)       | _(empty)_        | Extra `Host` header names accepted by `localOriginGuard` (`SEC-6`) besides `localhost`, `127.0.0.1` and `[::1]`. Leave empty unless you deliberately expose the console under another name; requests addressed to any other host get `403 FORBIDDEN`.                                                                                                                                                                         |
| `TENDER_DATA_DIR`                                                                         | `string`                    | `<repo>/data`    | Directory where SQLite database, backups, dossiers, and sessions reside. Set to `data-sample` for demo data.                                                                                                                                                                                                                                                                                                                  |
| `GEMINI_API_KEY`                                                                          | `string`                    | `""`             | Google Gemini API key fallback. Can also be set in the UI under **Settings & data → AI Tools** (persisted sealed in SQLite `app_settings`).                                                                                                                                                                                                                                                                                   |
| `ANTHROPIC_API_KEY`                                                                       | `string`                    | `""`             | Fallback for the Anthropic Claude connection key when none is saved in the UI (`anthropic_api_key`).                                                                                                                                                                                                                                                                                                                          |
| `DEEPSEEK_API_KEY`                                                                        | `string`                    | `""`             | Fallback for the DeepSeek connection key when none is saved in the UI (`deepseek_api_key`).                                                                                                                                                                                                                                                                                                                                   |
| `DEEPSEEK_BASE_URL`                                                                       | `string`                    | _(unset)_        | Retired: the DeepSeek connection always uses `https://api.deepseek.com/v1`. If it is still set to another address, `DEEPSEEK_API_KEY` is ignored so that key is never sent to DeepSeek; save it in the **OpenRouter / other OpenAI-compatible** card instead.                                                                                                                                                                 |
| `DEEPSEEK_MODEL`                                                                          | `string`                    | `deepseek-flash` | DeepSeek connection model fallback.                                                                                                                                                                                                                                                                                                                                                                                           |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_TO` | `string`                    | _(empty)_        | Fallbacks for the daily digest email channel when the matching `digest_smtp_*` setting is not saved in the UI.                                                                                                                                                                                                                                                                                                                |
| `TENDER_SHUTDOWN_TOKEN`                                                                   | `string`                    | `""`             | Optional per-session secret injected by the desktop tray host to authorize `POST /api/system/shutdown`. When unset, the shutdown endpoint stays disabled (`403`).                                                                                                                                                                                                                                                             |
| `NODE_ENV`                                                                                | `string`                    | `development`    | Runtime mode (`development`, `production`, `test`).                                                                                                                                                                                                                                                                                                                                                                           |
| `DISABLE_HMR`                                                                             | `string`                    | _(unset)_        | Development only: set to `true` to turn off Vite hot module reload (`vite.config.ts`).                                                                                                                                                                                                                                                                                                                                        |
| `OneDrive`, `OneDriveConsumer`, `OneDriveCommercial`                                      | `string`                    | set by Windows   | Read only to suggest the default OneDrive bid folder root (`%OneDrive%\DNK Work\Opportunities`). Not set by the operator; the test setup clears them so suites never touch a real OneDrive.                                                                                                                                                                                                                                   |

---

## Application Settings (SQLite `app_settings`)

In addition to environment variables, system-level budgets and operational flags are stored in SQLite and manageable through the UI (**Settings & data**: Appearance, AI Tools, Alerts & export, Storage & logs, Danger zone):

| Setting Key | Default | Description |
|---|---|---|
| `gemini_api_key` | `""` | Google AI Studio API key for multimodal document OCR and text cross-checks (stored sealed, `SEC-8`). |
| `gemini_model` | `""` | Preferred Gemini model; blank tries the fastest model first. |
| `deepseek_api_key`, `deepseek_model` | `""`, `deepseek-flash` | DeepSeek connection (always `https://api.deepseek.com/v1`). The key is stored sealed and falls back to `DEEPSEEK_API_KEY`. |
| `anthropic_api_key`, `anthropic_model`, `anthropic_workspace_id` | `""`, `claude-sonnet-5-5`, `""` | Anthropic Claude connection (sealed key, always `https://api.anthropic.com/v1`); the key falls back to `ANTHROPIC_API_KEY`. The optional workspace ID is sent as `anthropic-workspace-id`, which keys not scoped to a workspace need. |
| `openai_compat_api_key`, `openai_compat_base_url`, `openai_compat_model` | `""`, `""`, `""` | OpenRouter / other OpenAI-compatible connection (sealed key); no key is used until a base URL is saved. |
| `text_ai_tool_models` | `{}` | JSON map of per-feature `enabled` on/off toggles plus model, fallback, protocol and engine (`auto`, `deepseek`, `claude`, `gemini`, `openai_compat`) across all 11 AI features (`aiConfigRepo.ts`). The retired `deepseek_base_url` and `text_ai_fallback_model` are moved and deleted on startup (`docs/03`). |
| `local_ocr_enabled` | `'true'` | Enables/disables offline `tesseract.js` + `@napi-rs/canvas` OCR fallback (`localOcrService.ts`) when Gemini Vision is unconfigured or over budget. |
| `ingest_upfront_time_budget_sec` | `300` | Maximum seconds allowed for upfront document fetching during a portal crawl. |
| `ingest_max_file_mb` | `25` | Maximum allowable document download size in megabytes. |
| `ingest_vision_calls_per_scan` | `20` | Maximum Gemini Vision OCR calls permitted within a single scan run. |
| `ingest_vision_calls_per_day` | `100` | Daily cap on Gemini Vision OCR calls across all scans and background workers. |
| `ingest_ai_text_calls_per_day` | `150` | Daily cap on Gemini text cross-check calls (`C3`). |
| `bid_folders_enabled`, `bid_folders_root` | `false`, `%OneDrive%\DNK Work\Opportunities` | OneDrive bid folders (**Settings & data → OneDrive folders**): a tracked bid gets a folder in the stage folder matching its stage (the app never creates stage folders); only the operator's own Pass or Delete sends it to the Recycle Bin. The other `bid_folders_*` keys are internal state, listed in `docs/03`. |
| `ai_keyword_assist_enabled` | `'true'` | Shows AI **Suggest words** / **Suggest ignore words** in the Keywords tab (needs a connected AI). Settings & data → AI Tools → Keyword suggestions. |
| `ai_keyword_calls_per_day` | `30` | Daily cap on keyword-suggestion calls (`0..500`); each call also counts against `ingest_ai_text_calls_per_day`. Cached replies (`ai_keyword_cache:<hash>`, 30 days) cost nothing. |
| `ai_keyword_calls_YYYY-MM-DD` | `0` | Daily PKT counter for keyword-assistant calls; pruned after 7 days by `pruneOldDailyVisionCounters(7)`. |
| `common_ignore_keywords` | `'[]'` | Shared ignore list for groups that tick **Also use the common ignore list**; edited from **Common ignore list** on the Keywords page (`trackRulesRepo.ts`). |
| `ai_fit_profile` | built-in text | The firm's line of work, sent to the AI by the tender fit check (`MATCH-10`); edited on the **Tender fit check** card. Clearing it restores the built-in text. Never put private details in it. |
| `ai_fit_monthly_cap_usd` | `3` | Monthly budget of the fit check (`0`-`100` US dollars), separate from the daily AI text call limit; `0` pauses it. |
| `ai_fit_last_run` | unset | JSON summary of the last run, shown on the card. |
| `domain_tracks_user_cleared` | `""` (`'1'` when cleared) | Set when all tracks are manually deleted so restarts do not re-seed defaults (`tracksRepo.ts`, `seeders.ts`). |
| `last_retention_run` | `null` | ISO timestamp of the most recent automated retention sweep (`retention.ts`). |
| `retention_auto_clean` | `'true'` | Enables/disables automated retention sweeps. |
| `retention_grace_days` | `2` | Days (`1..365`) after closing date before unreviewed New Opportunities are auto-expired. |
| `retention_passed_days` | `10` | Days (`1..365`) after being marked Passed before non-pipeline tenders are auto-retired. |
| `digest_enabled` | `'false'` | Enables/disables opt-in daily closing digest webhook delivery (`maybeDispatchDailyDigest`). |
| `digest_webhook_url` | `""` | Webhook endpoint URL for the daily digest (validated via `urlSafety.ts`, `SEC-5`). |
| `digest_within_hours` | `48` | Lookahead window in hours for urgent closing alerts (`getAlertsDigest`). |
| `last_digest_sent_at` | `null` | PKT calendar date (`YYYY-MM-DD`) when the last daily digest succeeded. |
| `digest_smtp_enabled` | `'false'` | Enables/disables opt-in daily closing digest email delivery over SMTP (`smtpDigest.ts`). |
| `digest_smtp_host` | `""` | Public SMTP server hostname (also supports `SMTP_HOST` env fallback; SSRF-validated via `urlSafety.ts`, `SEC-5`). |
| `digest_smtp_port` | `587` | SMTP server port (`1..65535`; also supports `SMTP_PORT` env fallback). |
| `digest_smtp_secure` | `'false'` | `true` for implicit TLS (port `465`), `false` for STARTTLS negotiation (port `587`; supports `SMTP_SECURE`). |
| `digest_smtp_user` | `""` | Optional SMTP authentication username (`SMTP_USER` env fallback). |
| `digest_smtp_pass` | `""` | Optional SMTP password/app-password (`SMTP_PASS` env fallback; masked as `hasPassword` in API responses, `SEC-4`). |
| `digest_smtp_from` | `""` | Sender email address (`SMTP_FROM` or username fallback). |
| `digest_smtp_to` | `""` | Comma-separated recipient email addresses (`SMTP_TO` env fallback). |
| `usd_to_pkr_rate` | `278` | USD→PKR rate (`1..10000`) for valuing USD bids in Pipeline Analytics; set in **Settings → Alerts & export → Bid value currency** (Upgrade 4.2). |
| `toast_alerts_enabled` | `'true'` | Enables/disables Windows tray toast alerts from `scripts/tray-app.ps1` (Upgrade 4.3). |
| `toast_min_match_score` | `80` | Minimum `match_score` (`50..100`) for a new tender to trigger a tray toast (Upgrade 4.3). |
| `last_full_scan_at` | `null` | ISO timestamp of the last complete scan across all portals (`F5`). |
| `last_deep_scan_at` | `null` | ISO timestamp of the last completed `deep` multi-page scan (`scheduler.ts`). |
| `gemini_paid_tier` | `false` | `true` prices Gemini calls at paid Flash-Lite rates in AI usage costs; otherwise Gemini counts as free tier ($0). No UI control yet. |

---

## Directory Structure

```
C:\Tender_Tracker/
  data/                     # Production data (NEVER touched by tests)
    tender_tracker.db       # Primary SQLite database
    tender_tracker.db-wal   # Write-Ahead Log buffer
    tender_tracker.db-shm   # Shared memory index
    backups/                # Automated (15-day rolling) and manual SQLite snapshots plus *_bundle.zip archives
    dossiers/               # Cached bidding documents (PDFs, images, docs)
    firm-vault/             # Firm Vault reference documents, letterheads and logos per company
    proposals/              # Generated proposal packs, working copies and submitted snapshots
    secret.key              # DPAPI-wrapped master key for sealed secrets (SEC-8; never commit)
    logs/                   # Last 3 session execution logs, plus removed-tenders.log (every removed tender with its title)
    models/                 # Local HuggingFace MiniLM ONNX model cache
    tessdata/               # Offline Tesseract language traineddata cache
    sessions/               # Per-portal sealed login state: cookies.txt and browser-state.sealed (SEC-10)
    app-profile/            # Isolated Edge/Chrome profile for standalone desktop app window (gitignored)
  data-sample/              # Optional isolated sample data created on demand by npm run seed:sample (gitignored)
  dist/                     # Built Vite client bundle (served by Express in production)
  dist-server/              # Compiled server bundle (dist-server/server.mjs)
  public/                   # Brand logos (public/brand/: logo-square, logo-landscape, logo-mark.svg vector sidebar mark), favicons, and web app manifest (public/manifest.webmanifest)
  scripts/                  # Operational scripts (launch.cmd, tray-app.ps1, launch-desktop.vbs, seed-sample.ts, verify.ts (parallel `npm run verify` runner), probe-portals.ts, capture-portal-fixture.ts, create-desktop-shortcut.ps1, install-startup-task.ps1)
  tests/visual/screenshots/ # Resolution screenshots + summary.json from npm run test:visual (gitignored)
  src/                      # Application source code
    client/                 # React 19 UI application (App, theme, index.css, components/, ui/, utils/)
      components/           # UI screens (Today, Inbox, Pipeline, Sources, AppShell) and their submodules (app/, inbox/, pipeline/, sources/, shell/, today/)
      ui/                   # Design system primitive UI components
      utils/                # Client hooks and helpers
    shared/                 # Isomorphic TypeScript domain types (types.ts)
    server/                 # Express backend: domain/, db/, services/, scrapers/, runtime/, routes/ (imports only point down this order, GOV-9)
      domain/               # Pure rules: paths, portalList, dateParser, referenceNo, trackMatcher, tlsTransport, embeddingService, etc.
      db/                   # SQLite connection, schema migrations, and repositories/
      services/             # Domain services (deduplicator, documentExtractor, dossierManager, ocrService, localOcrService, urlSafety, networkMonitor, retention, proposalGenerator, etc.)
      scrapers/             # Modular scrapers (htmlFetcher, crawlerDeps, portalParsers, tenderAnalysis, ingestPipeline, healer, crawlerEngine, adapters/, ingest/, etc.)
      runtime/              # Runtime wiring and background work (context, scheduler, schedulerTasks, ingestWorker)
      routes/               # Modular Express domain routers (tenders, portals, tracks, scan, firmVault, proposals, system)
  tests/                    # Full Vitest suite across node & jsdom runners
  docs/                     # Comprehensive architecture and operational documentation
```

Browser-only preferences (saved in `localStorage`, never in the database): `tt_theme` (System / Light / Dark), `tt_display_size` (Compact / Default / Large; Settings & data → Appearance), `tt_section` (last opened screen), and `tt_deadline_strip_open` (`1` when the Inbox's 15-day closing-dates strip is expanded; collapsed by default), and `tt_gantt_weeks` (`5`, `8` or `12`: the Pipeline Gantt range). `sessionStorage` key `tt_hitl_banner_dismissed` remembers a dismissed human-verification banner for the browser session.

Test-only environment variables for `npm run test:visual`: `TT_VISUAL_PORT` (preview port, default `4317`) and `TT_VISUAL_CHANNEL` (`chromium` by default; `msedge` or `chrome` to use an installed browser).

---

## Startup Scripts & Desktop Tray Host

Double-clicking **`Launch Tender Tracker.lnk`**, **`start-tender-tracker.bat`**, or running **`npm run desktop`** executes the standalone Windows desktop experience:

1. Verifies dependencies exist (`node_modules/` installs on fresh clones) and builds `dist/` + `dist-server/server.mjs` (`npm run build`) if compiled bundles are missing.
2. Launches `scripts/launch-desktop.vbs` via `wscript.exe` (zero console-window flash), which starts `scripts/tray-app.ps1`.
3. `scripts/tray-app.ps1` acquires a single-instance mutex (`Local\TenderTrackerTrayHost_3000`), injects a per-session `TENDER_SHUTDOWN_TOKEN`, spawns `node dist-server/server.mjs --production` hidden (waiting up to 120 seconds for cold-boot readiness while writing startup milestones to `data/logs/tray-launch.log`), shows a Windows System Tray icon (with scan actions, status polling, log/data shortcuts, deduplicated closing alerts, per-tender high-match / 24h-deadline / new-corrigenda toasts read from the `alerts` block of `GET /api/scan/status` by `Get-ToastAlertInfo` (Upgrade 4.3), and clean `/api/system/shutdown` exit), and opens a standalone frameless `--app` window using **Microsoft Edge first** and **Google Chrome second** with an isolated `data/app-profile` directory.
4. Pass `--minimized` (used by `scripts/install-startup-task.ps1` at Windows logon) to start quietly in the tray without opening a window, or pass `--console` to `start-tender-tracker.bat` / `scripts/launch.cmd` for foreground terminal execution via `npm start`.

For active development with live TypeScript & Vite hot reloading, run **`npm run dev`** directly in PowerShell.
