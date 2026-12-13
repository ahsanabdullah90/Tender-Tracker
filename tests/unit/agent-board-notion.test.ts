import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  fromPage,
  main,
  planSync,
  properties,
  readBoard,
  rowsFor,
  type BoardClaim,
  type Row
} from '../../scripts/agent-board-notion.js';

const claim: BoardClaim = {
  id: 'c1',
  agent: 'Claude',
  agentName: 'Board build',
  task: 'Build the board',
  branch: 'feat/board',
  areas: ['scripts', 'tests'],
  state: 'working',
  startedAt: '2026-12-13T10:00:00Z',
  heartbeatAt: '2026-12-13T11:00:00Z',
  link: '',
  takenOverFrom: null
};

/** A Notion page as the API returns it for the values we write. */
function pageFor(row: Row, pageId: string) {
  const written = properties(row) as Record<string, Record<string, unknown>>;
  const read = Object.fromEntries(
    Object.entries(written).map(([name, value]) => {
      for (const kind of ['title', 'rich_text']) {
        const parts = value[kind] as { text: { content: string } }[] | undefined;
        if (parts) return [name, { [kind]: parts.map(p => ({ plain_text: p.text.content })) }];
      }
      const date = value.date as { start: string } | null | undefined;
      // Notion sends dates back with milliseconds and an offset.
      if (date) return [name, { date: { start: date.start.replace('Z', '.000+00:00') } }];
      return [name, value];
    })
  );
  return { id: pageId, properties: read };
}

function boardFolder(claims: BoardClaim[], unclaimed: { branch: string; lastCommitAt: string }[] = []): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-notion-'));
  fs.mkdirSync(path.join(folder, 'claims'));
  for (const c of claims) fs.writeFileSync(path.join(folder, 'claims', `${c.id}.json`), JSON.stringify(c));
  fs.writeFileSync(path.join(folder, 'unclaimed.json'), JSON.stringify({ abc: { items: unclaimed } }));
  return folder;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

describe('agent board Notion mirror', () => {
  it('maps claims and unclaimed branches to rows', () => {
    const folder = boardFolder(
      [claim],
      [
        { branch: 'feat/other', lastCommitAt: '2026-12-13T09:00:00Z' },
        { branch: 'feat/board', lastCommitAt: '2026-12-13T09:00:00Z' }
      ]
    );
    fs.writeFileSync(path.join(folder, 'claims', 'bad.json'), 'not json');
    const rows = rowsFor(readBoard(folder));
    expect(rows.map(r => [r.key, r.state])).toEqual([
      ['c1', 'working'],
      ['unclaimed:feat/other', 'unclaimed']
    ]);
    expect(properties(rows[0])).toMatchObject({
      Task: { title: [{ text: { content: 'Build the board' } }] },
      Agent: { select: { name: 'Claude' } },
      Areas: { rich_text: [{ text: { content: 'scripts, tests' } }] },
      Heartbeat: { date: { start: '2026-12-13T11:00:00Z' } },
      Link: { url: null }
    });
    fs.rmSync(folder, { recursive: true, force: true });
  });

  it('writes only what changed and marks released claims done', () => {
    const [row] = rowsFor({ claims: [claim], unclaimed: [] });
    const same = fromPage(pageFor(row, 'p1'));
    expect(planSync([row], [same])).toEqual({ create: [], update: [], done: [] });

    const newer = { ...row, heartbeat: '2026-12-13T12:00:00Z' };
    expect(planSync([newer], [same]).update).toEqual([{ pageId: 'p1', row: newer }]);
    expect(planSync([], [same]).done).toEqual(['p1']);
    expect(planSync([row], [same, { ...same, pageId: 'p2' }]).done).toEqual(['p2']);
    expect(planSync([row], [{ ...same, key: '' }])).toMatchObject({ create: [row], done: [] });
  });

  it('creates, closes and retries against the API', async () => {
    const folder = boardFolder([claim]);
    const released = pageFor(rowsFor({ claims: [{ ...claim, id: 'old' }], unclaimed: [] })[0], 'p-old');
    const replies = [
      json({}, 429, { 'retry-after': '0' }),
      json({ data_sources: [{ id: 'ds' }] }),
      json({ results: [released], next_cursor: null }),
      json({}),
      json({})
    ];
    const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(replies.shift() as Response));

    const message = await main({ NOTION_TOKEN: 't', NOTION_DATABASE_ID: 'db' }, folder, fetcher);

    expect(message).toBe('Notion updated: 1 added, 0 changed, 1 marked done.');
    const calls = fetcher.mock.calls.map(([url, init]) => `${init?.method} ${String(url).split('/v1')[1]}`);
    expect(calls).toEqual([
      'GET /databases/db',
      'GET /databases/db',
      'POST /data_sources/ds/query',
      'POST /pages',
      'PATCH /pages/p-old'
    ]);
    fs.rmSync(folder, { recursive: true, force: true });
  });

  it('does nothing without a token, and explains a table that is not shared', async () => {
    const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(json({ message: 'not found' }, 404)));
    const folder = boardFolder([]);
    expect(await main({}, folder, fetcher)).toContain('NOTION_TOKEN is not set');
    expect(fetcher).not.toHaveBeenCalled();
    await expect(main({ NOTION_TOKEN: 't', NOTION_DATABASE_ID: 'db' }, folder, fetcher)).rejects.toThrow(
      /Share the Tender Tracker page/
    );
    fs.rmSync(folder, { recursive: true, force: true });
  });
});
