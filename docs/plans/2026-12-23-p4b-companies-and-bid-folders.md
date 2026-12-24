# P-4b: own companies, JV links and the bid folder per profile

Status: proposal for the Planner (2026-12-23). Nothing is built. Follows P-4a (rules, spend, scoping) and P-4m (group names). Rules: R-1 Profile 1 behaves exactly as today, no schema change is expected.

## 1. Own companies and JV partners (Vault)

Today `companies.profile_id` is `profile-1` for own firms and NULL for JV partners, which `company_profiles` links to Profile 1 (v30/v31). Nothing reads them yet, so every profile would see every company.

Proposal:

- `listCompanies()`, `getCompanyById()`, `upsertCompany()` and `deleteCompany()` in `firmVaultRepo.ts` become profile aware, so the 14 callers (Vault, proposals, eligibility, gap analyser, personnel, bulk import, card extractor, bid checklist) need no change:
  - Own firm: `profile_id` is the active profile (NULL counts as the default profile, same convention as everywhere else). A new firm created while Profile 2 is on screen belongs to Profile 2.
  - JV partner: `profile_id` stays NULL and a row in `company_profiles` links it to the profile. `listCompanies()` returns the profile's own firms plus the partners linked to it. Linking an existing partner to a second profile is a new action in the Vault ("Also use in <profile>"); creating a partner in a profile links it to that profile only.
  - Delete: an own firm is deleted with its cards and documents (today's behaviour). A JV partner is only unlinked from the active profile; the row and its documents are deleted when the last profile unlinks it.
- Vault documents and cards follow their company, so `listKnowledgeCards`, `listKnowledgeItems` and `listChunksForRetrieval` (called with company ids) need no change; any call without company ids is scoped to the profile's companies.
- A new profile starts with no companies (nothing is copied unless the P-3 "+ Add profile" dialog later offers it).
- Tests: two profiles each with an own firm and one shared JV partner, delete/unlink rules, a card list per profile, a 404 when a profile asks for another profile's firm id.

## 2. Bid folder root per profile (OneDrive)

Today the sync keeps seven machine-local settings (`bid_folders_root`, `_enabled`, `_pending`, `_removals`, `_log_queue`, `_stages`, `_markers_cleaned`) and one `BidFolderSync` sweep over one root.

Proposal:

- Profile 1 keeps the existing keys untouched (R-1: no migration, no move). Any other profile uses the same keys with `:<profile id>` added (`bid_folders_root:profile-2` and so on), read through one helper in `bidFolderSettings.ts`. The machine-local list in `machineSecretsRepo.ts` matches the `bid_folders_` prefix so Pull and Push keep treating all of them as this PC's own.
- A profile other than Profile 1 starts with bid folders switched off and no root. It never falls back to Profile 1's Opportunities folder, so nothing is created or moved until the operator sets that profile's own root and switches it on (Sources, Bid folders panel, shown for the profile on screen).
- The sweep (`bidFolderWorker.ts`) runs once per profile that has bid folders switched on, each inside `runWithProfile`, and looks only at the tenders that profile holds (its own stage in `tender_profile_state`). One tender held by two profiles gets a folder under each root, each following its own profile's stage.
- Event hooks (`onStatusChanged`, `onTenderDeleted`) act for the profile the request was made in.
- Moving or renaming an existing folder stays an always-ask step: the code only creates folders under a profile's own root and follows the existing stage rules; it never moves a folder from one profile's root to another's.
- Bid folders run only on the operator's main PC (F-9); the other PC keeps all profile settings off as today.
- Tests: two profiles with two temporary roots, a tender held by both, a profile with no root does nothing, Profile 1's keys unchanged, the machine-local list covers the suffixed keys.

## 3. Questions for the Planner (recommendation first)

1. Profile 1 keeps the bare `bid_folders_*` keys and other profiles use `:<id>` keys. Recommended, because it leaves Profile 1 and the live OneDrive state untouched. (Alternative: move Profile 1 to suffixed keys with a one-time copy; riskier.)
2. A new profile's bid folders stay off until its own root is set, never defaulting to Profile 1's root. Recommended.
3. A tender two profiles both track gets one folder per profile, each in its own root. Recommended. (Alternative: only the first profile that tracked it gets a folder.)
4. Deleting a JV partner in one profile only unlinks it; it is removed for good when no profile uses it. Recommended.
5. Is a database change wanted for a per-profile "bid folders enabled" flag or are the suffixed settings enough? Recommended: settings only, no schema change.

## 4. Docs and checks

docs/02 (modules), docs/03 (settings), docs/04 (any endpoint change, probably none), docs/10 (Vault and Bid folders sections), docs/11 (machine-local keys), docs/12, docs/14 §0, STATUS.md. One full verify, plus visual and accessibility if the Bid folders panel or Vault screen changes.
