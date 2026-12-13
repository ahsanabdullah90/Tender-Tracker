# Tender Tracker: guide for Claude Code

@AGENTS.md

The rules in `AGENTS.md` above apply to every session and are shared with the other coding agents used on this repo, so put new shared rules there, not here. The one most often missed:

**Docs travel with every change.** Before each commit and each merge, follow `AGENTS.md` §4 ("Keeping the docs current"): update the matching docs in the same commit, search for old names you renamed or removed, record the change in `docs/12` and `docs/14` §0, and run `npm run verify` so `QA-4` confirms docs and code agree. Keep docs short: correct the existing sentence instead of adding a new one.

Claude Code only:
- Claim on the agent board (`AGENTS.md` §0) with your session's title as `--name` and its link as `--link`.
- Create worktrees under `.worktrees\` as `AGENTS.md` §0 says, not under `.claude/worktrees/`.
- The folder guides load through the `CLAUDE.md` next to each folder `AGENTS.md`. Keep those `CLAUDE.md` files to the single `@AGENTS.md` import.
