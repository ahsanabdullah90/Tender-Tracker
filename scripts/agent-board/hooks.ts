/** What the three git hooks in `.githooks/` do. */
import { beat, claimForBranch, list, openBoard, type Context } from './board.js';
import { HOOK_BEAT_MINUTES } from './claims.js';
import { BOARD_BRANCH, currentBranch, fetchBoard, git, readTree } from './git.js';

/** Blocks a commit on a work branch that nobody has claimed. */
export function preCommit(ctx: Context): { ok: boolean; message: string } {
  const branch = currentBranch(ctx.cwd);
  if (!branch || branch === 'main' || branch === BOARD_BRANCH) return { ok: true, message: '' };
  const claimed = () => {
    const tree = readTree(ctx.cwd);
    return tree ? Boolean(claimForBranch(openBoard(ctx, tree), branch)) : null;
  };
  if (claimed()) return { ok: true, message: '' };
  fetchBoard(ctx.cwd);
  const found = claimed();
  if (found) return { ok: true, message: '' };
  if (found === null) return { ok: true, message: 'agent board: no board found, commit not checked.' };
  return {
    ok: false,
    message:
      `agent board: branch ${branch} has no claim, so this commit is blocked (AGENTS.md section 0).\n` +
      'Claim your folders first:\n' +
      '  npm run board -- claim --agent <Claude|Antigravity|Codex|Cursor|Human|Other> --task "what you are doing" --areas "path,path"'
  };
}

/** A commit keeps the claim alive; a merge commit on main releases finished claims. */
export function postCommit(ctx: Context): void {
  if (currentBranch(ctx.cwd) !== 'main') {
    beat(ctx, { state: 'working', throttleMinutes: HOOK_BEAT_MINUTES });
  } else if (git(ctx.cwd, ['rev-parse', '--quiet', '--verify', 'HEAD^2']).ok) {
    postMerge(ctx);
  }
}

export function postMerge(ctx: Context): void {
  if (currentBranch(ctx.cwd) !== 'main' || !readTree(ctx.cwd)) return;
  for (const claim of list(ctx).released) {
    console.log(`agent board: released ${claim.id} (merged into main).`);
  }
}
