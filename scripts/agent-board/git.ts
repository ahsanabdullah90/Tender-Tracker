/**
 * Git plumbing for the board: everything is read from and written to the `agent-board` branch
 * without a checkout, so the caller's worktree and index are never touched.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { BoardError } from './claims.js';

export const BOARD_BRANCH = 'agent-board';
export const BOARD_REF = `refs/remotes/origin/${BOARD_BRANCH}`;
const NETWORK_TIMEOUT_MS = 30_000;

export interface GitResult {
  ok: boolean;
  status: number | null;
  out: string;
  err: string;
}

export function git(cwd: string, args: string[], input?: string, timeout?: number): GitResult {
  const result = spawnSync('git', args, {
    cwd,
    input,
    timeout,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    // Never sit on a password prompt: a failed push is reported instead.
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
  });
  return {
    ok: result.status === 0,
    status: result.status,
    out: (result.stdout ?? '').replace(/\n$/, ''),
    err: (result.stderr ?? '').trim()
  };
}

export function gitOrThrow(cwd: string, args: string[], input?: string): string {
  const result = git(cwd, args, input);
  if (!result.ok) throw new BoardError(`git ${args[0]} failed: ${result.err || 'unknown error'}`);
  return result.out;
}

/** The branch checked out here, or null when HEAD is detached. */
export function currentBranch(cwd: string): string | null {
  const result = git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return result.ok && result.out ? result.out : null;
}

const gitDirs = new Map<string, string>();

/** The `.git` folder shared by every worktree of this clone. */
export function commonGitDir(cwd: string): string {
  let dir = gitDirs.get(cwd);
  if (!dir) {
    dir = path.resolve(cwd, gitOrThrow(cwd, ['rev-parse', '--git-common-dir']));
    gitDirs.set(cwd, dir);
  }
  return dir;
}

export type FetchStatus = 'ok' | 'missing' | 'unreachable';

export function fetchBoard(cwd: string): FetchStatus {
  const fetched = git(
    cwd,
    ['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${BOARD_BRANCH}:${BOARD_REF}`],
    undefined,
    NETWORK_TIMEOUT_MS
  );
  if (fetched.ok) return 'ok';
  // Exit code 2 means the remote answered and has no such branch.
  const listed = git(
    cwd,
    ['ls-remote', '--exit-code', 'origin', `refs/heads/${BOARD_BRANCH}`],
    undefined,
    NETWORK_TIMEOUT_MS
  );
  return listed.status === 2 ? 'missing' : 'unreachable';
}

export interface BoardTree {
  /** Commit the tree was read from, or null before the branch exists. */
  head: string | null;
  /** Path to blob. `content` is set only for files changed here. */
  files: Map<string, { mode: string; sha?: string; content?: string }>;
}

/** The board as last fetched. Null when this clone has never seen the branch. */
export function readTree(cwd: string): BoardTree | null {
  const head = git(cwd, ['rev-parse', '--quiet', '--verify', `${BOARD_REF}^{commit}`]);
  if (!head.ok) return null;
  const files: BoardTree['files'] = new Map();
  for (const entry of gitOrThrow(cwd, ['ls-tree', '-r', '-z', head.out]).split('\0')) {
    const match = entry.match(/^(\d+) blob ([0-9a-f]+)\t([\s\S]+)$/);
    if (match) files.set(match[3], { mode: match[1], sha: match[2] });
  }
  return { head: head.out, files };
}

export function readFile(cwd: string, tree: BoardTree, file: string): string | null {
  const entry = tree.files.get(file);
  if (!entry) return null;
  if (entry.content !== undefined) return entry.content;
  return git(cwd, ['cat-file', 'blob', entry.sha as string]).out;
}

function writeTree(cwd: string, files: BoardTree['files']): string {
  const lines: string[] = [];
  const folders = new Map<string, BoardTree['files']>();
  for (const [file, entry] of files) {
    const slash = file.indexOf('/');
    if (slash === -1) {
      const sha = entry.sha ?? gitOrThrow(cwd, ['hash-object', '-w', '--stdin'], entry.content);
      lines.push(`${entry.mode} blob ${sha}\t${file}`);
      continue;
    }
    const folder = file.slice(0, slash);
    if (!folders.has(folder)) folders.set(folder, new Map());
    folders.get(folder)!.set(file.slice(slash + 1), entry);
  }
  for (const [folder, children] of folders) lines.push(`040000 tree ${writeTree(cwd, children)}\t${folder}`);
  return gitOrThrow(cwd, ['mktree'], lines.map(line => `${line}\n`).join(''));
}

/** Commit the tree on top of its head and push it. No force: a lost race returns false. */
export function commitAndPush(cwd: string, tree: BoardTree, message: string): { pushed: boolean; error: string } {
  const root = writeTree(cwd, tree.files);
  const parent = tree.head ? ['-p', tree.head] : [];
  const commit = gitOrThrow(cwd, ['commit-tree', root, ...parent, '-m', message]);
  const push = git(
    cwd,
    ['push', '--quiet', 'origin', `${commit}:refs/heads/${BOARD_BRANCH}`],
    undefined,
    NETWORK_TIMEOUT_MS
  );
  if (push.ok) git(cwd, ['update-ref', BOARD_REF, commit]);
  return { pushed: push.ok, error: push.err };
}
