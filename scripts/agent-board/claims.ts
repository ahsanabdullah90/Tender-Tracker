/**
 * Pure rules of the agent work board: the claim file format (shared with the Notion mirror),
 * folder overlap, green/amber colour and ids. No git and no file system here.
 */

export const AGENTS = ['Claude', 'Antigravity', 'Codex', 'Cursor', 'Human', 'Other'] as const;
export type AgentKind = (typeof AGENTS)[number];
export type ClaimState = 'working' | 'waiting' | 'done';

export interface Claim {
  id: string;
  agent: AgentKind;
  agentName: string;
  task: string;
  branch: string;
  worktree: string;
  areas: string[];
  state: ClaimState;
  startedAt: string;
  heartbeatAt: string;
  link: string;
  takenOverFrom: string | null;
}

/** A refusal or problem that is shown to the agent as a plain message. */
export class BoardError extends Error {}

export const AMBER_HOURS_WORKING = 2;
export const AMBER_HOURS_WAITING = 24;
export const HOOK_BEAT_MINUTES = 45;

const HOUR_MS = 3_600_000;

/** Files every change touches; they never count as two agents holding the same thing. */
const SHARED_PREFIXES = ['docs/12', 'docs/14', 'status.md'];

export function toIso(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function parseAgent(value: string): AgentKind {
  const found = AGENTS.find(a => a.toLowerCase() === value.trim().toLowerCase());
  if (!found) throw new BoardError(`Unknown agent "${value}". Use one of: ${AGENTS.join(', ')}.`);
  return found;
}

/** Path prefixes with forward slashes, no leading "./" and no trailing slash; "." means everything. */
export function normaliseArea(area: string): string {
  const cleaned = area
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/\/+$/, '');
  return cleaned === '.' ? '' : cleaned;
}

export function parseAreas(values: string[]): string[] {
  const parts = values.flatMap(v => v.split(',')).filter(v => v.trim() !== '');
  if (parts.length === 0) throw new BoardError('Give the folders or files you will change with --areas.');
  return [...new Set(parts.map(p => normaliseArea(p) || '.'))];
}

/** The first pair of areas that collide (one is a prefix of the other), or null. */
export function findOverlap(mine: string[], theirs: string[]): [string, string] | null {
  const exclusive = (areas: string[]) =>
    areas
      .map(a => ({ raw: a, key: normaliseArea(a).toLowerCase() }))
      .filter(a => !SHARED_PREFIXES.some(shared => a.key.startsWith(shared)));
  for (const a of exclusive(mine)) {
    for (const b of exclusive(theirs)) {
      if (a.key.startsWith(b.key) || b.key.startsWith(a.key)) return [a.raw, b.raw];
    }
  }
  return null;
}

export type Colour = 'green' | 'amber' | 'done';

export function colourOf(claim: Claim, now: Date): Colour {
  if (claim.state === 'done') return 'done';
  const limit = claim.state === 'waiting' ? AMBER_HOURS_WAITING : AMBER_HOURS_WORKING;
  return now.getTime() - Date.parse(claim.heartbeatAt) >= limit * HOUR_MS ? 'amber' : 'green';
}

/** `2026-12-13-1843-claude-build-the-board` */
export function makeId(now: Date, agent: AgentKind, task: string): string {
  const iso = now.toISOString();
  const slug =
    task
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32)
      .replace(/-+$/, '') || 'task';
  return `${iso.slice(0, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}-${agent.toLowerCase()}-${slug}`;
}

export function parseClaim(text: string): Claim | null {
  try {
    const value = JSON.parse(text) as Partial<Claim>;
    if (!value.id || !value.branch || !Array.isArray(value.areas) || !value.heartbeatAt) return null;
    return value as Claim;
  } catch {
    return null; // a damaged claim file is ignored rather than blocking everyone
  }
}
