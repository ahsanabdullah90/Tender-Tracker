import { db, generateRecordId } from '../connection.js';
import {
  CONTENT_BLOCK_SECTION_TYPES,
  type ContentBlock,
  type ContentBlockInput
} from '../../../shared/contentBlocks.js';
import { VISIBLE_COMPANY_IDS_SQL, isCompanyVisible } from './profileCompaniesRepo.js';

/** Text with no company is shared wording; text tied to a company shows only for a profile that can see that company (P-4b). */
const OWN = `(company_id IS NULL OR company_id IN (${VISIBLE_COMPANY_IDS_SQL}))`;

/** The approved text library (S4): reusable proposal wording, offered to the drafting only once approved. */

/** Raised for an invalid block (empty text, unknown section, unknown company) → HTTP 400 / 404. */
export class ContentBlockError extends Error {
  constructor(
    message: string,
    readonly status: number = 400
  ) {
    super(message);
    this.name = 'ContentBlockError';
  }
}

const MAX_TITLE = 160;
const MAX_BODY = 6000;

const clean = (value: string | null | undefined): string | null => {
  const text = (value ?? '').trim();
  return text ? text : null;
};

function normalise(input: ContentBlockInput): ContentBlockInput {
  const title = (input.title ?? '').trim();
  const body = (input.body ?? '').trim();
  if (!title) throw new ContentBlockError('Give the text a title.');
  if (title.length > MAX_TITLE) throw new ContentBlockError(`The title is longer than ${MAX_TITLE} characters.`);
  if (!body) throw new ContentBlockError('Write the text to reuse.');
  if (body.length > MAX_BODY) throw new ContentBlockError(`The text is longer than ${MAX_BODY} characters.`);
  if (!CONTENT_BLOCK_SECTION_TYPES.includes(input.section_type))
    throw new ContentBlockError('Pick the section this text belongs to.');
  if (input.company_id && !isCompanyVisible(input.company_id)) throw new ContentBlockError('Company not found.', 404);
  return {
    title,
    body,
    section_type: input.section_type,
    sector: clean(input.sector),
    buyer: clean(input.buyer),
    company_id: clean(input.company_id),
    source_draft_id: clean(input.source_draft_id)
  };
}

export function listContentBlocks(options: { approvedOnly?: boolean } = {}): ContentBlock[] {
  const where = options.approvedOnly ? `WHERE ${OWN} AND approved_at IS NOT NULL` : `WHERE ${OWN}`;
  return db
    .prepare(`SELECT * FROM content_blocks ${where} ORDER BY section_type, title COLLATE NOCASE`)
    .all() as ContentBlock[];
}

export function getContentBlockById(id: string): ContentBlock | null {
  return (
    (db.prepare(`SELECT * FROM content_blocks WHERE id = ? AND ${OWN}`).get(id) as ContentBlock | undefined) ?? null
  );
}

/** New text starts unapproved: a promoted draft or a typed block is not reused until the operator approves it. */
export function createContentBlock(input: ContentBlockInput): ContentBlock {
  const v = normalise(input);
  const id = generateRecordId('blk');
  db.prepare(
    `INSERT INTO content_blocks (id, company_id, title, body, section_type, sector, buyer, source_draft_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, v.company_id, v.title, v.body, v.section_type, v.sector, v.buyer, v.source_draft_id);
  return getContentBlockById(id)!;
}

/** Editing the wording or its tags withdraws the approval: the changed text has to be approved again. */
export function updateContentBlock(id: string, input: ContentBlockInput): ContentBlock | null {
  const existing = getContentBlockById(id);
  if (!existing) return null;
  const v = normalise(input);
  const changed =
    v.title !== existing.title ||
    v.body !== existing.body ||
    v.section_type !== existing.section_type ||
    (v.sector ?? null) !== existing.sector ||
    (v.buyer ?? null) !== existing.buyer;
  const withdraw = changed ? 1 : 0;
  db.prepare(
    `UPDATE content_blocks SET company_id = ?, title = ?, body = ?, section_type = ?, sector = ?, buyer = ?,
       approved_by = CASE WHEN ? = 1 THEN NULL ELSE approved_by END,
       approved_at = CASE WHEN ? = 1 THEN NULL ELSE approved_at END,
       updated_at = datetime('now')
     WHERE id = ? AND ${OWN}`
  ).run(v.company_id, v.title, v.body, v.section_type, v.sector, v.buyer, withdraw, withdraw, id);
  return getContentBlockById(id);
}

export function approveContentBlock(id: string, approvedBy: string): ContentBlock | null {
  const who = clean(approvedBy);
  if (!who) throw new ContentBlockError('Say who approved the text.');
  db.prepare(
    `UPDATE content_blocks SET approved_by = ?, approved_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND ${OWN}`
  ).run(who, id);
  return getContentBlockById(id);
}

export function withdrawContentBlockApproval(id: string): ContentBlock | null {
  db.prepare(
    `UPDATE content_blocks SET approved_by = NULL, approved_at = NULL, updated_at = datetime('now') WHERE id = ? AND ${OWN}`
  ).run(id);
  return getContentBlockById(id);
}

export function deleteContentBlock(id: string): boolean {
  return db.prepare(`DELETE FROM content_blocks WHERE id = ? AND ${OWN}`).run(id).changes > 0;
}

/** Records that a draft reused these blocks (shown as "last used" and a use count in the library). */
export function markContentBlocksUsed(ids: string[]): void {
  if (ids.length === 0) return;
  const mark = db.prepare(
    `UPDATE content_blocks SET last_used_at = datetime('now'), use_count = use_count + 1 WHERE id = ?`
  );
  db.transaction(() => {
    for (const id of new Set(ids)) mark.run(id);
  })();
}
