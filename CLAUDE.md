# Tender Tracker: guide for Claude Code

@AGENTS.md

The rules in `AGENTS.md` above apply to every session. The one most often missed:

**Docs travel with every change.** Before each commit and each merge, follow `AGENTS.md` §4 ("Keeping the docs current"): update the matching docs in the same commit, search for old names you renamed or removed, record the change in `docs/12` and `docs/14` §0, and run `npm run verify` so `QA-4` confirms docs and code agree. Keep docs short: correct the existing sentence instead of adding a new one.