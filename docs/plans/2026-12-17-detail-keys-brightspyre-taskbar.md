# Detail Change History Keys, BrightSpyre Detail Discovery & Windows Taskbar Icon (plan)

**Status:** Implemented on branch `fix/detail-keys-brightspyre-taskbar`, merged into `main` 2026-12-17.
**Date:** 2026-12-17

## Summary

| Area | Finding | Main files | Tests |
| --- | --- | --- | --- |
| Detail pane (`Change history`) | Duplicate unprefixed `key={currentTender.id}` on direct siblings caused React 19 to orphan `<section aria-label="Change history">` on tender switches from Chat / Proposal Studio | `src/client/components/inbox/Detail.tsx` | `tests/ui/detail-actions.test.tsx` |
| BrightSpyre detail discovery & Summary | Slug URLs (`/jobs/<slug>`) missed `/jobs/\d+`, blocking `uploadtor/*.pdf` downloads and full ToR text; `12,000`-char cap & hidden `#instruction` dropped submission/evaluation sections | `src/server/domain/detailDiscovery.ts`, `src/server/scrapers/adapters/brightspyreAdapter.ts`, `src/client/components/inbox/detailHelpers.ts` | `tests/scraper/brightspyre-and-tenderservice.test.ts`, `tests/ui/detail-actions.test.tsx` |
| Windows 11 taskbar icon | Edge `--app=<url>` kept Edge's default `AppUserModelID`, showing Edge's icon on the taskbar instead of Tender Tracker's | `scripts/tray-app.ps1` | `tests/unit/tray-toast.test.ts` |

---

## 1. Duplicate `Change history` sections in the Detail pane

- **Root cause:** In `src/client/components/inbox/Detail.tsx`, `TenderChangeHistory`, `TenderChatSection`, and `ProposalStudioSection` are direct siblings inside the scrollable detail body container and all shared the same unprefixed `key={currentTender.id}`. When a user opened the **Chat** or **Proposal Studio** tab and switched to another tender, React's key map during reconciliation overwrote `TenderChangeHistory` with the later sibling, leaving the old `<section aria-label="Change history">` in the DOM.
- **Fix:** Prefix each sibling's key (`history-${currentTender.id}`, `chat-${currentTender.id}`, `studio-${currentTender.id}`).
- **Test:** `tests/ui/detail-actions.test.tsx` verifies switching across three tenders while on the **Chat** tab keeps exactly one `[data-testid="tender-change-history"]` element and emits zero React duplicate-key warnings.

## 2. BrightSpyre detail-page document discovery & full ToR text

- **Root cause:**
  1. `isBrightspyreDetailDiscoveryUrl` in `src/server/domain/detailDiscovery.ts` only matched numeric `/jobs/\d+` paths, whereas BrightSpyre now uses alphanumeric slugs (`/jobs/ywnb_IGsUj5BZQwqrUaaDZGpILwr`). As a result, `DETAIL_DISCOVER` never ran, leaving `attachment_urls` and `cached_dossiers` empty and keeping only the 231-character listing snippet.
  2. `hasAutoFetchableDocuments` in `src/client/components/inbox/detailHelpers.ts` did not include BrightSpyre detail pages.
  3. `brightspyreAdapter.ts` (`enrichDetail`) capped `detailText` at `12_000` characters, omitted BrightSpyre's hidden `#instruction` (`Apply By:`) block, and did not update `fieldUpdates.description` when replacing a truncated listing snippet.
- **Fix:**
  - Export `isBrightspyreDetailDiscoveryUrl` and match both numeric IDs and alphanumeric slugs (`/jobs/[a-z0-9_-]{4,}`) while excluding non-detail subpaths (`search`, `category`, `categories`, `alert`, `alerts`, `saved`, `applied`, `post`, `create`).
  - Wire `isDetailDiscoveryUrl: isBrightspyreDetailDiscoveryUrl` on `brightspyreAdapter`, decode HTML entities in `readRdfaText`, raise the `enrichDetail` cap to `25_000` chars (`BRIGHTSPYRE_DETAIL_MAX_CHARS`), append unique `#instruction` text, and populate `fieldUpdates.description` when the stored description is missing or truncated.
  - Update `hasAutoFetchableDocuments` in `src/client/components/inbox/detailHelpers.ts` to auto-fetch BrightSpyre detail pages when `doc_fetch_status !== 'complete'`.
- **Tests:** `tests/scraper/brightspyre-and-tenderservice.test.ts` (slug & numeric URL discovery, long ToR >12k chars, `#instruction` inclusion, `fieldUpdates.description`) and `tests/ui/detail-actions.test.tsx` (`hasAutoFetchableDocuments`).

## 3. Windows 11 taskbar icon branding

- **Root cause:** `Open-StandaloneWindow` in `scripts/tray-app.ps1` launches `msedge.exe --app=<url> --user-data-dir=...`, which sets the title-bar favicon but leaves the window's Windows Shell `AppUserModelID` as Microsoft Edge's default, so Windows 11 groups it under Edge and displays the Edge icon on the taskbar.
- **Fix:** Add `Set-StandaloneWindowBranding` and `Schedule-WindowBranding` in `scripts/tray-app.ps1` using Win32 `SHGetPropertyStoreForWindow` (`System.AppUserModel.ID = TenderTracker.DesktopConsole`, `RelaunchIconResource`, `RelaunchDisplayNameResource`, `RelaunchCommand`) and `WM_SETICON` (`ICON_BIG` / `ICON_SMALL`) loaded from `public/favicon.ico`.
- **Tests:** `tests/unit/tray-toast.test.ts` verifies the branding helper hooks in `scripts/tray-app.ps1` and compiles/runs `Set-StandaloneWindowBranding` on a temporary WinForms window handle on Windows.
