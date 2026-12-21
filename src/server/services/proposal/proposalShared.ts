import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  PROPOSALS_DIR,
  getCompanyById,
  getTenderBidTeam,
  getTenderById,
  listCompanies,
  listKnowledgeCards
} from '../../db/index.js';
import { countIndexedClientDocs, evaluateStudioPreflight } from '../../domain/studioPreflight.js';
import type { CompanyProfile, KnowledgeCard, ProposalPackType, StudioPreflightSummary } from '../../../shared/types.js';

/**
 * Shared Proposal Studio helpers: pack titles, per-tender output folders, hashing,
 * atomic writes, and bid-team context resolution.
 */

export const PACK_TITLES: Record<ProposalPackType, string> = {
  pack1_gonogo: 'Pack 1 — Go/No-Go & Compliance Matrix',
  pack2_queries: 'Pack 2 — Pre-Bid Clarification Queries',
  pack3_technical: 'Pack 3 — Technical Proposal',
  pack4_declarations: 'Pack 4 — Submission Letter & Declarations',
  financial_framework: 'Financial Framework (A4)',
  custom_document: 'Custom Proposal Document'
};

export function ensureTenderProposalDir(tenderId: string): string {
  const dir = path.join(PROPOSALS_DIR, tenderId.replace(/[^a-zA-Z0-9_-]/g, '_'));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function sha256File(filePath: string): string {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function isCardExpired(card: KnowledgeCard): boolean {
  if (card.card_type !== 'statutory_proof' || !card.valid_until) return false;
  const ts = Date.parse(card.valid_until);
  return !Number.isNaN(ts) && ts < Date.now();
}

export function resolveTeamContext(tenderId: string): {
  lead: CompanyProfile | null;
  jvPartners: CompanyProfile[];
  allMembers: Array<{ company: CompanyProfile; role: 'lead' | 'jv_partner' }>;
  verifiedCards: KnowledgeCard[];
} {
  const team = getTenderBidTeam(tenderId);
  const allMembers: Array<{ company: CompanyProfile; role: 'lead' | 'jv_partner' }> = [];
  for (const m of team) {
    const comp = getCompanyById(m.company_id);
    if (comp) allMembers.push({ company: comp, role: m.role });
  }
  const lead = allMembers.find(m => m.role === 'lead' && m.company.firm_role !== 'jv_partner')?.company ?? null;
  const jvPartners = allMembers.filter(m => m.role === 'jv_partner').map(m => m.company);
  const companyIds = allMembers.map(m => m.company.id);
  const verifiedCards =
    companyIds.length > 0 ? listKnowledgeCards({ companyIds, verifiedOnly: true }).filter(c => !isCardExpired(c)) : [];
  return { lead, jvPartners, allMembers, verifiedCards };
}

/** Builds the non-blocking Proposal Studio pre-flight summary for a tender (S-4, G-11, G-13). */
export function buildTenderStudioPreflight(tenderId: string, now?: Date): StudioPreflightSummary | null {
  const tender = getTenderById(tenderId);
  if (!tender) return null;
  const bidTeam = getTenderBidTeam(tenderId);
  const companies = listCompanies();
  const { verifiedCards } = resolveTeamContext(tenderId);
  return evaluateStudioPreflight({
    bidTeam,
    companies,
    verifiedCardsCount: verifiedCards.length,
    indexedDocsCount: countIndexedClientDocs(tender.cached_dossiers),
    now
  });
}

export function writeBufferAtomically(destPath: string, buffer: Buffer): string {
  const tempPath = `${destPath}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tempPath, buffer);
    fs.renameSync(tempPath, destPath);
  } catch (err) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {
      /* temp file cleanup is best-effort */
    }
    throw err;
  }
  return crypto.createHash('sha256').update(buffer).digest('hex');
}
