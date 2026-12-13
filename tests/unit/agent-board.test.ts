/**
 * The work board against real git: a temporary bare repository stands in for GitHub and two
 * clones stand in for two agents. Nothing here touches this repository or the network.
 */
import { describe, it, expect, afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import * as board from '../../scripts/agent-board/board.js';
import type * as GitModule from '../../scripts/agent-board/git.js';

const race = vi.hoisted(() => ({ beforePush: null as null | (() => void) }));

// Lets one test slip another agent's push in between a fetch and a push.
vi.mock('../../scripts/agent-board/git.js', async importOriginal => {
  const actual = await importOriginal<typeof GitModule>();
  return {
    ...actual,
    commitAndPush: (...args: Parameters<typeof GitModule.commitAndPush>) => {
      const hook = race.beforePush;
      race.beforePush = null;
      hook?.();
      return actual.commitAndPush(...args);
    }
  };
});

const repoRoot = path.resolve(__dirname, '../..');
const HOUR = 3_600_000;
const savedEnv = { ...process.env };

let template: string;
let root: string;
let clockOffset: number;
let agentA: board.Context;
let agentB: board.Context;

const now = () => new Date(Date.now() + clockOffset);

function run(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

function commit(ctx: board.Context, file: string, hoursAgo = 0): void {
  fs.mkdirSync(path.dirname(path.join(ctx.cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(ctx.cwd, file), `${Math.random()}\n`);
  run(ctx.cwd, 'add', file);
  const date = new Date(now().getTime() - hoursAgo * HOUR).toISOString();
  process.env.GIT_COMMITTER_DATE = date;
  run(ctx.cwd, 'commit', '--quiet', '-m', `change ${file}`);
  delete process.env.GIT_COMMITTER_DATE;
}

function cloneAs(name: string): board.Context {
  const cwd = path.join(root, name);
  run(root, 'clone', '--quiet', 'origin.git', name);
  return { cwd, now };
}

const claimAs = (ctx: board.Context, areas: string[], branch: string) =>
  board.claim(ctx, { agent: 'Claude', task: `work on ${areas[0]}`, areas, branch });

const onBoard = () => run(path.join(root, 'origin.git'), 'ls-tree', '-r', '--name-only', 'agent-board').split('\n');

/** Isolate git from the developer's own settings. */
function useTestConfig(folder: string): void {
  for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) delete process.env[name];
  const config = path.join(folder, 'gitconfig');
  fs.writeFileSync(config, '[user]\n\tname = Test\n\temail = test@example.invalid\n[init]\n\tdefaultBranch = main\n');
  process.env.GIT_CONFIG_GLOBAL = config;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
}

// Built once and copied for each test: cloning is the slow part on Windows.
beforeAll(() => {
  template = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-board-template-'));
  root = template;
  clockOffset = 0;
  useTestConfig(template);
  run(root, 'init', '--quiet', '--bare', 'origin.git');
  const first = cloneAs('a');
  commit(first, 'README.md', 48);
  run(first.cwd, 'push', '--quiet', 'origin', 'main');
  board.init(first);
  cloneAs('b');
  // Relative remotes keep each copy self-contained.
  for (const name of ['a', 'b']) run(path.join(root, name), 'remote', 'set-url', 'origin', '../origin.git');
  process.env = { ...savedEnv };
}, 60_000);

afterAll(() => fs.rmSync(template, { recursive: true, force: true, maxRetries: 3 }));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-board-'));
  fs.cpSync(template, root, { recursive: true });
  clockOffset = 0;
  useTestConfig(root);
  agentA = { cwd: path.join(root, 'a'), now };
  agentB = { cwd: path.join(root, 'b'), now };
});

afterEach(() => {
  process.env = { ...savedEnv };
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

// Every step is a real git process, which is slow on Windows under a full parallel run.
describe('agent board', { timeout: 120_000 }, () => {
  it('claims, refuses an overlapping claim by name and allows a separate one', () => {
    const first = claimAs(agentA, ['src/server'], 'feat/a');
    expect(onBoard()).toContain(`claims/${first.id}.json`);
    expect(first.worktree).toBe('.worktrees/feat-a');

    expect(() => claimAs(agentB, ['src/server/db'], 'feat/b')).toThrow(new RegExp(`already holds[\\s\\S]*${first.id}`));
    expect(() => claimAs(agentB, ['docs'], 'feat/a')).toThrow(/already claimed/);
    claimAs(agentB, ['src/client', 'STATUS.md'], 'feat/b');

    const listing = board.list(agentB);
    expect(listing.claims.map(c => [c.branch, c.colour])).toEqual([
      ['feat/a', 'green'],
      ['feat/b', 'green']
    ]);
  });

  it('lets only one of two racing claims win', () => {
    race.beforePush = () => claimAs(agentA, ['src/shared'], 'feat/a');
    expect(() => claimAs(agentB, ['src/shared'], 'feat/b')).toThrow(/already holds/);
    expect(board.list(agentB).claims.map(c => c.branch)).toEqual(['feat/a']);

    race.beforePush = () => claimAs(agentA, ['src/one'], 'feat/c');
    claimAs(agentB, ['src/two'], 'feat/d');
    expect(board.list(agentA).claims).toHaveLength(3);
  });

  it('sends a hook heartbeat at most every 45 minutes', () => {
    run(agentA.cwd, 'switch', '--quiet', '-c', 'feat/a');
    claimAs(agentA, ['src'], 'feat/a');
    const throttled = () => board.beat(agentA, { state: 'working', throttleMinutes: 45 });

    clockOffset = 44 * 60_000;
    expect(throttled()).toBe('skipped');
    clockOffset = 46 * 60_000;
    expect(throttled()).toBe('sent');
    expect(throttled()).toBe('skipped');
    expect(board.beat(agentA, { state: 'waiting' })).toBe('sent');
    expect(board.list(agentA).claims[0].state).toBe('waiting');
    expect(throttled()).toBe('sent');
  });

  it('allows a takeover only when amber and the branch is quiet', () => {
    const old = claimAs(agentA, ['src/server'], 'feat/a');
    const takeOver = () => board.takeover(agentB, { id: old.id, agent: 'Codex', reason: 'no heartbeat' });

    expect(takeOver).toThrow(/not amber/);

    clockOffset = 3 * HOUR;
    run(agentA.cwd, 'switch', '--quiet', '-c', 'feat/a');
    commit(agentA, 'src/server/x.ts', 1);
    run(agentA.cwd, 'push', '--quiet', 'origin', 'feat/a');
    expect(takeOver).toThrow(/still working/);

    clockOffset = 6 * HOUR;
    const taken = takeOver();
    expect(taken).toMatchObject({ agent: 'Codex', branch: 'feat/a', takenOverFrom: old.id, areas: ['src/server'] });
    expect(onBoard().filter(f => f.startsWith('claims/'))).toEqual([`claims/${taken.id}.json`]);
  });

  it('releases on request, and by itself once the branch is merged', () => {
    const first = claimAs(agentA, ['src/a'], 'feat/a');
    expect(board.release(agentA, first.id).claim.id).toBe(first.id);
    expect(board.list(agentA).claims).toEqual([]);

    run(agentA.cwd, 'switch', '--quiet', '-c', 'feat/b');
    claimAs(agentA, ['src/b'], 'feat/b');
    expect(board.list(agentA).released).toEqual([]); // a brand-new branch is not "merged"

    commit(agentA, 'src/b/x.ts');
    expect(board.list(agentA).released).toEqual([]);
    run(agentA.cwd, 'switch', '--quiet', 'main');
    run(agentA.cwd, 'merge', '--quiet', '--no-ff', 'feat/b', '-m', "Merge branch 'feat/b' into main");
    run(agentA.cwd, 'branch', '--quiet', '-d', 'feat/b');
    expect(board.list(agentA).released.map(c => c.branch)).toEqual(['feat/b']);
    expect(onBoard().filter(f => f.startsWith('claims/'))).toEqual([]);
  });

  it('lists recent unmerged branches that nobody has claimed', () => {
    run(agentA.cwd, 'switch', '--quiet', '-c', 'feat/quiet');
    commit(agentA, 'quiet.txt', 30);
    run(agentA.cwd, 'switch', '--quiet', '-c', 'feat/sneaky', 'main');
    commit(agentA, 'sneaky.txt');
    expect(board.list(agentA).unclaimed.map(u => u.branch)).toEqual(['feat/sneaky']);
    // The other clone never saw the local branch: it learns about it from the board.
    expect(board.list(agentB).unclaimed.map(u => u.branch)).toEqual(['feat/sneaky']);
  });

  it('queues heartbeats and releases while GitHub is unreachable, and never claims', () => {
    run(agentA.cwd, 'switch', '--quiet', '-c', 'feat/a');
    const held = claimAs(agentA, ['src'], 'feat/a');
    const url = run(agentA.cwd, 'remote', 'get-url', 'origin');
    run(agentA.cwd, 'remote', 'set-url', 'origin', path.join(root, 'gone.git'));

    expect(() => claimAs(agentA, ['docs'], 'feat/z')).toThrow(/nothing was claimed/);
    clockOffset = HOUR;
    expect(board.beat(agentA)).toBe('queued');
    expect(board.release(agentA).queued).toBe(true);
    expect(board.list(agentA).offline).toBe(true);
    expect(fs.existsSync(path.join(agentA.cwd, '.git', 'agent-board-pending.json'))).toBe(true);

    run(agentA.cwd, 'remote', 'set-url', 'origin', url);
    expect(board.list(agentA).claims.map(c => c.id)).not.toContain(held.id);
    expect(fs.existsSync(path.join(agentA.cwd, '.git', 'agent-board-pending.json'))).toBe(false);
  });

  it('carries the Notion mirror files to the board branch', () => {
    for (const file of board.TOOL_FILES) {
      fs.mkdirSync(path.dirname(path.join(agentA.cwd, file)), { recursive: true });
      fs.copyFileSync(path.join(repoRoot, file), path.join(agentA.cwd, file));
    }
    expect(board.init(agentA)).toBe('updated');
    expect(onBoard()).toEqual([...board.TOOL_FILES, 'log.md', 'package.json'].sort());
    expect(board.init(agentA)).toBe('unchanged');
  });

  it('blocks a commit on an unclaimed branch through the real hook', () => {
    const link = path.join(agentA.cwd, 'node_modules');
    // A worktree has no node_modules of its own: link to wherever tsx really is.
    const modules = path.dirname(path.dirname(createRequire(__filename).resolve('tsx/package.json')));
    fs.symlinkSync(modules, link, 'junction');
    try {
      for (const item of ['.githooks', 'scripts/agent-board', 'scripts/agent-board.ts']) {
        fs.cpSync(path.join(repoRoot, item), path.join(agentA.cwd, item), { recursive: true });
      }
      fs.writeFileSync(path.join(agentA.cwd, 'package.json'), '{ "type": "module" }\n');
      run(agentA.cwd, 'config', 'core.hooksPath', '.githooks');
      for (const hook of fs.readdirSync(path.join(agentA.cwd, '.githooks'))) {
        fs.chmodSync(path.join(agentA.cwd, '.githooks', hook), 0o755);
      }
      run(agentA.cwd, 'switch', '--quiet', '-c', 'feat/a');
      fs.writeFileSync(path.join(agentA.cwd, 'x.txt'), 'x\n');
      run(agentA.cwd, 'add', 'x.txt');
      const tryCommit = () => spawnSync('git', ['commit', '-m', 'x'], { cwd: agentA.cwd, encoding: 'utf8' });

      const blocked = tryCommit();
      expect(blocked.status).not.toBe(0);
      expect(blocked.stderr).toContain('npm run board -- claim');

      claimAs(agentA, ['x.txt'], 'feat/a');
      expect(tryCommit().status).toBe(0);
    } finally {
      fs.unlinkSync(link); // remove the link itself before the folder is cleared
    }
  });
});
