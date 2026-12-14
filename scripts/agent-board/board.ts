/**
 * The board commands. Every change goes through `update`: fetch, edit, push without force, and
 * on a lost race read again and re-check. That rejected push is the lock.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findUnclaimed, isMerged, lastCommitTime, readRefs, type UnclaimedBranch } from './branches.js';
import {
  AMBER_HOURS_WORKING,
  BoardError,
  colourOf,
  findOverlap,
  makeId,
  parseAgent,
  parseAreas,
  parseClaim,
  toIso,
  type Claim,
  type ClaimState,
  type Colour
} from './claims.js';
import {
  BOARD_BRANCH,
  commitAndPush,
  commonGitDir,
  currentBranch,
  fetchBoard,
  git,
  gitOrThrow,
  readFile,
  readTree,
  type BoardTree
} from './git.js';

export interface Context {
  cwd: string;
  now: () => Date;
}

/** GitHub could not be reached; nothing was locked. */
export class Unreachable extends BoardError {}

/** Files the board branch carries so GitHub can run the Notion mirror from it. */
export const TOOL_FILES = ['.github/workflows/agent-board.yml', 'scripts/agent-board-notion.ts'];

const LOG_HEADER = '# Agent board log\n\nNewest first.\n\n';
const UNCLAIMED_FILE = 'unclaimed.json';
const UNCLAIMED_KEEP_MS = 48 * 3_600_000;
const RETRIES = 3;

type UnclaimedReport = Record<string, { updatedAt: string; items: UnclaimedBranch[] }>;
type PendingOp = { op: 'beat' | 'release'; id: string; at: string; state?: ClaimState };

export interface Board {
  tree: BoardTree;
  claims: Map<string, Claim>;
  changed: boolean;
  released: Claim[];
}

export function openBoard(ctx: Context, tree: BoardTree): Board {
  const claims = new Map<string, Claim>();
  for (const file of tree.files.keys()) {
    if (!/^claims\/[^/]+\.json$/.test(file)) continue;
    const claim = parseClaim(readFile(ctx.cwd, tree, file) ?? '');
    if (claim) claims.set(claim.id, claim);
  }
  return { tree, claims, changed: false, released: [] };
}

function putClaim(board: Board, claim: Claim): void {
  board.claims.set(claim.id, claim);
  board.tree.files.set(`claims/${claim.id}.json`, { mode: '100644', content: `${JSON.stringify(claim, null, 2)}\n` });
  board.changed = true;
}

function dropClaim(board: Board, id: string): void {
  board.claims.delete(id);
  board.tree.files.delete(`claims/${id}.json`);
  board.changed = true;
}

function addLog(ctx: Context, board: Board, line: string): void {
  const previous = (readFile(ctx.cwd, board.tree, 'log.md') ?? '').split('\n').filter(l => l.startsWith('- '));
  const lines = [`- ${toIso(ctx.now())} ${line}`, ...previous];
  board.tree.files.set('log.md', { mode: '100644', content: `${LOG_HEADER}${lines.join('\n')}\n` });
  board.changed = true;
}

const describeClaim = (c: Claim) => `${c.agent} \`${c.id}\`: ${c.task} (branch ${c.branch})`;

export function claimForBranch(board: Board, branch: string): Claim | undefined {
  return [...board.claims.values()].find(c => c.branch === branch && c.state !== 'done');
}

function pendingFile(ctx: Context): string {
  return path.join(commonGitDir(ctx.cwd), 'agent-board-pending.json');
}

function readPending(ctx: Context): PendingOp[] {
  try {
    return JSON.parse(fs.readFileSync(pendingFile(ctx), 'utf8')) as PendingOp[];
  } catch {
    return []; // nothing queued
  }
}

function queue(ctx: Context, op: PendingOp): void {
  fs.writeFileSync(pendingFile(ctx), JSON.stringify([...readPending(ctx), op], null, 2));
}

function replayPending(ctx: Context, board: Board, ops: PendingOp[]): void {
  for (const op of ops) {
    const claim = board.claims.get(op.id);
    if (!claim) continue;
    if (op.op === 'release') {
      dropClaim(board, claim.id);
      addLog(ctx, board, `release ${describeClaim(claim)} (queued while offline)`);
    } else if (op.at > claim.heartbeatAt) {
      putClaim(board, { ...claim, heartbeatAt: op.at, state: op.state ?? claim.state });
    }
  }
}

function releaseMerged(ctx: Context, board: Board): void {
  if (board.claims.size === 0) return;
  const refs = readRefs(ctx.cwd);
  for (const claim of board.claims.values()) {
    if (!isMerged(ctx.cwd, claim, refs)) continue;
    dropClaim(board, claim.id);
    addLog(ctx, board, `release ${describeClaim(claim)} (merged into main)`);
    board.released.push(claim);
  }
}

/** Which clone wrote an unclaimed list, without publishing the computer's name. */
function sourceId(ctx: Context): string {
  return createHash('sha1')
    .update(`${os.hostname()}|${commonGitDir(ctx.cwd)}`)
    .digest('hex')
    .slice(0, 8);
}

export function readUnclaimed(ctx: Context, tree: BoardTree): UnclaimedReport {
  try {
    return JSON.parse(readFile(ctx.cwd, tree, UNCLAIMED_FILE) ?? '{}') as UnclaimedReport;
  } catch {
    return {}; // rewritten by the next push
  }
}

function recordUnclaimed(ctx: Context, board: Board): void {
  const report = readUnclaimed(ctx, board.tree);
  const mine = sourceId(ctx);
  const items = findUnclaimed(ctx.cwd, [...board.claims.values()], ctx.now());
  const names = (list: UnclaimedBranch[] = []) => list.map(i => i.branch).join('\n');
  if (names(items) !== names(report[mine]?.items)) board.changed = true;
  report[mine] = { updatedAt: toIso(ctx.now()), items };
  for (const [source, entry] of Object.entries(report)) {
    const old = ctx.now().getTime() - Date.parse(entry.updatedAt) > UNCLAIMED_KEEP_MS;
    if (old || entry.items.length === 0) delete report[source];
  }
  board.tree.files.set(UNCLAIMED_FILE, { mode: '100644', content: `${JSON.stringify(report, null, 2)}\n` });
}

const MISSING = 'The board does not exist yet. Run: npm run board -- init';

/** Apply `change` to the freshest board and push it. */
export function update(ctx: Context, message: string, change: (board: Board) => void): Board {
  const status = fetchBoard(ctx.cwd);
  if (status === 'unreachable') throw new Unreachable('GitHub cannot be reached.');
  if (status === 'missing') throw new BoardError(MISSING);

  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    const tree = readTree(ctx.cwd);
    if (!tree) throw new BoardError(MISSING);
    const head = tree.head;
    const board = openBoard(ctx, tree);
    const pending = readPending(ctx);
    replayPending(ctx, board, pending);
    releaseMerged(ctx, board);
    change(board);
    recordUnclaimed(ctx, board);

    let pushError = '';
    if (board.changed) {
      const result = commitAndPush(ctx.cwd, board.tree, message);
      if (!result.pushed) pushError = result.error || 'push failed';
    }
    if (!pushError) {
      if (pending.length > 0) fs.rmSync(pendingFile(ctx), { force: true });
      return board;
    }
    // Someone else pushed first if the board has moved; otherwise the push itself is broken.
    if (fetchBoard(ctx.cwd) !== 'ok') throw new Unreachable('GitHub cannot be reached.');
    if (readTree(ctx.cwd)?.head === head) throw new BoardError(`The board could not be pushed: ${pushError}`);
  }
  throw new BoardError('The board kept changing while writing. Try again in a moment.');
}

export interface ClaimInput {
  agent: string;
  task: string;
  areas: string[];
  name?: string;
  branch?: string;
  link?: string;
}

/** Relative to the main checkout, so no user name or drive letter reaches the public board. */
function worktreeFor(ctx: Context, branch: string): string {
  const main = path.dirname(commonGitDir(ctx.cwd));
  if (currentBranch(ctx.cwd) !== branch) return `.worktrees/${branch.replace(/\//g, '-')}`;
  const top = gitOrThrow(ctx.cwd, ['rev-parse', '--show-toplevel']);
  const relative = path.relative(main, path.resolve(top)).replace(/\\/g, '/');
  return relative.startsWith('..') ? path.basename(top) : relative || '.';
}

function refuseOverlap(ctx: Context, board: Board, areas: string[]): void {
  for (const other of board.claims.values()) {
    if (other.state === 'done') continue;
    const clash = findOverlap(areas, other.areas);
    if (!clash) continue;
    const amber = colourOf(other, ctx.now()) === 'amber';
    throw new BoardError(
      `Refused: ${other.agent} already holds "${clash[1]}" (your "${clash[0]}").\n` +
        `  ${other.id}: ${other.task} (branch ${other.branch}, ${amber ? 'AMBER' : 'green'}, last heartbeat ${other.heartbeatAt})\n` +
        (amber
          ? `  It is amber, so you may take it over: npm run board -- takeover --id ${other.id} --agent <you> --reason "..."`
          : '  Work on other files, or wait until it is released.')
    );
  }
}

export function claim(ctx: Context, input: ClaimInput): Claim {
  const agent = parseAgent(input.agent);
  const task = input.task.trim();
  if (!task) throw new BoardError('Describe the work with --task "...".');
  const areas = parseAreas(input.areas);
  const branch = input.branch?.trim() || currentBranch(ctx.cwd);
  if (!branch || branch === 'main' || branch === BOARD_BRANCH) {
    throw new BoardError('Say which branch you will work on with --branch <name> (main cannot be claimed).');
  }

  const now = toIso(ctx.now());
  const created: Claim = {
    id: makeId(ctx.now(), agent, task),
    agent,
    agentName: input.name?.trim() || agent,
    task,
    branch,
    worktree: worktreeFor(ctx, branch),
    areas,
    state: 'working',
    startedAt: now,
    heartbeatAt: now,
    link: input.link?.trim() || '',
    takenOverFrom: null
  };
  try {
    update(ctx, `claim ${created.id}`, board => {
      const same = claimForBranch(board, branch);
      if (same) {
        throw new BoardError(
          `Refused: branch ${branch} is already claimed by ${same.agent} (${same.id}: ${same.task}).`
        );
      }
      refuseOverlap(ctx, board, areas);
      if (board.claims.has(created.id)) throw new BoardError('This claim already exists.');
      putClaim(board, created);
      addLog(ctx, board, `claim ${describeClaim(created)} [${areas.join(', ')}]`);
    });
  } catch (err) {
    if (err instanceof Unreachable) {
      throw new Unreachable(
        'GitHub cannot be reached, so nothing was claimed. Do not start editing until `claim` works.'
      );
    }
    throw err;
  }
  return created;
}

/** The claim named by id, or the one for the checked-out branch, from the last fetch. */
function cachedClaim(ctx: Context, id?: string): Claim | undefined {
  const tree = readTree(ctx.cwd);
  if (!tree) return undefined;
  const board = openBoard(ctx, tree);
  if (id) return board.claims.get(id);
  const branch = currentBranch(ctx.cwd);
  return branch ? claimForBranch(board, branch) : undefined;
}

function findClaim(ctx: Context, board: Board, id?: string): Claim {
  const branch = currentBranch(ctx.cwd);
  const found = id ? board.claims.get(id) : branch ? claimForBranch(board, branch) : undefined;
  if (!found) throw new BoardError(id ? `No claim ${id} on the board.` : `No claim for branch ${branch ?? '(none)'}.`);
  return found;
}

export interface BeatInput {
  id?: string;
  state?: ClaimState;
  /** Skip without touching the network while the last heartbeat is younger than this. */
  throttleMinutes?: number;
}

export type BeatResult = 'sent' | 'queued' | 'skipped';

export function beat(ctx: Context, input: BeatInput = {}): BeatResult {
  const cached = cachedClaim(ctx, input.id);
  if (input.throttleMinutes !== undefined) {
    if (!cached) return 'skipped';
    const age = ctx.now().getTime() - Date.parse(cached.heartbeatAt);
    if (age < input.throttleMinutes * 60_000 && (input.state ?? cached.state) === cached.state) return 'skipped';
  }
  const at = toIso(ctx.now());
  try {
    update(ctx, `beat ${cached?.id ?? input.id ?? ''}`, board => {
      const current = findClaim(ctx, board, input.id);
      putClaim(board, { ...current, heartbeatAt: at, state: input.state ?? current.state });
    });
    return 'sent';
  } catch (err) {
    if (!(err instanceof Unreachable) || !cached) throw err;
    queue(ctx, { op: 'beat', id: cached.id, at, state: input.state });
    return 'queued';
  }
}

export function release(ctx: Context, id?: string): { claim: Claim; queued: boolean } {
  const cached = cachedClaim(ctx, id);
  let released: Claim | undefined;
  try {
    const board = update(ctx, `release ${cached?.id ?? id ?? ''}`, current => {
      // `update` may already have released it because the branch is merged.
      released = undefined;
      const merged = current.released.find(c => (id ? c.id === id : c.branch === currentBranch(ctx.cwd)));
      if (merged) {
        released = merged;
        return;
      }
      released = findClaim(ctx, current, id);
      dropClaim(current, released.id);
      addLog(ctx, current, `release ${describeClaim(released)}`);
    });
    return { claim: released ?? board.released[0], queued: false };
  } catch (err) {
    if (!(err instanceof Unreachable) || !cached) throw err;
    queue(ctx, { op: 'release', id: cached.id, at: toIso(ctx.now()) });
    return { claim: cached, queued: true };
  }
}

export interface TakeoverInput {
  id: string;
  agent: string;
  reason: string;
  name?: string;
  task?: string;
  link?: string;
}

export function takeover(ctx: Context, input: TakeoverInput): Claim {
  const agent = parseAgent(input.agent);
  const reason = input.reason.trim();
  if (!reason) throw new BoardError('Say why with --reason "...".');
  let taken: Claim | undefined;
  update(ctx, `takeover ${input.id}`, board => {
    const old = findClaim(ctx, board, input.id);
    if (colourOf(old, ctx.now()) !== 'amber') {
      throw new BoardError(`Refused: ${old.id} is not amber (${old.state}, last heartbeat ${old.heartbeatAt}).`);
    }
    git(ctx.cwd, ['fetch', '--quiet', '--no-tags', 'origin', old.branch], undefined, 30_000);
    const last = lastCommitTime(ctx.cwd, old.branch);
    if (last !== null && ctx.now().getTime() - last < AMBER_HOURS_WORKING * 3_600_000) {
      throw new BoardError(
        `Refused: branch ${old.branch} has a commit from the last ${AMBER_HOURS_WORKING} hours, so ${old.agent} is still working.`
      );
    }
    const now = toIso(ctx.now());
    const task = input.task?.trim() || old.task;
    taken = {
      ...old,
      id: makeId(ctx.now(), agent, task),
      agent,
      agentName: input.name?.trim() || agent,
      task,
      state: 'working',
      startedAt: now,
      heartbeatAt: now,
      link: input.link?.trim() || '',
      takenOverFrom: old.id
    };
    dropClaim(board, old.id);
    putClaim(board, taken);
    addLog(ctx, board, `takeover ${describeClaim(taken)} from ${old.agent} \`${old.id}\`: ${reason}`);
  });
  return taken as Claim;
}

export interface Listing {
  offline: boolean;
  claims: (Claim & { colour: Colour })[];
  released: Claim[];
  unclaimed: UnclaimedBranch[];
}

/** Sweep (when GitHub is reachable) and report the board. Works from the last fetch offline. */
export function list(ctx: Context): Listing {
  let offline = false;
  let released: Claim[] = [];
  git(ctx.cwd, ['fetch', '--quiet', '--no-tags', 'origin'], undefined, 30_000);
  try {
    released = update(ctx, 'sweep', () => {}).released;
  } catch (err) {
    if (!(err instanceof Unreachable)) throw err;
    offline = true;
  }
  const tree = readTree(ctx.cwd);
  if (!tree) throw new BoardError(offline ? 'GitHub cannot be reached and no board has been fetched yet.' : MISSING);
  const claims = [...openBoard(ctx, tree).claims.values()]
    // startedAt has whole seconds, so claims made in the same second fall back to branch order.
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.branch.localeCompare(b.branch))
    .map(c => ({ ...c, colour: colourOf(c, ctx.now()) }));
  const unclaimed = new Map(findUnclaimed(ctx.cwd, claims, ctx.now()).map(u => [u.branch, u]));
  for (const source of Object.values(readUnclaimed(ctx, tree))) {
    for (const item of source.items) {
      if (!claims.some(c => c.branch === item.branch) && !unclaimed.has(item.branch)) unclaimed.set(item.branch, item);
    }
  }
  return { offline, claims, released, unclaimed: [...unclaimed.values()] };
}

/** Create the board branch, or refresh its copy of the Notion mirror files. */
export function init(ctx: Context): 'created' | 'updated' | 'unchanged' {
  const status = fetchBoard(ctx.cwd);
  if (status === 'unreachable') throw new Unreachable('GitHub cannot be reached.');
  const tree: BoardTree = status === 'ok' ? (readTree(ctx.cwd) as BoardTree) : { head: null, files: new Map() };
  const top = gitOrThrow(ctx.cwd, ['rev-parse', '--show-toplevel']);
  let changed = tree.head === null;
  if (tree.head === null) tree.files.set('log.md', { mode: '100644', content: LOG_HEADER });
  for (const file of TOOL_FILES) {
    const source = path.join(top, file);
    if (!fs.existsSync(source)) continue;
    const content = fs.readFileSync(source, 'utf8').replace(/\r\n/g, '\n');
    if (readFile(ctx.cwd, tree, file)?.trimEnd() === content.trimEnd()) continue;
    tree.files.set(file, { mode: '100644', content });
    changed = true;
  }
  // Lets GitHub's plain Node read the mirror script as a module.
  if (tree.files.has(TOOL_FILES[1]) && !tree.files.has('package.json')) {
    tree.files.set('package.json', { mode: '100644', content: '{ "type": "module" }\n' });
    changed = true;
  }
  if (!changed) return 'unchanged';
  const result = commitAndPush(ctx.cwd, tree, tree.head ? 'update mirror files' : 'start the agent board');
  if (!result.pushed) throw new BoardError(`The board could not be pushed: ${result.error}`);
  return status === 'ok' ? 'updated' : 'created';
}
