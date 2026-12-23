import { db, generateRecordId, safeJsonParse } from '../connection.js';
import {
  COMMON_IGNORE_CHANGE_ID,
  type KeywordChangeEntry,
  type KeywordChangeItem,
  type KeywordChangePreview,
  type KeywordChangeRequest,
  type KeywordChangeResult,
  type KeywordChangeTender,
  type KeywordGroupSnapshot
} from '../../../shared/keywordChangeTypes.js';
import { deleteDomainTrack, getAllDomainTracks, saveDomainTrack } from './tracksRepo.js';
import { getCommonIgnoreWords, getMatchTracks, setCommonIgnoreWords } from './trackRulesRepo.js';
import { previewRescoreAsync, reScoreTendersAgainstTracksAsync } from './trackRescoreRepo.js';
import { getAppSetting, setAppSetting } from './appSettingsRepo.js';
import { prepareActiveTracks, type ActiveTrackInput } from '../../domain/trackMatcher.js';

/**
 * Keyword changes with a preview, a history and an undo (docs/13 MATCH-8). Every save or delete
 * of a keyword group goes through `applyKeywordChanges`, which records the groups before and
 * after and how many tenders moved, so the change can be reviewed and reversed.
 */

/** Tenders listed on each side of a preview; the counts are always complete. */
export const KEYWORD_PREVIEW_LIMIT = 100;
/** History entries kept; older ones are pruned. */
const KEYWORD_HISTORY_KEEP = 200;

/** A keyword change that cannot be applied; `statusCode` is the HTTP status to answer with. */
export class KeywordChangeError extends Error {
  constructor(
    message: string,
    public readonly statusCode: 404 | 409
  ) {
    super(message);
  }
}

interface KeywordChangeRow {
  id: string;
  changed_at: string;
  source: string;
  summary: string;
  changes_json: string;
  hidden_count: number;
  returned_count: number;
  undone_at: string | null;
}

/** Thrown inside the preview transaction so that everything it did is rolled back. */
class PreviewRollback extends Error {}

function currentGroups(): KeywordGroupSnapshot[] {
  return getAllDomainTracks().map(t => ({
    id: t.id,
    name: t.name,
    positive_keywords: t.positive_keywords,
    negative_keywords: t.negative_keywords,
    buyer_keywords: t.buyer_keywords ?? [],
    required_keywords: t.required_keywords ?? [],
    always_keep_keywords: t.always_keep_keywords ?? [],
    use_common_ignore: t.use_common_ignore ? 1 : 0,
    is_active: t.is_active ? 1 : 0
  }));
}

/** The common ignore list in history form: its words are the snapshot's ignore words. */
function commonIgnoreSnapshot(): KeywordGroupSnapshot {
  return {
    id: COMMON_IGNORE_CHANGE_ID,
    name: 'Common ignore list',
    positive_keywords: [],
    negative_keywords: getCommonIgnoreWords(),
    is_active: 1
  };
}

const sameWords = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((w, i) => w === b[i]);
const sameGroup = (a: KeywordGroupSnapshot, b: KeywordGroupSnapshot) =>
  a.name === b.name &&
  a.is_active === b.is_active &&
  (a.use_common_ignore ?? 0) === (b.use_common_ignore ?? 0) &&
  sameWords(a.positive_keywords, b.positive_keywords) &&
  sameWords(a.negative_keywords, b.negative_keywords) &&
  sameWords(a.buyer_keywords, b.buyer_keywords) &&
  sameWords(a.required_keywords, b.required_keywords) &&
  sameWords(a.always_keep_keywords, b.always_keep_keywords);

/** Writes the group changes without re-scoring. No-op saves and deletes of unknown groups are left out. */
function writeGroupChanges(changes: KeywordChangeRequest[]): { items: KeywordChangeItem[]; ids: string[] } {
  const items: KeywordChangeItem[] = [];
  const ids: string[] = [];
  for (const change of changes) {
    if (change.type === 'common_ignore') {
      const before = commonIgnoreSnapshot();
      setCommonIgnoreWords(change.words);
      const after = commonIgnoreSnapshot();
      if (!sameGroup(before, after)) {
        items.push({ action: 'update', trackId: before.id, trackName: before.name, before, after });
      }
      continue;
    }
    const groups = currentGroups();
    if (change.type === 'delete') {
      const before = groups.find(g => g.id === change.id);
      if (!before) continue;
      deleteDomainTrack(change.id, { rescore: false });
      items.push({ action: 'delete', trackId: before.id, trackName: before.name, before, after: null });
      continue;
    }
    const name = change.track.name.trim();
    const clash = groups.find(g => g.id !== change.track.id && g.name.trim().toLowerCase() === name.toLowerCase());
    if (clash) throw new KeywordChangeError(`A domain named "${clash.name}" already exists.`, 409);
    const before = change.track.id ? (groups.find(g => g.id === change.track.id) ?? null) : null;
    const id = saveDomainTrack({ ...change.track, name }, { rescore: false });
    ids.push(id);
    const after = currentGroups().find(g => g.id === id) ?? null;
    if (!after || (before && sameGroup(before, after))) continue;
    items.push({ action: before ? 'update' : 'create', trackId: id, trackName: after.name, before, after });
  }
  return { items, ids };
}

const quoteList = (words: string[]) => {
  const shown = words.slice(0, 3).join(', ');
  return words.length > 3 ? `${shown} and ${words.length - 3} more` : shown;
};

function wordDiff(label: string, before: string[], after: string[]): string[] {
  const had = new Set(before.map(w => w.toLowerCase()));
  const has = new Set(after.map(w => w.toLowerCase()));
  const added = after.filter(w => !had.has(w.toLowerCase()));
  const removed = before.filter(w => !has.has(w.toLowerCase()));
  const parts: string[] = [];
  if (added.length > 0) parts.push(`added ${label} ${quoteList(added)}`);
  if (removed.length > 0) parts.push(`removed ${label} ${quoteList(removed)}`);
  return parts;
}

/** One plain-language line for a change, e.g. `Changed "Solar": added words pv, inverter`. */
export function describeKeywordChange(item: KeywordChangeItem): string {
  if (item.action === 'create') return `Added "${item.trackName}"`;
  if (item.action === 'delete') return `Deleted "${item.trackName}"`;
  const { before, after } = item;
  if (!before || !after) return `Changed "${item.trackName}"`;
  const parts: string[] = [];
  if (before.name !== after.name) parts.push(`renamed from "${before.name}"`);
  if (before.is_active !== after.is_active) parts.push(after.is_active ? 'switched on' : 'switched off');
  if ((before.use_common_ignore ?? 0) !== (after.use_common_ignore ?? 0)) {
    parts.push(after.use_common_ignore ? 'common ignore list on' : 'common ignore list off');
  }
  parts.push(...wordDiff('words', before.positive_keywords, after.positive_keywords));
  parts.push(...wordDiff('always-keep words', before.always_keep_keywords ?? [], after.always_keep_keywords ?? []));
  parts.push(...wordDiff('buyers', before.buyer_keywords ?? [], after.buyer_keywords ?? []));
  parts.push(...wordDiff('together-with words', before.required_keywords ?? [], after.required_keywords ?? []));
  parts.push(...wordDiff('ignore words', before.negative_keywords, after.negative_keywords));
  return parts.length > 0 ? `Changed "${after.name}": ${parts.join('; ')}` : `Changed "${after.name}"`;
}

function summarize(items: KeywordChangeItem[]): string {
  if (items.length === 1) return describeKeywordChange(items[0]);
  const count = (action: KeywordChangeItem['action']) => items.filter(i => i.action === action).length;
  const parts = [
    count('create') > 0 ? `added ${count('create')}` : '',
    count('update') > 0 ? `changed ${count('update')}` : '',
    count('delete') > 0 ? `deleted ${count('delete')}` : ''
  ].filter(Boolean);
  return `${items.length} groups: ${parts.join(', ')}`;
}

const closingMs = (t: KeywordChangeTender) => {
  const ms = t.closing_date ? new Date(t.closing_date).getTime() : NaN;
  return isNaN(ms) ? Number.MAX_SAFE_INTEGER : ms;
};

const previewSide = (moved: KeywordChangeTender[]) => ({
  count: moved.length,
  items: [...moved].sort((a, b) => closingMs(a) - closingMs(b)).slice(0, KEYWORD_PREVIEW_LIMIT)
});

/**
 * Works out what the changes would do without saving them. The changes are written inside a
 * transaction that is always rolled back, just long enough to read the resulting groups; the
 * re-score then runs read-only, in chunks that yield to the event loop (DA-2), with the same
 * rules a save applies.
 */
export async function previewKeywordChanges(changes: KeywordChangeRequest[]): Promise<KeywordChangePreview> {
  let tracks: ActiveTrackInput[] = [];
  try {
    db.transaction(() => {
      writeGroupChanges(changes);
      tracks = prepareActiveTracks(getMatchTracks());
      throw new PreviewRollback();
    })();
  } catch (err) {
    if (!(err instanceof PreviewRollback)) throw err;
  }
  const done = await previewRescoreAsync(tracks);
  return {
    leaving: previewSide(done.leaving),
    returning: previewSide(done.returning),
    keptEngaged: done.keptEngaged
  };
}

const RESCORE_PENDING_KEY = 'keyword_rescore_pending';

/** True when a save committed but its re-score never finished (crash); startup then re-scores. */
export const hasPendingKeywordRescore = (): boolean => getAppSetting(RESCORE_PENDING_KEY) === 'true';

/** Runs a re-score on the save queue, so it never overlaps a save's re-score (embedding refresh, startup). */
export function queueKeywordRescore(chunkSize?: number): Promise<unknown> {
  const run = applyQueue.then(async () => {
    setAppSetting(RESCORE_PENDING_KEY, 'true');
    const moved = await reScoreTendersAgainstTracksAsync(chunkSize);
    setAppSetting(RESCORE_PENDING_KEY, null);
    return moved;
  });
  applyQueue = run.catch(() => undefined);
  return run;
}

/** Saves run one after another, so a re-score never works from groups another save replaced. */
let applyQueue: Promise<unknown> = Promise.resolve();

/**
 * Applies the changes, re-scores once, and records one history entry (none when nothing changed).
 * The group changes and the history entry are written in one transaction, so they stay atomic; the
 * re-score then runs in chunks that yield to the event loop (DA-2), and its counts are written to
 * the entry. The `keyword_rescore_pending` marker is set in the same transaction and cleared once the re-score
 * completes, so after a crash mid re-score the next startup finishes the moves (`hasPendingKeywordRescore`).
 * `precheck` runs first inside the transaction (undo re-validates its entry there).
 * `alsoInTransaction` runs inside the write transaction (undo marks its entry there).
 */
export function applyKeywordChanges(
  changes: KeywordChangeRequest[],
  options: {
    source?: KeywordChangeEntry['source'];
    summary?: string;
    precheck?: () => void;
    alsoInTransaction?: () => void;
  } = {}
): Promise<KeywordChangeResult> {
  const run = applyQueue.then(async (): Promise<KeywordChangeResult> => {
    const { changeId, ids } = db.transaction(() => {
      options.precheck?.();
      const { items, ids } = writeGroupChanges(changes);
      setAppSetting(RESCORE_PENDING_KEY, 'true');
      options.alsoInTransaction?.();
      let changeId = '';
      if (items.length > 0) {
        changeId = generateRecordId('kwchange');
        db.prepare(
          `INSERT INTO keyword_changes (id, changed_at, source, summary, changes_json, hidden_count, returned_count, profile_id)
           VALUES (?, ?, ?, ?, ?, 0, 0, active_profile())`
        ).run(
          changeId,
          new Date().toISOString(),
          options.source ?? 'operator',
          options.summary ?? summarize(items),
          JSON.stringify(items)
        );
        db.prepare(
          `DELETE FROM keyword_changes WHERE ${OWN_HISTORY_SQL} AND rowid NOT IN (
             SELECT rowid FROM keyword_changes WHERE ${OWN_HISTORY_SQL} ORDER BY rowid DESC LIMIT ${KEYWORD_HISTORY_KEEP}
           )`
        ).run();
      }
      return { changeId, ids };
    })();
    const moved = await reScoreTendersAgainstTracksAsync();
    setAppSetting(RESCORE_PENDING_KEY, null);
    if (changeId) {
      db.prepare('UPDATE keyword_changes SET hidden_count = ?, returned_count = ? WHERE id = ?').run(
        moved.hidden,
        moved.returned,
        changeId
      );
    }
    return { success: true, changeId, ids, hidden: moved.hidden, returned: moved.returned };
  });
  applyQueue = run.catch(() => undefined);
  return run;
}

/**
 * Adds a history entry for a change that was made outside the app's own save (for example by a script, before
 * every write path recorded itself). It writes no group and re-scores nothing; each item must carry `recorded`,
 * so the entry is listed but cannot be undone. Returns the entry id.
 */
export function recordKeywordHistoryEntry(entry: {
  changedAt: string;
  summary: string;
  items: KeywordChangeItem[];
  hiddenCount?: number;
  returnedCount?: number;
}): string {
  if (entry.items.length === 0 || entry.items.some(i => !i.recorded)) {
    throw new Error('A recorded keyword history entry needs at least one item, each marked recorded.');
  }
  const id = generateRecordId('kwchange');
  db.prepare(
    `INSERT INTO keyword_changes (id, changed_at, source, summary, changes_json, hidden_count, returned_count, profile_id)
     VALUES (?, ?, 'import', ?, ?, ?, ?, active_profile())`
  ).run(
    id,
    entry.changedAt,
    entry.summary,
    JSON.stringify(entry.items),
    entry.hiddenCount ?? 0,
    entry.returnedCount ?? 0
  );
  return id;
}

const touchedIds = (row: KeywordChangeRow) =>
  safeJsonParse<KeywordChangeItem[]>(row.changes_json, []).map(i => i.trackId);

/** Each profile keeps its own keyword history (R-0): only the active profile's entries are listed, undone and pruned. */
const OWN_HISTORY_SQL = 'COALESCE(profile_id, (SELECT id FROM profiles WHERE is_default = 1)) = active_profile()';

/** Newest first. `canUndo` is false once undone, for an undo entry, or when a later change touched the same group. */
export function listKeywordChanges(limit = 30): KeywordChangeEntry[] {
  // By time, so an entry recorded afterwards for an earlier change sits in its true place.
  const rows = db
    .prepare(`SELECT * FROM keyword_changes WHERE ${OWN_HISTORY_SQL} ORDER BY changed_at DESC, rowid DESC`)
    .all() as KeywordChangeRow[];
  const touchedLater = new Set<string>();
  const entries: KeywordChangeEntry[] = [];
  for (const row of rows) {
    const changes = safeJsonParse<KeywordChangeItem[]>(row.changes_json, []);
    const live = !row.undone_at && row.source !== 'undo';
    entries.push({
      id: row.id,
      changed_at: row.changed_at,
      source: row.source === 'undo' || row.source === 'import' ? row.source : 'operator',
      summary: row.summary,
      changes,
      hidden_count: row.hidden_count,
      returned_count: row.returned_count,
      undone_at: row.undone_at,
      canUndo: live && changes.every(c => !c.recorded && !touchedLater.has(c.trackId))
    });
    if (live) for (const id of touchedIds(row)) touchedLater.add(id);
  }
  return entries.slice(0, Math.max(1, Math.min(limit, KEYWORD_HISTORY_KEEP)));
}

/**
 * Reverses one history entry: deleted groups come back with their words, changed groups return
 * to how they were, added groups are removed; tenders are re-scored, so the ones the change
 * filtered out return to the Inbox. Recorded as its own entry.
 */
export function undoKeywordChange(id: string): Promise<KeywordChangeResult> {
  // Checked again inside the queued run: another save may land while this one waits its turn.
  const findUndoable = (): KeywordChangeEntry => {
    const entry = listKeywordChanges(KEYWORD_HISTORY_KEEP).find(e => e.id === id);
    if (!entry) throw new KeywordChangeError('That keyword change is no longer in the history.', 404);
    if (entry.undone_at) throw new KeywordChangeError('That keyword change was already undone.', 409);
    if (entry.changes.some(c => c.recorded)) {
      throw new KeywordChangeError('That entry was recorded afterwards and cannot be undone.', 409);
    }
    if (!entry.canUndo) throw new KeywordChangeError('A later change to the same domain has to be undone first.', 409);
    return entry;
  };
  let entry: KeywordChangeEntry;
  try {
    entry = findUndoable();
  } catch (err) {
    return Promise.reject(err);
  }
  const reverse: KeywordChangeRequest[] = [...entry.changes].reverse().map(item => {
    if (item.trackId === COMMON_IGNORE_CHANGE_ID) {
      return { type: 'common_ignore', words: item.before?.negative_keywords ?? [] };
    }
    return item.before ? { type: 'save', track: { ...item.before } } : { type: 'delete', id: item.trackId };
  });
  return applyKeywordChanges(reverse, {
    source: 'undo',
    summary: `Undid: ${entry.summary}`,
    precheck: () => {
      findUndoable();
    },
    alsoInTransaction: () => {
      // Only this profile's own history entry can be marked undone (P4A-2).
      db.prepare(`UPDATE keyword_changes SET undone_at = ? WHERE id = ? AND ${OWN_HISTORY_SQL}`).run(
        new Date().toISOString(),
        id
      );
    }
  });
}
