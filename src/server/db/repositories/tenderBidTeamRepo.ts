import { db } from '../connection.js';
import { currentProfileId } from '../profileContext.js';
import type { BidTeamMember } from '../../../shared/types.js';
import { isCompanyVisible } from './profileCompaniesRepo.js';

// Bid Team (Lead + JV Partners): which of the profile's companies bid on a tender. Re-exported by `firmVaultRepo.ts`.
// A team belongs to the profile that set it (`profile_id`, none means the default profile), so two profiles can each
// have a team on the same tender (P4B-1).

const OWN_ROW = 'COALESCE(profile_id, (SELECT id FROM profiles WHERE is_default = 1)) = active_profile()';

export function getTenderBidTeam(tenderId: string): BidTeamMember[] {
  return db
    .prepare(
      `
      SELECT bt.company_id, bt.role, c.legal_name, c.short_name
      FROM tender_bid_teams bt
      JOIN companies c ON c.id = bt.company_id
      WHERE bt.tender_id = ?
        AND COALESCE(bt.profile_id, (SELECT id FROM profiles WHERE is_default = 1)) = active_profile()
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
      // One row per tender and company: a partner that another profile already has on this tender's team cannot be
      // added twice until the table is keyed by profile too.
      const taken = db
        .prepare(
          `SELECT 1 FROM tender_bid_teams WHERE tender_id = ? AND company_id = ?
             AND NOT (${OWN_ROW})`
        )
        .get(tenderId, m.company_id);
      if (taken) {
        throw Object.assign(new Error('That company is already on this bid\u2019s team in another profile.'), {
          statusCode: 409
        });
      }
    }
    db.prepare(`DELETE FROM tender_bid_teams WHERE tender_id = ? AND ${OWN_ROW}`).run(tenderId);
    const ins = db.prepare(
      'INSERT INTO tender_bid_teams (tender_id, company_id, role, profile_id) VALUES (?, ?, ?, ?)'
    );
    for (const m of members) {
      ins.run(tenderId, m.company_id, m.role, currentProfileId());
    }
    db.prepare(
      `UPDATE proposal_drafts SET is_stale = 1, stale_reason = 'Bid team assignment updated', updated_at = CURRENT_TIMESTAMP
       WHERE tender_id = ? AND status != 'submitted' AND ${OWN_ROW}`
    ).run(tenderId);
  });
  tx();
  return getTenderBidTeam(tenderId);
}
