import { db, safeJsonParse } from '../connection.js';
import { DEGREE_LEVELS, type KeyPosition, type TenderKeyPositions } from '../../../shared/personnelTypes.js';

/** The key positions an RFP asks for (V2), one saved list per tender, read by AI or typed by the operator. */

interface KeyPositionsRow {
  tender_id: string;
  positions_json: string | null;
  source: string;
  updated_at: string;
}

/** Cleans untrusted position data (from the AI or the browser) into safe `KeyPosition` records. */
export function cleanKeyPositions(raw: unknown): KeyPosition[] {
  if (!Array.isArray(raw)) return [];
  const out: KeyPosition[] = [];
  raw.slice(0, 40).forEach((item, idx) => {
    if (!item || typeof item !== 'object') return;
    const p = item as Partial<KeyPosition>;
    const title = typeof p.title === 'string' ? p.title.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
    if (!title) return;
    const years =
      typeof p.min_years === 'number' && Number.isFinite(p.min_years) && p.min_years >= 0 ? p.min_years : null;
    out.push({
      id: typeof p.id === 'string' && p.id.trim() ? p.id.trim().slice(0, 60) : `pos-${idx + 1}`,
      title,
      min_years: years != null ? Math.min(60, years) : null,
      min_degree: DEGREE_LEVELS.find(l => l === p.min_degree) ?? null,
      field: typeof p.field === 'string' ? p.field.trim().slice(0, 160) : '',
      similar_roles: Array.isArray(p.similar_roles)
        ? p.similar_roles
            .map(r => String(r).trim())
            .filter(Boolean)
            .slice(0, 8)
        : []
    });
  });
  return out;
}

export function getTenderKeyPositions(tenderId: string): TenderKeyPositions | null {
  const row = db.prepare('SELECT * FROM tender_key_positions WHERE tender_id = ?').get(tenderId) as
    KeyPositionsRow | undefined;
  if (!row) return null;
  return {
    tender_id: row.tender_id,
    positions: cleanKeyPositions(safeJsonParse<unknown>(row.positions_json, [])),
    source: row.source === 'ai' ? 'ai' : 'manual',
    updated_at: row.updated_at
  };
}

export function saveTenderKeyPositions(
  tenderId: string,
  positions: KeyPosition[],
  source: 'ai' | 'manual'
): TenderKeyPositions {
  db.prepare(
    `INSERT INTO tender_key_positions (tender_id, positions_json, source, updated_at)
     VALUES (?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(tender_id) DO UPDATE SET positions_json = excluded.positions_json, source = excluded.source,
       updated_at = CURRENT_TIMESTAMP`
  ).run(tenderId, JSON.stringify(cleanKeyPositions(positions)), source);
  return getTenderKeyPositions(tenderId) as TenderKeyPositions;
}
