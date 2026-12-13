import { describe, it, expect } from 'vitest';
import {
  colourOf,
  findOverlap,
  makeId,
  normaliseArea,
  parseAgent,
  parseAreas,
  parseClaim,
  type Claim
} from '../../scripts/agent-board/claims.js';

const claim = (patch: Partial<Claim> = {}): Claim => ({
  id: 'x',
  agent: 'Claude',
  agentName: 'Claude',
  task: 'task',
  branch: 'feat/x',
  worktree: '.worktrees/feat-x',
  areas: ['src/server'],
  state: 'working',
  startedAt: '2026-12-13T10:00:00Z',
  heartbeatAt: '2026-12-13T10:00:00Z',
  link: '',
  takenOverFrom: null,
  ...patch
});

describe('agent board rules', () => {
  it('normalises areas and accepts comma lists', () => {
    expect(normaliseArea('.\\src\\client\\')).toBe('src/client');
    expect(parseAreas(['src/a,src/b', 'src/a'])).toEqual(['src/a', 'src/b']);
    expect(() => parseAreas([' '])).toThrow(/--areas/);
  });

  it('treats a prefix in either direction as overlap, ignoring case', () => {
    expect(findOverlap(['src/server/db'], ['SRC/server'])).toEqual(['src/server/db', 'SRC/server']);
    expect(findOverlap(['tests/unit/agent-board'], ['tests/unit/agent-board-notion.test.ts'])).not.toBeNull();
    expect(findOverlap(['.'], ['src'])).not.toBeNull();
    expect(findOverlap(['src/client'], ['src/server'])).toBeNull();
  });

  it('never counts the shared docs and STATUS.md', () => {
    const shared = ['docs/12', 'docs/14-active-backlog.md', 'STATUS.md'];
    expect(findOverlap(shared, shared)).toBeNull();
    expect(findOverlap(['docs/12', 'src/a'], ['docs/12', 'src/b'])).toBeNull();
    expect(findOverlap(['docs'], ['docs/08'])).not.toBeNull();
  });

  it('turns amber after 2 hours working, 24 hours waiting', () => {
    const at = (time: string) => new Date(time);
    expect(colourOf(claim(), at('2026-12-13T11:59:00Z'))).toBe('green');
    expect(colourOf(claim(), at('2026-12-13T12:00:00Z'))).toBe('amber');
    expect(colourOf(claim({ state: 'waiting' }), at('2026-12-14T09:59:00Z'))).toBe('green');
    expect(colourOf(claim({ state: 'waiting' }), at('2026-12-14T10:00:00Z'))).toBe('amber');
    expect(colourOf(claim({ state: 'done' }), at('2026-12-20T00:00:00Z'))).toBe('done');
  });

  it('builds ids, checks agents and ignores a damaged claim file', () => {
    expect(makeId(new Date('2026-12-13T18:43:59Z'), 'Claude', 'Build the board!')).toBe(
      '2026-12-13-1843-claude-build-the-board'
    );
    expect(parseAgent('antigravity')).toBe('Antigravity');
    expect(() => parseAgent('gpt')).toThrow(/Unknown agent/);
    expect(parseClaim('not json')).toBeNull();
    expect(parseClaim(JSON.stringify(claim()))?.id).toBe('x');
  });
});
