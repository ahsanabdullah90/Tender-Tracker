/**
 * `npm run board -- <command>`: the live "who is working on what" board shared by every coding
 * agent (AGENTS.md section 0). The board lives on the `agent-board` branch on GitHub.
 *
 *   claim    --agent <name> --task "..." --areas "a,b" [--branch x] [--name "..."] [--link url]
 *   beat     [--state working|waiting] [--id x]
 *   release  [--id x]
 *   takeover --id x --agent <name> --reason "..." [--task "..."]
 *   list     the board, after releasing merged claims
 *   sweep    release merged claims and show unclaimed branches
 *   init     create the board branch, or refresh its Notion mirror files
 */
import { parseArgs } from 'node:util';
import * as board from './agent-board/board.js';
import { BoardError, type ClaimState } from './agent-board/claims.js';
import * as hooks from './agent-board/hooks.js';

const USAGE = 'Commands: claim, beat, release, takeover, list, sweep, init. See scripts/agent-board.ts.';

function printUnclaimed(listing: board.Listing): void {
  if (listing.unclaimed.length === 0) return;
  console.log('\nUnclaimed work (commits in the last 24 hours, not merged, nobody has claimed it):');
  for (const item of listing.unclaimed) console.log(`  ${item.branch}  (last commit ${item.lastCommitAt})`);
}

function printReleased(listing: board.Listing): void {
  for (const claim of listing.released) console.log(`Released ${claim.id}: merged into main.`);
}

function run(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      agent: { type: 'string' },
      name: { type: 'string' },
      task: { type: 'string' },
      areas: { type: 'string', multiple: true },
      branch: { type: 'string' },
      link: { type: 'string' },
      state: { type: 'string' },
      id: { type: 'string' },
      reason: { type: 'string' }
    }
  });
  const [command, ...rest] = positionals;
  const ctx: board.Context = { cwd: process.cwd(), now: () => new Date() };

  switch (command) {
    case 'claim': {
      // PowerShell turns an unquoted a,b into separate words, so loose words count as areas.
      const areas = [...(values.areas ?? []), ...rest];
      const made = board.claim(ctx, {
        agent: values.agent ?? '',
        task: values.task ?? '',
        areas,
        name: values.name,
        branch: values.branch,
        link: values.link
      });
      console.log(`Claimed ${made.id}: ${made.areas.join(', ')} on branch ${made.branch}.`);
      console.log('Release it when merged: npm run board -- release');
      return 0;
    }
    case 'beat': {
      const state = values.state as ClaimState | undefined;
      if (state && state !== 'working' && state !== 'waiting') throw new BoardError('--state is working or waiting.');
      const result = board.beat(ctx, { id: values.id, state });
      console.log(
        result === 'queued' ? 'GitHub unreachable: heartbeat saved, it will be sent later.' : 'Heartbeat sent.'
      );
      return 0;
    }
    case 'release': {
      const { claim, queued } = board.release(ctx, values.id);
      console.log(queued ? `GitHub unreachable: release of ${claim.id} saved for later.` : `Released ${claim.id}.`);
      return 0;
    }
    case 'takeover': {
      const made = board.takeover(ctx, {
        id: values.id ?? '',
        agent: values.agent ?? '',
        reason: values.reason ?? '',
        name: values.name,
        task: values.task,
        link: values.link
      });
      console.log(`Taken over as ${made.id}. Continue on branch ${made.branch} (${made.worktree}).`);
      return 0;
    }
    case 'list':
    case 'sweep': {
      const listing = board.list(ctx);
      if (listing.offline) console.log('GitHub unreachable: showing the last fetched board.');
      printReleased(listing);
      if (command === 'list') {
        console.log(listing.claims.length === 0 ? 'Nobody has claimed anything.' : 'Agents at work:');
        for (const c of listing.claims) {
          console.log(
            `  [${c.colour.toUpperCase()}] ${c.agent}: ${c.task}${c.state === 'waiting' ? ' (waiting on Ahsan)' : ''}`
          );
          console.log(
            `      ${c.id}\n      branch ${c.branch}; ${c.areas.join(', ')}; last heartbeat ${c.heartbeatAt}`
          );
        }
      }
      printUnclaimed(listing);
      return 0;
    }
    case 'init':
      console.log(`Board ${board.init(ctx)}.`);
      return 0;
    case 'hook': {
      if (rest[0] === 'pre-commit') {
        const check = hooks.preCommit(ctx);
        if (check.message) console.error(check.message);
        return check.ok ? 0 : 1;
      }
      if (rest[0] === 'post-commit') hooks.postCommit(ctx);
      else if (rest[0] === 'post-merge') hooks.postMerge(ctx);
      return 0;
    }
    default:
      console.log(USAGE);
      return command ? 1 : 0;
  }
}

try {
  process.exitCode = run(process.argv.slice(2));
} catch (err) {
  console.error(err instanceof BoardError ? err.message : `agent board: ${(err as Error).message}`);
  process.exitCode = 1;
}
