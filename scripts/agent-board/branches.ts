/** What the repository's own branches say: has a claimed branch been merged, and what is unclaimed. */
import { toIso, type Claim } from './claims.js';
import { BOARD_BRANCH, git } from './git.js';

const HOUR_MS = 3_600_000;
const UNCLAIMED_HOURS = 24;

export interface UnclaimedBranch {
  branch: string;
  lastCommitAt: string;
}

type Tip = { sha: string; at: number };

/** Every local and GitHub branch tip in one git call (each call is slow on Windows). */
export function readRefs(cwd: string): Map<string, Tip> {
  const format = '--format=%(refname)%09%(objectname)%09%(committerdate:iso-strict)';
  const refs = new Map<string, Tip>();
  for (const line of git(cwd, ['for-each-ref', format, 'refs/heads', 'refs/remotes/origin']).out.split('\n')) {
    const [ref, sha, date] = line.split('\t');
    if (date) refs.set(ref, { sha, at: Date.parse(date) });
  }
  return refs;
}

const mainRefs = (refs: Map<string, Tip>) => ['refs/heads/main', 'refs/remotes/origin/main'].filter(r => refs.has(r));

const branchTips = (refs: Map<string, Tip>, branch: string) =>
  [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`].flatMap(r => refs.get(r) ?? []);

const isAncestor = (cwd: string, sha: string, ref: string) => git(cwd, ['merge-base', '--is-ancestor', sha, ref]).ok;

/** Newest commit on the branch, local or on GitHub, as last fetched. */
export function lastCommitTime(cwd: string, branch: string): number | null {
  const times = branchTips(readRefs(cwd), branch).map(t => t.at);
  return times.length > 0 ? Math.max(...times) : null;
}

/**
 * True once the claimed work is in main. A branch that was only just created also "is in main",
 * so it must have been merged (a merge commit naming it, or its own commits reached through one)
 * after the claim started.
 */
export function isMerged(cwd: string, claim: Claim, refs: Map<string, Tip>): boolean {
  const mains = mainRefs(refs);
  const tips = branchTips(refs, claim.branch);
  if (mains.length === 0 || tips.some(tip => !mains.some(main => isAncestor(cwd, tip.sha, main)))) return false;

  const since = Date.parse(claim.startedAt);
  const names = [`'${claim.branch}'`, `'origin/${claim.branch}'`];
  return mains.some(main => {
    const merges = git(cwd, ['log', main, '--first-parent', '--merges', `--since=${claim.startedAt}`, '--format=%s']);
    const named = merges.out
      .split('\n')
      .some(
        subject =>
          names.some(
            n => subject.startsWith(`Merge branch ${n}`) || subject.startsWith(`Merge remote-tracking branch ${n}`)
          ) ||
          (subject.startsWith('Merge pull request #') && subject.endsWith(`/${claim.branch}`))
      );
    if (named) return true;
    const ownHistory = new Set(
      git(cwd, ['rev-list', '--first-parent', `--since=${claim.startedAt}`, main]).out.split('\n')
    );
    return tips.some(tip => tip.at >= since && !ownHistory.has(tip.sha) && isAncestor(cwd, tip.sha, main));
  });
}

/** Branches with commits in the last 24 hours that are not in main and that nobody has claimed. */
export function findUnclaimed(cwd: string, claims: Claim[], now: Date, refs = readRefs(cwd)): UnclaimedBranch[] {
  const mains = mainRefs(refs);
  const claimed = new Set(claims.map(c => c.branch));
  const found = new Map<string, number>();
  for (const [ref, { sha, at }] of refs) {
    const branch = ref.replace(/^refs\/(heads|remotes\/origin)\//, '');
    if (['main', 'HEAD', BOARD_BRANCH].includes(branch) || claimed.has(branch)) continue;
    if (now.getTime() - at > UNCLAIMED_HOURS * HOUR_MS || mains.some(main => isAncestor(cwd, sha, main))) continue;
    found.set(branch, Math.max(at, found.get(branch) ?? 0));
  }
  return [...found]
    .map(([branch, at]) => ({ branch, lastCommitAt: toIso(new Date(at)) }))
    .sort((a, b) => a.branch.localeCompare(b.branch));
}
