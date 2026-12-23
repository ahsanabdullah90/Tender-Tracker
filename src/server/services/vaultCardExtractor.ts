import fs from 'fs';
import path from 'path';
import {
  FIRM_VAULT_DIR,
  PROPOSALS_DIR,
  getCompanyById,
  getKnowledgeItemById,
  getProposalDraftById,
  getTenderBidTeam,
  getTenderById,
  listCompanies,
  listKnowledgeCards,
  upsertKnowledgeCard
} from '../db/index.js';
import { extractDocumentText, printableLength } from './documentExtractor.js';
import { tryStartAiTextCall } from './ingestBudget.js';
import { extractVaultScanText } from './ragService.js';
import { callTextAiCompletion } from './textAiClient.js';
import {
  cleanSnippet,
  extractDeterministicVaultCards,
  normalizeCardKey,
  parseJsonObjectSafe,
  parseValidUntilDate,
  type CandidateVaultCard
} from './vaultCardParsers.js';
import {
  KNOWLEDGE_CARD_TYPES,
  type KnowledgeBaseItem,
  type KnowledgeCard,
  type KnowledgeCardType
} from '../../shared/types.js';

export { extractDeterministicVaultCards };

export interface VaultExtractionResult {
  cards: KnowledgeCard[];
  method: 'ai' | 'deterministic';
  skippedDuplicates: number;
}

export interface PromoteDraftResult {
  card: KnowledgeCard;
  source: 'working_docx' | 'docx' | 'tender_metadata';
}

const VALID_CARD_TYPE_SET = new Set<string>(KNOWLEDGE_CARD_TYPES);

async function readVaultDocumentText(item: KnowledgeBaseItem): Promise<string> {
  if (item.extracted_text && item.extracted_text.trim()) {
    return item.extracted_text;
  }
  const vaultRoot = path.resolve(FIRM_VAULT_DIR);
  if (!item.local_path) return '';
  const resolved = path.resolve(item.local_path);
  if (!resolved.startsWith(vaultRoot + path.sep) || !fs.existsSync(resolved)) {
    return '';
  }
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return '';
    const buf = fs.readFileSync(resolved);
    if (item.mime_type?.startsWith('text/')) {
      return buf.toString('utf8');
    }
    const parsed = await extractDocumentText(buf, item.mime_type);
    const text = parsed.text || '';
    if (printableLength(text) < 120 && (item.mime_type === 'application/pdf' || item.mime_type?.startsWith('image/'))) {
      const scanText = await extractVaultScanText(buf, item.mime_type);
      if (scanText) return scanText;
    }
    return text;
  } catch {
    return '';
  }
}

/**
 * Extracts typed, unverified (`verified = 0`) Knowledge Cards from an indexed Firm Vault document.
 * Uses `firm_private` Text AI when configured and within budget, falling back cleanly to deterministic parsing.
 */
export async function extractCardsFromVaultDocument(itemId: string): Promise<VaultExtractionResult | null> {
  const item = getKnowledgeItemById(itemId);
  if (!item) return null;

  const text = await readVaultDocumentText(item);
  if (!text.trim()) {
    return { cards: [], method: 'deterministic', skippedDuplicates: 0 };
  }

  let method: 'ai' | 'deterministic' = 'deterministic';
  let candidates: CandidateVaultCard[] = [];

  if (tryStartAiTextCall('vault_extract')) {
    const rawAi = await callTextAiCompletion({
      privacyClass: 'firm_private',
      toolId: 'vault_extract',
      jsonMode: true,
      temperature: 0.1,
      systemPrompt:
        'You extract factual Firm Vault knowledge cards from company documents. Never invent facts, dates, values, or registrations not grounded in the source text. Return strict JSON: {"cards":[{"card_type":"project_credential|personnel_cv|statutory_proof|methodology_block|boilerplate_block","title":"...","valid_until":"YYYY-MM-DD or null","fields":{"summary":"..."}}]}. Maximum 12 cards.',
      userPrompt: `Document title: ${item.title}\nDocument kind: ${item.doc_kind}\n\nSource text:\n${text.slice(0, 48_000)}`
    });

    const parsed = parseJsonObjectSafe(rawAi);
    const rawCards = Array.isArray(parsed?.cards) ? parsed.cards : [];
    const aiCandidates: CandidateVaultCard[] = [];
    for (const c of rawCards.slice(0, 12)) {
      if (!c || typeof c !== 'object') continue;
      const cardType =
        typeof c.card_type === 'string' && VALID_CARD_TYPE_SET.has(c.card_type)
          ? (c.card_type as KnowledgeCardType)
          : null;
      const title = typeof c.title === 'string' ? c.title.replace(/\s+/g, ' ').trim() : '';
      if (!cardType || !title) continue;
      const fields = c.fields && typeof c.fields === 'object' && !Array.isArray(c.fields) ? { ...c.fields } : {};
      aiCandidates.push({
        card_type: cardType,
        title: title.slice(0, 160),
        valid_until: parseValidUntilDate(typeof c.valid_until === 'string' ? c.valid_until : null),
        fields
      });
    }
    if (aiCandidates.length > 0) {
      candidates = aiCandidates;
      method = 'ai';
    }
  }

  if (candidates.length === 0) {
    candidates = extractDeterministicVaultCards(item, text);
    method = 'deterministic';
  }

  const existingKeys = new Set(
    listKnowledgeCards({ companyId: item.company_id }).map(c => normalizeCardKey(c.card_type, c.title))
  );

  const created: KnowledgeCard[] = [];
  let skippedDuplicates = 0;

  for (const cand of candidates) {
    const key = normalizeCardKey(cand.card_type, cand.title);
    if (existingKeys.has(key)) {
      skippedDuplicates++;
      continue;
    }
    existingKeys.add(key);
    const saved = upsertKnowledgeCard({
      company_id: item.company_id,
      card_type: cand.card_type,
      title: cand.title.slice(0, 160),
      source_item_id: item.id,
      verified: 0,
      valid_until: cand.valid_until,
      fields: cand.fields
    });
    created.push(saved);
  }

  return { cards: created, method, skippedDuplicates };
}

function sliceSectionFromText(fullText: string, sectionHeading?: string): string {
  const cleanFull = (fullText || '').trim();
  if (!sectionHeading || !sectionHeading.trim()) {
    return cleanFull.slice(0, 3500);
  }
  const lines = cleanFull.split(/\r?\n/);
  const target = sectionHeading.trim().toLowerCase();
  const startIdx = lines.findIndex(line => line.toLowerCase().includes(target));
  if (startIdx === -1) {
    return cleanFull.slice(0, 3500);
  }
  return lines.slice(startIdx).join('\n').trim().slice(0, 3500);
}

/**
 * The text to promote from a proposal draft: the operator's override, else the chosen section of the
 * `-WORKING.docx` (preferred) or `.docx`, else the tender summary. Shared with the approved text library (S4).
 */
export async function readDraftBody(
  draft: NonNullable<ReturnType<typeof getProposalDraftById>>,
  tender: NonNullable<ReturnType<typeof getTenderById>>,
  params: { sectionHeading?: string; bodyOverride?: string }
): Promise<{ bodyText: string; source: PromoteDraftResult['source'] }> {
  let source: PromoteDraftResult['source'] = 'tender_metadata';
  let bodyText = '';

  if (params.bodyOverride && params.bodyOverride.trim()) {
    bodyText = params.bodyOverride.trim().slice(0, 3500);
  } else {
    const proposalsRoot = path.resolve(PROPOSALS_DIR);
    const candidateFiles: Array<{ filePath: string | null | undefined; kind: 'working_docx' | 'docx' }> = [
      { filePath: draft.working_docx_path, kind: 'working_docx' },
      { filePath: draft.docx_path, kind: 'docx' }
    ];

    for (const cand of candidateFiles) {
      if (!cand.filePath) continue;
      const resolved = path.resolve(cand.filePath);
      if (!resolved.startsWith(proposalsRoot + path.sep) || !fs.existsSync(resolved)) continue;
      try {
        if (!fs.statSync(resolved).isFile()) continue;
        const buf = fs.readFileSync(resolved);
        const extracted = await extractDocumentText(
          buf,
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        );
        if (extracted.text && extracted.text.trim()) {
          bodyText = sliceSectionFromText(extracted.text, params.sectionHeading);
          source = cand.kind;
          break;
        }
      } catch {
        // Try next candidate
      }
    }

    if (!bodyText) {
      bodyText = (tender.description || tender.title || '').trim().slice(0, 3500);
      source = 'tender_metadata';
    }
  }
  return { bodyText, source };
}

/**
 * Promotes a winning/finalized proposal draft (`-WORKING.docx` preferred over `.docx`) into
 * an unverified (`verified = 0`) Firm Vault `methodology_block`, `project_credential`, or `boilerplate_block` card.
 */
export async function promoteDraftToVault(params: {
  draftId: string;
  companyId?: string;
  cardType?: 'methodology_block' | 'project_credential' | 'boilerplate_block';
  title?: string;
  sectionHeading?: string;
  bodyOverride?: string;
}): Promise<PromoteDraftResult | null> {
  const draft = getProposalDraftById(params.draftId);
  if (!draft) return null;
  const tender = getTenderById(draft.tender_id);
  if (!tender) return null;

  let targetCompany = params.companyId ? getCompanyById(params.companyId) : null;
  if (params.companyId && !targetCompany) {
    throw Object.assign(new Error('Target company not found in Firm Vault'), { code: 'NOT_FOUND' });
  }

  if (!targetCompany) {
    const team = getTenderBidTeam(tender.id);
    const lead = team.find(m => m.role === 'lead') || team[0];
    if (lead) {
      targetCompany = getCompanyById(lead.company_id);
    }
    if (!targetCompany) {
      targetCompany = listCompanies()[0] ?? null;
    }
  }

  if (!targetCompany) {
    throw Object.assign(new Error('Create a company in Firm Vault before promoting winning proposal content'), {
      code: 'NO_COMPANY'
    });
  }

  const { bodyText, source } = await readDraftBody(draft, tender, params);

  const cardType = params.cardType ?? 'methodology_block';
  const rawTitle =
    params.title?.trim() || (cardType === 'project_credential' ? tender.title : `${draft.title} — ${tender.title}`);
  const title = rawTitle.replace(/\s+/g, ' ').trim().slice(0, 160);

  const fields: Record<string, unknown> =
    cardType === 'project_credential'
      ? {
          client: tender.organization,
          reference_no: tender.reference_no || '',
          contract_value_pkr: tender.estimated_value || '',
          sector: (tender.domain_tracks || []).join(', '),
          role: 'Lead Bidder',
          outcome: tender.pipeline_status,
          summary: cleanSnippet(bodyText, 350),
          body: bodyText
        }
      : {
          section_title: params.sectionHeading?.trim() || draft.title,
          domain_tag: (tender.domain_tracks || [])[0] || 'General',
          source_tender: tender.title,
          summary: cleanSnippet(bodyText, 350),
          body: bodyText
        };

  const card = upsertKnowledgeCard({
    company_id: targetCompany.id,
    card_type: cardType,
    title,
    verified: 0,
    fields
  });

  return { card, source };
}
