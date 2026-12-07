# Test rules (`tests/`)

Vitest and Playwright. These add to the root `AGENTS.md`; `docs/08-testing-and-coverage.md` is the full reference.

- **Layout**: `unit/`, `db/`, `scraper/` and `api/` run in Node (`setup/node-setup.ts`). `ui/` runs in jsdom (`setup/jsdom-setup.ts`). `visual/` holds the Playwright visual and accessibility specs. `fixtures/` holds saved portal pages, documents and calibration data. A new endpoint, repository function or parser gets a test in the folder that matches its `src/` path.
- **Running**: while working, run one file with `npx vitest run tests/<path>.test.ts`, the tests that import a source file with `npx vitest related <src file> --run`, or one layer with `npm run test:server` (unit, db, api), `npm run test:scraper` or `npm run test:ui` (jsdom). The full suite runs once, inside `npm run verify`.
- **Isolation**: the setup files point `TENDER_DATA_DIR` at a temporary folder and use a fixed test secret key. Never point a test at the real `data/`, and never call a live portal or paid API from a test.
- **Time**: every suite runs in UTC, the same as CI. Resolve Pakistan dates explicitly instead of relying on the machine's time zone.
- **Governance tests**: `unit/docs-consistency.test.ts` (QA-4: docs name every module, table, setting, env variable and endpoint, and the versions match), `unit/system-governance.test.ts` (GOV-9 layer order and launcher checks) and `unit/file-size-governance.test.ts` (GOV-10). When one fails, fix the code or the docs. Do not loosen the test.
- Never skip or disable a test to get a green run, and never write test counts into the docs.
