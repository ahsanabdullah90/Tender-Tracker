import fs from 'fs';
import path from 'path';
import type { ChecklistSummary, OneDriveDeliverableMatch, TenderChecklistItem } from '../../shared/bidControlTypes.js';
import type { GapReport } from '../../shared/types.js';
import { collectRegistrationExpiryWarnings, type RegistrationExpiryWarningsSummary } from '../../shared/vaultExpiry.js';
import {
  getChecklistSummary,
  getTenderBidTeam,
  getTenderById,
  listChecklistItems,
  listCompanies,
  listRfpForms,
  updateChecklistItem,
  upsertSeededChecklistItem
} from '../db/index.js';
import { matchDeliverableToChecklistItem, saysNoPayment } from '../domain/bidChecklistDomain.js';
import { BID_FOLDER_MARKER, BID_PORTAL_SHORTCUT, defaultBidFolderSync } from './bidFolderSync.js';

export interface SeedChecklistResult {
  items: TenderChecklistItem[];
  summary: ChecklistSummary;
  matchedFromOneDrive: OneDriveDeliverableMatch[];
  expiryWarnings: RegistrationExpiryWarningsSummary;
}

/**
 * Computes registration expiry warnings for the tender's assigned bid team companies,
 * falling back to the primary own company when no bid team is assigned yet.
 */
export function getTenderExpiryWarnings(tenderId: string): RegistrationExpiryWarningsSummary {
  const companies = listCompanies();
  if (companies.length === 0) {
    return { warnings: [], expiredCount: 0, expiringSoonCount: 0 };
  }
  const team = getTenderBidTeam(tenderId);
  if (team.length > 0) {
    const teamIds = new Set(team.map(m => m.company_id));
    return collectRegistrationExpiryWarnings(companies.filter(c => teamIds.has(c.id)));
  }
  const primary =
    companies.find(c => c.firm_role === 'own_primary') ??
    companies.find(c => c.firm_role !== 'jv_partner') ??
    companies[0];
  return collectRegistrationExpiryWarnings(primary ? [primary] : []);
}

function collectOneDriveFilenames(folderPath: string): string[] {
  const names: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 2) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === BID_FOLDER_MARKER || entry.name === BID_PORTAL_SHORTCUT) continue;
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        names.push(entry.name);
      }
    }
  };
  walk(folderPath, 0);
  return names;
}

/**
 * Scans the tender's active OneDrive bid folder (when enabled & present) and links matching
 * deliverables (e.g. `TECH-1`, `FIN-1`, `CDR`, `BOQ`) to checklist items without overwriting
 * items the operator already linked or marked N/A.
 */
export function syncOneDriveDeliverablesToChecklist(
  tenderId: string,
  folderPathOverride?: string
): OneDriveDeliverableMatch[] {
  const folderPath = folderPathOverride ?? defaultBidFolderSync.getStatus(tenderId).path;
  if (!folderPath) return [];
  const filenames = collectOneDriveFilenames(folderPath);
  if (filenames.length === 0) return [];

  const items = listChecklistItems(tenderId);
  const matches: OneDriveDeliverableMatch[] = [];
  for (const item of items) {
    if (item.status === 'na') continue;
    if (item.linked_file && filenames.includes(item.linked_file)) continue;
    const matched = matchDeliverableToChecklistItem(filenames, item.title, item.source_ref);
    if (!matched) continue;
    updateChecklistItem(item.id, {
      linked_file: matched,
      status: item.status === 'needed' ? 'ready' : item.status
    });
    matches.push({ itemId: item.id, title: item.title, filename: matched });
  }
  return matches;
}

/**
 * Auto-seeds submission checklist items from prescribed RFP forms, compliance gaps, and
 * `SUM-1` bid security / tender fee fields, then links any matching OneDrive deliverables.
 */
export function seedTenderChecklist(tenderId: string): SeedChecklistResult | null {
  const tender = getTenderById(tenderId);
  if (!tender) return null;

  let sortOrder = 0;

  // 1. Prescribed RFP forms (`status !== 'skip'`)
  const forms = listRfpForms(tenderId).filter(f => f.status !== 'skip');
  for (const form of forms) {
    upsertSeededChecklistItem({
      tender_id: tenderId,
      category: 'form',
      title: form.form_code ? `${form.form_code} — ${form.title}` : form.title,
      source_ref: form.form_code || null,
      due_at: tender.closing_date ?? null,
      sort_order: sortOrder++
    });
  }

  // 2. High/medium compliance gaps from `gap_report`
  const gapReport = tender.gap_report as GapReport | null | undefined;
  if (gapReport && Array.isArray(gapReport.gaps)) {
    for (const gap of gapReport.gaps) {
      if (gap.risk_level !== 'high' && gap.risk_level !== 'medium') continue;
      upsertSeededChecklistItem({
        tender_id: tenderId,
        category: 'compliance',
        title: gap.requirement,
        source_ref: gap.area || null,
        due_at: tender.closing_date ?? null,
        sort_order: sortOrder++
      });
    }
  }

  // 3. Bid security / CDR and tender fee from `SUM-1` structured summary
  const summary = tender.structured_summary;
  if (summary?.bidSecurity && !saysNoPayment(summary.bidSecurity)) {
    upsertSeededChecklistItem({
      tender_id: tenderId,
      category: 'financial',
      title: `Bid Security / CDR (${summary.bidSecurity})`,
      source_ref: 'CDR',
      due_at: tender.closing_date ?? null,
      sort_order: sortOrder++
    });
  }
  if (summary?.tenderFee && !saysNoPayment(summary.tenderFee, { allowFree: true })) {
    upsertSeededChecklistItem({
      tender_id: tenderId,
      category: 'financial',
      title: `Tender Fee / Challan (${summary.tenderFee})`,
      source_ref: 'Tender Fee',
      due_at: tender.closing_date ?? null,
      sort_order: sortOrder++
    });
  }

  const matchedFromOneDrive = syncOneDriveDeliverablesToChecklist(tenderId);
  return {
    items: listChecklistItems(tenderId),
    summary: getChecklistSummary(tenderId),
    matchedFromOneDrive,
    expiryWarnings: getTenderExpiryWarnings(tenderId)
  };
}
