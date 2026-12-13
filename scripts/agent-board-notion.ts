/**
 * Copies the agent work board into the Notion "Agents at work" table (board to Notion only).
 * GitHub runs it on every push to the `agent-board` branch, where it sits next to the claims,
 * with plain Node 22 and no install step: keep it self-contained.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const API = 'https://api.notion.com/v1';
const NOTION_VERSION = '2025-09-03';
const ATTEMPTS = 3;

export interface BoardClaim {
  id: string;
  agent: string;
  agentName?: string;
  task: string;
  branch: string;
  areas: string[];
  state: string;
  startedAt: string;
  heartbeatAt: string;
  link?: string;
  takenOverFrom?: string | null;
}

export interface Board {
  claims: BoardClaim[];
  unclaimed: { branch: string; lastCommitAt: string }[];
}

/** One table row in plain values; `key` is what is stored in "Claim ID". */
export interface Row {
  key: string;
  task: string;
  agent: string | null;
  agentName: string;
  state: string;
  branch: string;
  areas: string;
  started: string | null;
  heartbeat: string | null;
  link: string | null;
  takenOverFrom: string;
}

export interface ExistingRow extends Row {
  pageId: string;
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null; // missing or damaged: leave it out
  }
}

export function readBoard(folder: string): Board {
  const claimsDir = path.join(folder, 'claims');
  const names = fs.existsSync(claimsDir) ? fs.readdirSync(claimsDir).filter(n => n.endsWith('.json')) : [];
  const claims = names.flatMap(n => {
    const claim = readJson<BoardClaim>(path.join(claimsDir, n));
    return claim?.id && Array.isArray(claim.areas) ? [claim] : [];
  });
  const report = readJson<Record<string, { items: Board['unclaimed'] }>>(path.join(folder, 'unclaimed.json')) ?? {};
  const unclaimed = new Map<string, string>();
  for (const item of Object.values(report).flatMap(entry => entry.items)) {
    if (claims.some(c => c.branch === item.branch)) continue;
    if (item.lastCommitAt > (unclaimed.get(item.branch) ?? '')) unclaimed.set(item.branch, item.lastCommitAt);
  }
  return { claims, unclaimed: [...unclaimed].map(([branch, lastCommitAt]) => ({ branch, lastCommitAt })) };
}

export function rowsFor(board: Board): Row[] {
  const claimed: Row[] = board.claims.map(c => ({
    key: c.id,
    task: c.task,
    agent: c.agent,
    agentName: c.agentName ?? '',
    state: c.state,
    branch: c.branch,
    areas: c.areas.join(', '),
    started: c.startedAt,
    heartbeat: c.heartbeatAt,
    link: c.link || null,
    takenOverFrom: c.takenOverFrom ?? ''
  }));
  const unclaimed: Row[] = board.unclaimed.map(u => ({
    key: `unclaimed:${u.branch}`,
    task: `Unclaimed work on ${u.branch}`,
    agent: null,
    agentName: '',
    state: 'unclaimed',
    branch: u.branch,
    areas: '',
    started: null,
    heartbeat: u.lastCommitAt,
    link: null,
    takenOverFrom: ''
  }));
  return [...claimed, ...unclaimed];
}

const text = (value: string) => (value ? [{ text: { content: value.slice(0, 2000) } }] : []);
const date = (value: string | null) => (value ? { start: value } : null);
const select = (value: string | null) => (value ? { name: value } : null);

export function properties(row: Row): Record<string, unknown> {
  return {
    Task: { title: text(row.task) },
    Agent: { select: select(row.agent) },
    'Agent name': { rich_text: text(row.agentName) },
    State: { select: select(row.state) },
    Branch: { rich_text: text(row.branch) },
    Areas: { rich_text: text(row.areas) },
    Started: { date: date(row.started) },
    Heartbeat: { date: date(row.heartbeat) },
    Link: { url: row.link },
    'Taken over from': { rich_text: text(row.takenOverFrom) },
    'Claim ID': { rich_text: text(row.key) }
  };
}

interface NotionPage {
  id: string;
  properties: Record<
    string,
    {
      title?: { plain_text: string }[];
      rich_text?: { plain_text: string }[];
      select?: { name: string } | null;
      date?: { start: string } | null;
      url?: string | null;
    }
  >;
}

export function fromPage(page: NotionPage): ExistingRow {
  const p = page.properties;
  const plain = (name: string) => (p[name]?.rich_text ?? p[name]?.title ?? []).map(t => t.plain_text).join('');
  return {
    pageId: page.id,
    key: plain('Claim ID'),
    task: plain('Task'),
    agent: p.Agent?.select?.name ?? null,
    agentName: plain('Agent name'),
    state: p.State?.select?.name ?? '',
    branch: plain('Branch'),
    areas: plain('Areas'),
    started: p.Started?.date?.start ?? null,
    heartbeat: p.Heartbeat?.date?.start ?? null,
    link: p.Link?.url ?? null,
    takenOverFrom: plain('Taken over from')
  };
}

function signature(row: Row): string {
  const time = (value: string | null) => (value ? Date.parse(value) : 0);
  return JSON.stringify([
    row.task.slice(0, 2000),
    row.agent,
    row.agentName,
    row.state,
    row.branch,
    row.areas.slice(0, 2000),
    time(row.started),
    time(row.heartbeat),
    row.link,
    row.takenOverFrom
  ]);
}

/** What to write so the open rows in Notion match the board. Released claims are marked done. */
export function planSync(rows: Row[], open: ExistingRow[]) {
  const wanted = new Map(rows.map(r => [r.key, r]));
  const create = new Map(wanted);
  const update: { pageId: string; row: Row }[] = [];
  const done: string[] = [];
  for (const existing of open) {
    if (!existing.key) continue; // a row someone added by hand
    const row = create.get(existing.key);
    if (!row) {
      // Released, or a second row for the same claim left by a cancelled run.
      done.push(existing.pageId);
      continue;
    }
    create.delete(existing.key);
    if (signature(row) !== signature(existing)) update.push({ pageId: existing.pageId, row });
  }
  return { create: [...create.values()], update, done };
}

type Fetch = typeof fetch;

async function call<T>(fetcher: Fetch, token: string, method: string, url: string, body?: unknown): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetcher(`${API}${url}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Notion-Version': NOTION_VERSION,
        'Content-Type': 'application/json'
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (response.ok) return (await response.json()) as T;
    if ((response.status === 429 || response.status >= 500) && attempt < ATTEMPTS) {
      const wait = Number(response.headers.get('retry-after') ?? 1);
      await new Promise(resolve => setTimeout(resolve, wait * 1000));
      continue;
    }
    const hint = response.status === 404 ? ' Share the Tender Tracker page with the Notion integration.' : '';
    throw new Error(`Notion ${method} ${url} failed with ${response.status}: ${await response.text()}${hint}`);
  }
}

export async function sync(fetcher: Fetch, token: string, databaseId: string, rows: Row[]) {
  const database = await call<{ data_sources: { id: string }[] }>(fetcher, token, 'GET', `/databases/${databaseId}`);
  const source = database.data_sources[0].id;

  const open: ExistingRow[] = [];
  let cursor: string | undefined;
  do {
    const page = await call<{ results: NotionPage[]; next_cursor: string | null }>(
      fetcher,
      token,
      'POST',
      `/data_sources/${source}/query`,
      { filter: { property: 'State', select: { does_not_equal: 'done' } }, page_size: 100, start_cursor: cursor }
    );
    open.push(...page.results.map(fromPage));
    cursor = page.next_cursor ?? undefined;
  } while (cursor);

  const plan = planSync(rows, open);
  for (const row of plan.create) {
    const parent = { type: 'data_source_id', data_source_id: source };
    await call(fetcher, token, 'POST', '/pages', { parent, properties: properties(row) });
  }
  for (const { pageId, row } of plan.update) {
    await call(fetcher, token, 'PATCH', `/pages/${pageId}`, { properties: properties(row) });
  }
  for (const pageId of plan.done) {
    await call(fetcher, token, 'PATCH', `/pages/${pageId}`, { properties: { State: { select: { name: 'done' } } } });
  }
  return { created: plan.create.length, updated: plan.update.length, done: plan.done.length };
}

export async function main(env: NodeJS.ProcessEnv, folder: string, fetcher: Fetch = fetch): Promise<string> {
  if (!env.NOTION_TOKEN) return '::notice::NOTION_TOKEN is not set, so the Notion table was not updated.';
  if (!env.NOTION_DATABASE_ID) throw new Error('NOTION_DATABASE_ID is not set.');
  const result = await sync(fetcher, env.NOTION_TOKEN, env.NOTION_DATABASE_ID, rowsFor(readBoard(folder)));
  return `Notion updated: ${result.created} added, ${result.updated} changed, ${result.done} marked done.`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env, process.cwd()).then(
    message => console.log(message),
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
    }
  );
}
