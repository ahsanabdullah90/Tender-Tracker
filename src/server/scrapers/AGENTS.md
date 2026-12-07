# Scraper rules (`src/server/scrapers/`)

These add to the root `AGENTS.md`, whose §2 (the 7 anti-corruption rules) and the `HEAL-*` rows of `docs/13` apply to every file here. `docs/05-portals-and-scraping.md` is the full reference.

- **New portal**: add its definition to `PORTAL_DEFINITIONS` in `src/server/domain/portalList.ts`, write an adapter in `adapters/` that implements `PortalAdapter` (`adapters/types.ts`), and register it in `adapters/registry.ts`. Put parsing in a separate `<name>Parsing.ts` (as the UNDP and World Bank adapters do) once the adapter nears 500 lines.
- **Network**: fetch pages through `htmlFetcher.ts`, use a browser only through `playwrightEngine.ts`, and handle logins through `portalAuth.ts` and `hitlSessionStore.ts`, which keep login state sealed. Never store a credential or cookie in plain text.
- **Tests never touch live portals.** Parsers are tested against saved pages in `tests/fixtures/portals/<id>/`. Capture or refresh one with `npx tsx scripts/capture-portal-fixture.ts <portalId>`, which strips personal data. `npm run probe:portals` checks the live portals by hand and is not part of verify.
- **Docs**: changes here update `docs/05`, and `docs/13` if a rule changes.
