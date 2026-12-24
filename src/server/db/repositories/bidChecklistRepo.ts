import crypto from 'crypto';
import { db } from '../connection.js';
import { currentProfileId } from '../profileContext.js';
import { ownRowSql } from './profileOwnedSql.js';
import type {
  ChecklistItemCategory,
  ChecklistItemStatus,
  ChecklistSummary,
  TenderChecklistItem
} from '../../../shared/bidControlTypes.js';
import { summarizeChecklist } from '../../domain/bidChecklistDomain.js';

// Every checklist line belongs to one profile (CI-A): two profiles keep their own checklist for the same tender.
const OWN = ownRowSql();

export function listChecklistItems(tenderId: string): TenderChecklistItem[] {
  return db
    .prepare(
      `SELECT id, tender_id, category, title, source_ref, status, linked_file, due_at, sort_order, created_at, updated_at
       FROM tender_checklist_items
       WHERE tender_id = ? AND ${OWN}
       ORDER BY sort_order ASC, created_at ASC`
    )
    .all(tenderId) as TenderChecklistItem[];
}

export function getChecklistItemById(id: string): TenderChecklistItem | null {
  const row = db
    .prepare(
      `SELECT id, tender_id, category, title, source_ref, status, linked_file, due_at, sort_order, created_at, updated_at
       FROM tender_checklist_items WHERE id = ? AND ${OWN}`
    )
    .get(id) as TenderChecklistItem | undefined;
  return row ?? null;
}

export function getChecklistSummaryMap(tenderIds: readonly string[]): Map<string, ChecklistSummary> {
  const map = new Map<string, ChecklistSummary>();
  if (tenderIds.length === 0) return map;
  const CHUNK_SIZE = 400;
  for (let i = 0; i < tenderIds.length; i += CHUNK_SIZE) {
    const ids = tenderIds.slice(i, i + CHUNK_SIZE);
    const placeholders = ids.map(() => '?').join(', ');
    const rows = db
      .prepare(
        `SELECT tender_id, status, COUNT(*) AS n
         FROM tender_checklist_items
         WHERE tender_id IN (${placeholders}) AND ${OWN}
         GROUP BY tender_id, status`
      )
      .all(...ids) as Array<{ tender_id: string; status: ChecklistItemStatus; n: number }>;
    for (const r of rows) {
      let s = map.get(r.tender_id);
      if (!s) {
        s = { total: 0, ready: 0, inProgress: 0, needed: 0, na: 0 };
        map.set(r.tender_id, s);
      }
      s.total += r.n;
      if (r.status === 'ready') s.ready += r.n;
      else if (r.status === 'in_progress') s.inProgress += r.n;
      else if (r.status === 'na') s.na += r.n;
      else s.needed += r.n;
    }
  }
  return map;
}

export function getChecklistSummary(tenderId: string): ChecklistSummary {
  return summarizeChecklist(listChecklistItems(tenderId));
}

export function createChecklistItem(input: {
  tender_id: string;
  category: ChecklistItemCategory;
  title: string;
  source_ref?: string | null;
  status?: ChecklistItemStatus;
  linked_file?: string | null;
  due_at?: string | null;
  sort_order?: number;
}): TenderChecklistItem {
  const id = crypto.randomUUID();
  const maxOrder = db
    .prepare(`SELECT COALESCE(MAX(sort_order), -1) AS m FROM tender_checklist_items WHERE tender_id = ? AND ${OWN}`)
    .get(input.tender_id) as { m: number };
  const sortOrder = input.sort_order ?? maxOrder.m + 1;
  db.prepare(
    `INSERT INTO tender_checklist_items
     (id, tender_id, category, title, source_ref, status, linked_file, due_at, sort_order, profile_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.tender_id,
    input.category,
    input.title.trim(),
    input.source_ref ?? null,
    input.status ?? 'needed',
    input.linked_file ?? null,
    input.due_at ?? null,
    sortOrder,
    currentProfileId()
  );
  return getChecklistItemById(id)!;
}

export function upsertSeededChecklistItem(input: {
  tender_id: string;
  category: ChecklistItemCategory;
  title: string;
  source_ref?: string | null;
  due_at?: string | null;
  sort_order: number;
}): TenderChecklistItem {
  const existing = db
    .prepare(
      `SELECT id FROM tender_checklist_items
       WHERE tender_id = ? AND ${OWN} AND category = ? AND (LOWER(title) = LOWER(?) OR (? IS NOT NULL AND LOWER(source_ref) = LOWER(?)))
       LIMIT 1`
    )
    .get(input.tender_id, input.category, input.title.trim(), input.source_ref ?? null, input.source_ref ?? null) as
    { id: string } | undefined;

  if (existing) {
    if (input.due_at) {
      db.prepare(
        `UPDATE tender_checklist_items SET due_at = COALESCE(due_at, ?), updated_at = CURRENT_TIMESTAMP WHERE id = ? AND ${OWN}`
      ).run(input.due_at, existing.id);
    }
    return getChecklistItemById(existing.id)!;
  }

  return createChecklistItem(input);
}

export function updateChecklistItem(
  id: string,
  patch: {
    status?: ChecklistItemStatus;
    title?: string;
    linked_file?: string | null;
    due_at?: string | null;
  }
): TenderChecklistItem | null {
  const existing = getChecklistItemById(id);
  if (!existing) return null;
  db.prepare(
    `UPDATE tender_checklist_items
     SET status = ?, title = ?, linked_file = ?, due_at = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND ${OWN}`
  ).run(
    patch.status ?? existing.status,
    patch.title !== undefined ? patch.title.trim() : existing.title,
    patch.linked_file !== undefined ? patch.linked_file : existing.linked_file,
    patch.due_at !== undefined ? patch.due_at : existing.due_at,
    id
  );
  return getChecklistItemById(id);
}

export function deleteChecklistItem(id: string): boolean {
  const info = db.prepare(`DELETE FROM tender_checklist_items WHERE id = ? AND ${OWN}`).run(id);
  return info.changes > 0;
}
