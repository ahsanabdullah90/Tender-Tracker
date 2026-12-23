import { beforeEach, describe, expect, it } from 'vitest';
import {
  approveContentBlock,
  ContentBlockError,
  createContentBlock,
  db,
  deleteContentBlock,
  getContentBlockById,
  initDatabase,
  listContentBlocks,
  markContentBlocksUsed,
  updateContentBlock,
  upsertCompany,
  withdrawContentBlockApproval
} from '../../src/server/db/index.js';
import { CONTENT_BLOCK_MIGRATIONS } from '../../src/server/db/schemaContentBlocksMigrations.js';
import type { ContentBlockInput } from '../../src/shared/contentBlocks.js';

const input = (over: Partial<ContentBlockInput> = {}): ContentBlockInput => ({
  title: 'Our methodology',
  body: 'We deliver every assignment through five phases.',
  section_type: 'methodology',
  ...over
});

describe('approved text library (S4)', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM content_blocks').run();
    db.prepare('DELETE FROM companies').run();
  });

  it('creates the table once, and running the migration again changes nothing', () => {
    expect(CONTENT_BLOCK_MIGRATIONS).toHaveLength(1);
    CONTENT_BLOCK_MIGRATIONS[0].up(db);
    const cols = db.prepare('PRAGMA table_info(content_blocks)').all() as Array<{ name: string }>;
    expect(cols.map(c => c.name)).toEqual(
      expect.arrayContaining([
        'title',
        'body',
        'section_type',
        'sector',
        'buyer',
        'approved_by',
        'approved_at',
        'last_used_at',
        'use_count'
      ])
    );
  });

  it('starts new text unapproved and trims what is typed', () => {
    const block = createContentBlock(input({ title: '  Our methodology  ', sector: ' Education ', buyer: '' }));
    expect(block).toMatchObject({
      title: 'Our methodology',
      sector: 'Education',
      buyer: null,
      approved_at: null,
      approved_by: null,
      use_count: 0
    });
    expect(listContentBlocks({ approvedOnly: true })).toHaveLength(0);
    expect(listContentBlocks()).toHaveLength(1);
  });

  it('approves with a name, withdraws, and lists approved text only on request', () => {
    const block = createContentBlock(input());
    const approved = approveContentBlock(block.id, 'Ahsan')!;
    expect(approved.approved_by).toBe('Ahsan');
    expect(approved.approved_at).toBeTruthy();
    expect(listContentBlocks({ approvedOnly: true })).toHaveLength(1);
    expect(() => approveContentBlock(block.id, '  ')).toThrow(ContentBlockError);
    expect(withdrawContentBlockApproval(block.id)).toMatchObject({ approved_at: null, approved_by: null });
  });

  it('withdraws the approval when the wording or tags change, but not when nothing does', () => {
    const block = createContentBlock(input({ sector: 'Education' }));
    approveContentBlock(block.id, 'Ahsan');

    const same = updateContentBlock(block.id, input({ sector: 'Education' }))!;
    expect(same.approved_by).toBe('Ahsan');

    const edited = updateContentBlock(block.id, input({ sector: 'Education', body: 'A different text.' }))!;
    expect(edited).toMatchObject({ approved_at: null, approved_by: null, body: 'A different text.' });

    approveContentBlock(block.id, 'Ahsan');
    const retagged = updateContentBlock(block.id, input({ sector: 'Health', body: 'A different text.' }))!;
    expect(retagged.approved_at).toBeNull();
    expect(updateContentBlock('nobody', input())).toBeNull();
  });

  it('refuses empty or unknown input in plain words', () => {
    expect(() => createContentBlock(input({ title: ' ' }))).toThrow('Give the text a title.');
    expect(() => createContentBlock(input({ body: '' }))).toThrow('Write the text to reuse.');
    expect(() => createContentBlock(input({ body: 'x'.repeat(6001) }))).toThrow(/longer than 6000/);
    expect(() => createContentBlock(input({ section_type: 'nonsense' as never }))).toThrow(/section/);
    expect(() => createContentBlock(input({ company_id: 'nobody' }))).toThrow('Company not found.');
  });

  it('keeps the text when its company is deleted', () => {
    const company = upsertCompany({ legal_name: 'DNK Education Services', short_name: 'DNK' });
    const block = createContentBlock(input({ company_id: company.id }));
    db.prepare('DELETE FROM companies WHERE id = ?').run(company.id);
    expect(getContentBlockById(block.id)?.company_id).toBeNull();
  });

  it('counts reuse once per block per draft and deletes', () => {
    const a = createContentBlock(input());
    const b = createContentBlock(input({ title: 'Quality plan' }));
    markContentBlocksUsed([a.id, a.id, b.id]);
    markContentBlocksUsed([]);
    expect(getContentBlockById(a.id)).toMatchObject({ use_count: 1 });
    expect(getContentBlockById(a.id)?.last_used_at).toBeTruthy();
    expect(getContentBlockById(b.id)?.use_count).toBe(1);
    expect(deleteContentBlock(a.id)).toBe(true);
    expect(deleteContentBlock(a.id)).toBe(false);
  });
});
