import crypto from 'crypto';
import { db } from '../connection.js';
import { currentProfileId } from '../profileContext.js';
import { ownRowSql } from './profileOwnedSql.js';
import type { MilestoneKind, TenderMilestone, UpcomingMilestoneItem } from '../../../shared/bidControlTypes.js';
import type { OpportunityStatus } from '../../../shared/tenderStatus.js';

// Every milestone belongs to one profile (CI-A): two profiles keep their own dates and notes for the same tender.
const OWN = ownRowSql();

export function listMilestones(tenderId: string): TenderMilestone[] {
  return db
    .prepare(
      `SELECT id, tender_id, kind, title, due_at, location_or_note, source, completed_at, created_at, updated_at
       FROM tender_milestones
       WHERE tender_id = ? AND ${OWN}
       ORDER BY due_at ASC, created_at ASC`
    )
    .all(tenderId) as TenderMilestone[];
}

export function getMilestoneById(id: string): TenderMilestone | null {
  const row = db
    .prepare(
      `SELECT id, tender_id, kind, title, due_at, location_or_note, source, completed_at, created_at, updated_at
       FROM tender_milestones WHERE id = ? AND ${OWN}`
    )
    .get(id) as TenderMilestone | undefined;
  return row ?? null;
}

export function listUpcomingMilestones(withinDays = 30): UpcomingMilestoneItem[] {
  const now = new Date();
  const cutoff = new Date(now.getTime() + Math.max(1, withinDays) * 24 * 60 * 60 * 1000).toISOString();
  const minIso = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();

  const rows = db
    .prepare(
      `SELECT m.id, m.tender_id, m.kind, m.title, m.due_at, m.location_or_note, m.source,
              m.completed_at, m.created_at, m.updated_at,
              t.title AS tender_title, t.organization, t.pipeline_status
       FROM tender_milestones m
       JOIN tenders_ps t ON t.id = m.tender_id
       WHERE ${ownRowSql('m.profile_id')}
         AND m.completed_at IS NULL
         AND m.due_at >= ?
         AND m.due_at <= ?
         AND t.pipeline_status NOT IN ('Passed', 'Lost', 'Won', 'Cancelled')
       ORDER BY m.due_at ASC`
    )
    .all(minIso, cutoff) as Array<
    TenderMilestone & { tender_title: string; organization: string; pipeline_status: OpportunityStatus }
  >;

  return rows.map(r => ({
    milestone: {
      id: r.id,
      tender_id: r.tender_id,
      kind: r.kind,
      title: r.title,
      due_at: r.due_at,
      location_or_note: r.location_or_note,
      source: r.source,
      completed_at: r.completed_at,
      created_at: r.created_at,
      updated_at: r.updated_at
    },
    tender_title: r.tender_title,
    organization: r.organization,
    pipeline_status: r.pipeline_status
  }));
}

export function createMilestone(input: {
  tender_id: string;
  kind: MilestoneKind;
  title: string;
  due_at: string;
  location_or_note?: string | null;
  source?: string;
}): TenderMilestone {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO tender_milestones (id, tender_id, kind, title, due_at, location_or_note, source, profile_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.tender_id,
    input.kind,
    input.title.trim(),
    input.due_at,
    input.location_or_note ?? null,
    input.source ?? 'manual',
    currentProfileId()
  );
  return getMilestoneById(id)!;
}

/**
 * Upserts an automatically detected milestone (`auto` or `corrigendum`).
 * Corrigendum updates overwrite auto milestones of the same kind, while manual milestones are preserved.
 */
export function upsertAutoMilestone(input: {
  tender_id: string;
  kind: MilestoneKind;
  title: string;
  due_at: string;
  location_or_note?: string | null;
  source: 'auto' | 'corrigendum';
}): TenderMilestone {
  const existing = db
    .prepare(`SELECT id, source FROM tender_milestones WHERE tender_id = ? AND kind = ? AND ${OWN} LIMIT 1`)
    .get(input.tender_id, input.kind) as { id: string; source: string } | undefined;

  if (existing) {
    if (existing.source !== 'manual' && (input.source === 'corrigendum' || existing.source === 'auto')) {
      db.prepare(
        `UPDATE tender_milestones
         SET title = ?, due_at = ?, location_or_note = COALESCE(?, location_or_note), source = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND ${OWN}`
      ).run(input.title.trim(), input.due_at, input.location_or_note ?? null, input.source, existing.id);
    }
    return getMilestoneById(existing.id)!;
  }

  return createMilestone(input);
}

export function updateMilestone(
  id: string,
  patch: {
    title?: string;
    due_at?: string;
    location_or_note?: string | null;
    completed_at?: string | null;
  }
): TenderMilestone | null {
  const existing = getMilestoneById(id);
  if (!existing) return null;
  db.prepare(
    `UPDATE tender_milestones
     SET title = ?, due_at = ?, location_or_note = ?, completed_at = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND ${OWN}`
  ).run(
    patch.title !== undefined ? patch.title.trim() : existing.title,
    patch.due_at ?? existing.due_at,
    patch.location_or_note !== undefined ? patch.location_or_note : existing.location_or_note,
    patch.completed_at !== undefined ? patch.completed_at : existing.completed_at,
    id
  );
  return getMilestoneById(id);
}

export function deleteMilestone(id: string): boolean {
  const info = db.prepare(`DELETE FROM tender_milestones WHERE id = ? AND ${OWN}`).run(id);
  return info.changes > 0;
}
