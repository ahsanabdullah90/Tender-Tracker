import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { db, initDatabase } from '../../src/server/db/index.js';
import { saveDomainTrack } from '../../src/server/db/repositories/tracksRepo.js';
import {
  applyKeywordChanges,
  describeKeywordChange,
  listKeywordChanges,
  recordKeywordHistoryEntry,
  undoKeywordChange
} from '../../src/server/db/repositories/trackChangesRepo.js';
import type { KeywordChangeItem } from '../../src/shared/keywordChangeTypes.js';

/** P4-8: a change made outside the app's own save can be entered in the history afterwards, but never undone. */
describe('Recorded keyword history entries (P4-8)', () => {
  const cleanup = () => {
    db.prepare('DELETE FROM domain_tracks').run();
    db.prepare('DELETE FROM keyword_changes').run();
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
  });
  afterEach(cleanup);

  const recordedItem = (trackId: string): KeywordChangeItem => ({
    action: 'update',
    trackId,
    trackName: 'Solar',
    recorded: true,
    before: { id: trackId, name: 'Solar', positive_keywords: ['pv system'], negative_keywords: [], is_active: 1 },
    after: { id: trackId, name: 'Solar', positive_keywords: ['inverter'], negative_keywords: ['repair'], is_active: 0 }
  });

  it('lists the entry with its words, and cannot undo it', async () => {
    const id = saveDomainTrack(
      { name: 'Solar', positive_keywords: ['solar'], negative_keywords: [] },
      { rescore: false }
    );
    const entryId = recordKeywordHistoryEntry({
      changedAt: '2026-12-17T06:45:00.000Z',
      summary: '1 group: changed 1 (recorded afterwards)',
      items: [recordedItem(id)]
    });
    const entry = listKeywordChanges().find(e => e.id === entryId);
    expect(entry).toBeDefined();
    expect(entry!.canUndo).toBe(false);
    expect(entry!.source).toBe('import');
    expect(describeKeywordChange(entry!.changes[0])).toBe(
      'Changed "Solar": switched off; added words inverter; removed words pv system; added ignore words repair'
    );
    await expect(undoKeywordChange(entryId)).rejects.toThrow(/recorded afterwards/);
    // the group itself is untouched by recording
    expect(db.prepare('SELECT positive_keywords FROM domain_tracks WHERE id = ?').get(id)).toEqual({
      positive_keywords: JSON.stringify(['solar'])
    });
  });

  it('files the entry by its time, so a later real change stays the newest and still undoes', async () => {
    const id = saveDomainTrack(
      { name: 'Solar', positive_keywords: ['solar'], negative_keywords: [] },
      { rescore: false }
    );
    recordKeywordHistoryEntry({
      changedAt: '2026-12-17T06:45:00.000Z',
      summary: 'recorded earlier change',
      items: [recordedItem(id)]
    });
    const saved = await applyKeywordChanges([
      { type: 'save', track: { id, name: 'Solar', positive_keywords: ['solar', 'pv'], negative_keywords: [] } }
    ]);
    const list = listKeywordChanges();
    expect(list.map(e => e.id)).toEqual([saved.changeId, expect.any(String)]);
    expect(list[0].canUndo).toBe(true);
    expect(list[1].summary).toBe('recorded earlier change');
  });

  it('refuses an entry with no items or an item not marked recorded', () => {
    expect(() => recordKeywordHistoryEntry({ changedAt: '2026-12-17T06:45:00.000Z', summary: 'x', items: [] })).toThrow(
      /marked recorded/
    );
    const item = recordedItem('g1');
    delete item.recorded;
    expect(() =>
      recordKeywordHistoryEntry({ changedAt: '2026-12-17T06:45:00.000Z', summary: 'x', items: [item] })
    ).toThrow(/marked recorded/);
  });
});
