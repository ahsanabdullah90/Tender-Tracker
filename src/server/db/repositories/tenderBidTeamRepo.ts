import { db } from '../connection.js';
import type { BidTeamMember } from '../../../shared/types.js';
import { VISIBLE_COMPANY_IDS_SQL, isCompanyVisible } from './profileCompaniesRepo.js';

// Bid Team (Lead + JV Partners): which of the profile's companies bid on a tender. Re-exported by `firmVaultRepo.ts`.

export function getTenderBidTeam(tenderId: string): BidTeamMember[] {
  return db
    .prepare(
      `
      SELECT bt.company_id, bt.role, c.legal_name, c.short_name
      FROM tender_bid_teams bt
      JOIN companies c ON c.id = bt.company_id
      WHERE bt.tender_id = ? AND c.id IN (${VISIBLE_COMPANY_IDS_SQL})
      ORDER BY CASE bt.role WHEN 'lead' THEN 0 ELSE 1 END, c.legal_name ASC
    `
    )
    .all(tenderId) as BidTeamMember[];
}

export function setTenderBidTeam(
  tenderId: string,
  members: Array<{ company_id: string; role: 'lead' | 'jv_partner' }>
): BidTeamMember[] {
  const tx = db.transaction(() => {
    for (const m of members) {
      if (!isCompanyVisible(m.company_id)) {
        throw new Error(`Unknown company_id: ${m.company_id}`);
      }
    }
    db.prepare('DELETE FROM tender_bid_teams WHERE tender_id = ?').run(tenderId);
    const ins = db.prepare('INSERT INTO tender_bid_teams (tender_id, company_id, role) VALUES (?, ?, ?)');
    for (const m of members) {
      ins.run(tenderId, m.company_id, m.role);
    }
    db.prepare(
      "UPDATE proposal_drafts SET is_stale = 1, stale_reason = 'Bid team assignment updated', updated_at = CURRENT_TIMESTAMP WHERE tender_id = ? AND status != 'submitted'"
    ).run(tenderId);
  });
  tx();
  return getTenderBidTeam(tenderId);
}
