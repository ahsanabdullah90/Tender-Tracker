import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { db, initDatabase } from '../../src/server/db/index.js';
import { getAllDomainTracks, saveDomainTrack } from '../../src/server/db/repositories/tracksRepo.js';
import { getFilteredTender, recordFilteredTender } from '../../src/server/db/repositories/filteredTendersRepo.js';
import {
  KEYWORD_PREVIEW_LIMIT,
  KeywordChangeError,
  applyKeywordChanges,
  describeKeywordChange,
  hasPendingKeywordRescore,
  listKeywordChanges,
  previewKeywordChanges,
  queueKeywordRescore,
  undoKeywordChange
} from '../../src/server/db/repositories/trackChangesRepo.js';
import type { KeywordChangeRequest } from '../../src/shared/keywordChangeTypes.js';
import { getCommonIgnoreWords } from '../../src/server/db/repositories/trackRulesRepo.js';

const PREFIX = 't-kwchange-';
const FUTURE = '2099-01-15T09:00:00.000Z';

function insertTender(id: string, title: string, extra: { viewed?: 0 | 1; closing?: string; tracks?: string } = {}) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, closing_date,
       pipeline_status, ingestion_status, viewed, attachment_urls, domain_tracks, matched_keywords)
     VALUES (?, ?, 'punjab_eproc', 'Punjab e-Procurement', ?, 'Works Department', 'https://example.com/t', ?,
       'New Opportunity', 'ready', ?, '[]', ?, '[]')`
  ).run(id, id, title, extra.closing ?? FUTURE, extra.viewed ?? 0, extra.tracks ?? '[]');
}

const status = (id: string) =>
  (db.prepare('SELECT ingestion_status FROM tenders WHERE id = ?').get(id) as { ingestion_status: string } | undefined)
    ?.ingestion_status;

const solar = (id: string | undefined, negative: string[] = []): KeywordChangeRequest => ({
  type: 'save',
  track: { id, name: 'Solar', positive_keywords: ['solar'], negative_keywords: negative }
});

describe('Keyword change preview, history and undo (MATCH-8)', () => {
  const cleanup = () => {
    db.prepare(`DELETE FROM tenders WHERE id LIKE '${PREFIX}%'`).run();
    db.prepare(`DELETE FROM deleted_tenders WHERE id LIKE '${PREFIX}%'`).run();
    db.prepare('DELETE FROM filtered_tenders').run();
    db.prepare('DELETE FROM domain_tracks').run();
    db.prepare('DELETE FROM keyword_changes').run();
    db.prepare("DELETE FROM app_settings WHERE key = 'common_ignore_keywords'").run();
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
  });
  afterEach(cleanup);

  it('previews exactly what a save would do and changes nothing', async () => {
    const id = saveDomainTrack({ name: 'Solar', positive_keywords: ['solar'], negative_keywords: [] });
    insertTender(`${PREFIX}later`, 'Solar system for the medical complex', { closing: '2099-03-01T09:00:00.000Z' });
    insertTender(`${PREFIX}sooner`, 'Solar plant for the medical ward', { closing: '2099-02-01T09:00:00.000Z' });
    insertTender(`${PREFIX}opened`, 'Solar lights for the medical college', { viewed: 1, tracks: '["Solar"]' });
    insertTender(`${PREFIX}school`, 'Solar panels for government schools');

    const preview = await previewKeywordChanges([solar(id, ['medical'])]);

    expect(preview.leaving.count).toBe(2);
    expect(preview.leaving.items.map(i => i.id)).toEqual([`${PREFIX}sooner`, `${PREFIX}later`]);
    expect(preview.leaving.items[0]).toMatchObject({
      title: 'Solar plant for the medical ward',
      organization: 'Works Department',
      portal_name: 'Punjab e-Procurement'
    });
    expect(preview.returning.count).toBe(0);
    expect(preview.keptEngaged).toBe(1);

    // Nothing was saved: the group, the tenders, the Filtered out list and the history are untouched.
    expect(getAllDomainTracks()[0].negative_keywords).toEqual([]);
    expect(status(`${PREFIX}sooner`)).toBe('ready');
    expect(getFilteredTender(`${PREFIX}sooner`)).toBeNull();
    expect(listKeywordChanges()).toEqual([]);

    const applied = await applyKeywordChanges([solar(id, ['medical'])]);
    expect(applied).toMatchObject({ success: true, ids: [id], hidden: 2, returned: 0 });
    expect(status(`${PREFIX}sooner`)).toBe('awaiting_scope');
    expect(status(`${PREFIX}opened`)).toBe('ready');
  });

  it('previews tenders that would come back, from held tenders and from the Filtered out list', async () => {
    saveDomainTrack({ name: 'Solar', positive_keywords: ['solar'], negative_keywords: [] });
    insertTender(`${PREFIX}lms`, 'Learning management system for colleges');
    db.prepare(`UPDATE tenders SET ingestion_status = 'awaiting_scope' WHERE id = ?`).run(`${PREFIX}lms`);
    recordFilteredTender({
      id: `${PREFIX}listed`,
      title: 'LMS licences for universities',
      portal_id: 'punjab_eproc',
      portal_name: 'Punjab e-Procurement',
      closing_date: FUTURE,
      reason: 'no_keyword'
    });
    const change: KeywordChangeRequest = {
      type: 'save',
      track: { name: 'EdTech', positive_keywords: ['learning management system', 'lms'], negative_keywords: [] }
    };

    const preview = await previewKeywordChanges([change]);

    expect(preview.returning.count).toBe(2);
    expect(preview.returning.items.map(i => i.id).sort()).toEqual([`${PREFIX}listed`, `${PREFIX}lms`]);
    expect(getAllDomainTracks().map(t => t.name)).toEqual(['Solar']);
    expect(db.prepare('SELECT 1 FROM tenders WHERE id = ?').get(`${PREFIX}listed`)).toBeUndefined();

    expect((await applyKeywordChanges([change])).returned).toBe(2);
    expect(status(`${PREFIX}listed`)).toBe('ready');
  });

  it('caps the listed tenders but keeps the full count', async () => {
    const id = saveDomainTrack({ name: 'Solar', positive_keywords: ['solar'], negative_keywords: [] });
    for (let i = 0; i < KEYWORD_PREVIEW_LIMIT + 5; i++) insertTender(`${PREFIX}many-${i}`, `Solar pump ${i}`);

    const preview = await previewKeywordChanges([{ type: 'delete', id }]);

    expect(preview.leaving.count).toBe(KEYWORD_PREVIEW_LIMIT + 5);
    expect(preview.leaving.items).toHaveLength(KEYWORD_PREVIEW_LIMIT);
  });

  it('records each change with the group before and after, and skips a save that changes nothing', async () => {
    const created = await applyKeywordChanges([solar(undefined)]);
    const id = created.ids[0];
    insertTender(`${PREFIX}med`, 'Solar system for the medical complex');
    await applyKeywordChanges([solar(id, ['medical', 'hospital'])]);
    const unchanged = await applyKeywordChanges([solar(id, ['medical', 'hospital'])]);

    expect(unchanged.changeId).toBe('');
    const history = listKeywordChanges();
    expect(history.map(h => h.summary)).toEqual([
      'Changed "Solar": added ignore words medical, hospital',
      'Added "Solar"'
    ]);
    expect(history[0]).toMatchObject({ source: 'operator', hidden_count: 1, returned_count: 0, undone_at: null });
    expect(history[0].changes[0]).toMatchObject({
      action: 'update',
      trackId: id,
      before: { negative_keywords: [] },
      after: { negative_keywords: ['medical', 'hospital'] }
    });
    // Only the latest change to a group can be undone.
    expect(history.map(h => h.canUndo)).toEqual([true, false]);
  });

  it('describes renames, switches and word changes in plain language', async () => {
    const before = { id: 'g', name: 'Solar', positive_keywords: ['solar', 'pv'], negative_keywords: [], is_active: 1 };
    expect(
      describeKeywordChange({
        action: 'update',
        trackId: 'g',
        trackName: 'Clean energy',
        before,
        after: { ...before, name: 'Clean energy', positive_keywords: ['solar', 'a', 'b', 'c', 'd'], is_active: 0 }
      })
    ).toBe(
      'Changed "Clean energy": renamed from "Solar"; switched off; added words a, b, c and 1 more; removed words pv'
    );
    expect(describeKeywordChange({ action: 'delete', trackId: 'g', trackName: 'Solar', before, after: null })).toBe(
      'Deleted "Solar"'
    );
  });

  it('undoes a change: the group returns to how it was and its tenders come back', async () => {
    const id = (await applyKeywordChanges([solar(undefined)])).ids[0];
    insertTender(`${PREFIX}med`, 'Solar system for the medical complex');
    const change = await applyKeywordChanges([solar(id, ['medical'])]);
    expect(status(`${PREFIX}med`)).toBe('awaiting_scope');

    const undone = await undoKeywordChange(change.changeId);

    expect(undone).toMatchObject({ success: true, hidden: 0, returned: 1 });
    expect(getAllDomainTracks()[0].negative_keywords).toEqual([]);
    expect(status(`${PREFIX}med`)).toBe('ready');
    expect(getFilteredTender(`${PREFIX}med`)).toBeNull();
    const history = listKeywordChanges();
    expect(history[0]).toMatchObject({ source: 'undo', canUndo: false });
    expect(history[0].summary).toBe('Undid: Changed "Solar": added ignore words medical');
    expect(history[1].undone_at).not.toBeNull();
    // The first change is the latest live one again, so it can be undone too.
    expect(history[2]).toMatchObject({ summary: 'Added "Solar"', canUndo: true });
    await expect(undoKeywordChange(change.changeId)).rejects.toThrow(KeywordChangeError);
    await expect(undoKeywordChange('nope')).rejects.toThrow('no longer in the history');
  });

  it('re-checks an undo when its turn comes, so a queued undo cannot wipe a newer save (A1-4)', async () => {
    const id = (await applyKeywordChanges([solar(undefined)])).ids[0];
    const first = await applyKeywordChanges([solar(id, ['medical'])]);
    // The undo passes its early check, then a newer save to the same group is queued ahead of it.
    const newer = applyKeywordChanges([solar(id, ['medical', 'geyser'])]);
    const undo = undoKeywordChange(first.changeId);
    const undoOutcome = undo.then(
      () => 'ok',
      (e: unknown) => e
    );
    await newer;
    const outcome = await undoOutcome;
    expect(outcome).toBeInstanceOf(KeywordChangeError);
    expect((outcome as KeywordChangeError).statusCode).toBe(409);
    expect(getAllDomainTracks()[0].negative_keywords).toEqual(['medical', 'geyser']);
    expect(listKeywordChanges().find(e => e.id === first.changeId)?.undone_at).toBeNull();

    // Two undos of the same entry queued together: the second sees it already undone.
    const prior = await applyKeywordChanges([solar(id, ['x'])]);
    const results = await Promise.allSettled([undoKeywordChange(prior.changeId), undoKeywordChange(prior.changeId)]);
    expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected']);
  });

  it('marks a re-score pending until it finishes, and runs queued re-scores in order (A1-5, A1-6)', async () => {
    expect(hasPendingKeywordRescore()).toBe(false);
    const sid = (await applyKeywordChanges([solar(undefined)])).ids[0];
    expect(hasPendingKeywordRescore()).toBe(false);
    // A crash between commit and re-score leaves the marker behind for the startup path.
    db.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('keyword_rescore_pending', 'true')").run();
    expect(hasPendingKeywordRescore()).toBe(true);
    const order: string[] = [];
    const save = applyKeywordChanges([solar(sid)]).then(() => order.push('save'));
    const refresh = queueKeywordRescore().then(() => order.push('refresh'));
    await Promise.all([save, refresh]);
    expect(order).toEqual(['save', 'refresh']);
    expect(hasPendingKeywordRescore()).toBe(false);
  });

  it('undoes a delete by restoring the group with the same id and words', async () => {
    const id = (await applyKeywordChanges([solar(undefined, ['geyser'])])).ids[0];
    insertTender(`${PREFIX}pump`, 'Solar pump for the canal');
    const deleted = await applyKeywordChanges([{ type: 'delete', id }]);
    expect(getAllDomainTracks()).toEqual([]);
    expect(status(`${PREFIX}pump`)).toBe('awaiting_scope');

    await undoKeywordChange(deleted.changeId);

    expect(getAllDomainTracks()[0]).toMatchObject({
      id,
      name: 'Solar',
      positive_keywords: ['solar'],
      negative_keywords: ['geyser']
    });
    expect(status(`${PREFIX}pump`)).toBe('ready');
  });

  it('applies several changes as one entry and undoes them together', async () => {
    const solarId = (await applyKeywordChanges([solar(undefined)])).ids[0];
    insertTender(`${PREFIX}pump`, 'Solar pump for the canal');
    insertTender(`${PREFIX}lms`, 'Learning management system for colleges', { viewed: 1 });

    const batch = await applyKeywordChanges(
      [
        { type: 'delete', id: solarId },
        {
          type: 'save',
          track: { name: 'EdTech', positive_keywords: ['learning management system'], negative_keywords: [] }
        }
      ],
      { source: 'import' }
    );

    expect(listKeywordChanges()[0]).toMatchObject({ source: 'import', summary: '2 groups: added 1, deleted 1' });
    expect(getAllDomainTracks().map(t => t.name)).toEqual(['EdTech']);
    expect(status(`${PREFIX}pump`)).toBe('awaiting_scope');

    await undoKeywordChange(batch.changeId);

    expect(getAllDomainTracks().map(t => t.name)).toEqual(['Solar']);
    expect(status(`${PREFIX}pump`)).toBe('ready');
  });

  it('refuses a name another group already has, and saves nothing', async () => {
    await applyKeywordChanges([solar(undefined)]);
    const clash: KeywordChangeRequest = {
      type: 'save',
      track: { name: ' solar ', positive_keywords: ['pv'], negative_keywords: [] }
    };

    await expect(applyKeywordChanges([clash])).rejects.toThrow('A domain named "Solar" already exists.');
    await expect(previewKeywordChanges([clash])).rejects.toThrow(KeywordChangeError);
    expect(getAllDomainTracks()).toHaveLength(1);
    expect(listKeywordChanges()).toHaveLength(1);
  });
  it('keeps a switched-off group off and its rule lists when only the words are saved (MATCH-9)', async () => {
    const id = saveDomainTrack({
      name: 'Works',
      positive_keywords: ['construction'],
      negative_keywords: [],
      required_keywords: ['school'],
      buyer_keywords: ['SEF'],
      always_keep_keywords: ['m&r'],
      use_common_ignore: 1,
      is_active: 0
    });
    await applyKeywordChanges([
      {
        type: 'save',
        track: { id, name: 'Works', positive_keywords: ['construction', 'repair'], negative_keywords: [] }
      }
    ]);
    const saved = getAllDomainTracks()[0];
    expect(saved.is_active).toBe(0);
    expect(saved.required_keywords).toEqual(['school']);
    expect(saved.buyer_keywords).toEqual(['SEF']);
    expect(saved.always_keep_keywords).toEqual(['m&r']);
    expect(saved.use_common_ignore).toBe(1);
  });

  it('changes the common ignore list through preview, history and undo', async () => {
    await applyKeywordChanges([
      {
        type: 'save',
        track: { name: 'Solar', positive_keywords: ['solar'], negative_keywords: [], use_common_ignore: 1 }
      }
    ]);
    insertTender(`${PREFIX}geyser`, 'Solar geyser for hostel');
    insertTender(`${PREFIX}school`, 'Solar panels for government schools');
    const change: KeywordChangeRequest = { type: 'common_ignore', words: ['geyser'] };

    expect((await previewKeywordChanges([change])).leaving.count).toBe(1);
    expect(getCommonIgnoreWords()).toEqual([]);

    const result = await applyKeywordChanges([change]);
    expect(result.hidden).toBe(1);
    expect(status(`${PREFIX}school`)).toBe('ready');
    expect(listKeywordChanges()[0].summary).toBe('Changed "Common ignore list": added ignore words geyser');

    await undoKeywordChange(result.changeId);
    expect(getCommonIgnoreWords()).toEqual([]);
    expect(status(`${PREFIX}geyser`)).toBe('ready');
  });
});
