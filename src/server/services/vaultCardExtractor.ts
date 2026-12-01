import fs from 'fs';
import path from 'path';
import {
  FIRM_VAULT_DIR,
  PROPOSALS_DIR,
  getCompanyById,
  getDeepSeekApiKey,
  getKnowledgeItemById,
  getProposalDraftById,
  getTenderBidTeam,
  getTenderById,
  listCompanies,
  listKnowledgeCards,
  upsertKnowledgeCard
} from '../db/index.js';
import { parseDateString } from '../domain/dateParser.js';
import { extractDocumentText } from './documentExtractor.js';
import { tryConsumeDailyAiText } from './ingestBudget.js';
import { callTextAiCompletion } from './textAiClient.js';
import {
  KNOWLEDGE_CARD_TYPES,
  type KnowledgeBaseItem,
  type KnowledgeCard,
  type KnowledgeCardType
} from '../../shared/types.js';

export interface VaultExtractionResult {
  cards: KnowledgeCard[];
  method: 'ai' | 'deterministic';
  skippedDuplicates: number;
}

export interface PromoteDraftResult {
  card: KnowledgeCard;
  source: 'working_docx' | 'docx' | 'tender_metadata';
}

interface CandidateVaultCard {
  card_type: KnowledgeCardType;
  title: string;
  valid_until: string | null;
  fields: Record<string, any>;
}

const VALID_CARD_TYPE_SET = new Set<string>(KNOWLEDGE_CARD_TYPES);

export function normalizeCardKey(cardType: string, title: string): string {
  return `${cardType.trim().toLowerCase()}::${title.replace(/\s+/g, ' ').trim().toLowerCase()}`;
}

export function parseValidUntilDate(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = parseDateString(trimmed);
  if (parsed) {
    const ms = Date.parse(parsed);
    if (Number.isFinite(ms)) {
      return new Date(ms).toISOString().slice(0, 10);
    }
  }
  const directMs = Date.parse(trimmed);
  if (Number.isFinite(directMs)) {
    return new Date(directMs).toISOString().slice(0, 10);
  }
  return null;
}

function parseJsonObjectSafe(raw: string | null | undefined): Record<string, any> | null {
  if (!raw || typeof raw !== 'string') return null;
  let cleaned = raw.trim();
  cleaned = cleaned
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function cleanSnippet(text: string, maxLen: number = 350): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function extractExpiryNearKeyword(text: string): string | null {
  const m = text.match(
    /\b(?:valid\s+(?:until|up\s*to|thru|through)|expir(?:y|es|ation)\s*(?:date)?)\s*[:\-]?\s*([^\n,;]{4,30})/i
  );
  if (m) {
    const dt = parseValidUntilDate(m[1]);
    if (dt) return dt;
  }
  return null;
}

function splitSectionsFromText(text: string, maxSections: number = 4): Array<{ heading: string; body: string }> {
  const lines = text.split(/\r?\n/).map(l => l.trim());
  const sections: Array<{ heading: string; bodyLines: string[] }> = [];
  const headingRx = /^(?:\d+(?:\.\d+)*[.)]\s+[A-Z][^\n]{3,90}|#{1,3}\s+[^\n]{3,90}|[A-Z][A-Z0-9\s,&/-]{4,60}:?)$/;

  for (const line of lines) {
    if (!line) continue;
    if (headingRx.test(line) && line.length <= 95) {
      sections.push({
        heading: line
          .replace(/^#{1,3}\s+/, '')
          .replace(/:$/, '')
          .trim(),
        bodyLines: []
      });
    } else if (sections.length > 0) {
      sections[sections.length - 1].bodyLines.push(line);
    } else {
      sections.push({ heading: '', bodyLines: [line] });
    }
  }

  return sections
    .map(s => ({
      heading: s.heading,
      body: s.bodyLines.join('\n').trim().slice(0, 1200)
    }))
    .filter(s => s.body.length >= 25)
    .slice(0, maxSections);
}

/**
 * Deterministic fallback extractor turning uploaded Vault documents (CVs, work orders,
 * statutory certificates, past proposals, company profiles) into typed Knowledge Cards.
 */
export function extractDeterministicVaultCards(
  item: Pick<KnowledgeBaseItem, 'title' | 'doc_kind'>,
  rawText: string
): CandidateVaultCard[] {
  const text = (rawText || '').trim();
  if (!text) return [];

  const expiry = extractExpiryNearKeyword(text);
  const cards: CandidateVaultCard[] = [];

  if (item.doc_kind === 'statutory_certificate') {
    const patterns: Array<{ rx: RegExp; label: string; extractRef: RegExp | null }> = [
      {
        rx: /\bpec\b|pakistan\s+engineering\s+council/i,
        label: 'PEC Registration',
        extractRef: /\b(?:C[-\s]?[1-6]|CE[-\s]?\d{2}|EE[-\s]?\d{2}|ME[-\s]?\d{2}|PEC[-\s:/#]*[A-Z0-9-]+)\b/i
      },
      {
        rx: /\bntn\b|national\s+tax\s+number|active\s+tax\s*payer/i,
        label: 'NTN / Active Tax Payer',
        extractRef: /\b\d{7}-\d\b/
      },
      {
        rx: /\b(gst|strn|sales\s+tax|pst|srb|kpra|pra|bra)\b/i,
        label: 'Sales Tax / Revenue Registration',
        extractRef: null
      },
      { rx: /\bsecp\b|securities\s+and\s+exchange/i, label: 'SECP Incorporation', extractRef: null },
      { rx: /\bpseb\b|pakistan\s+software\s+export/i, label: 'PSEB Registration', extractRef: null },
      {
        rx: /\biso\s*(?:9001|14001|27001|45001)\b/i,
        label: 'ISO Certification',
        extractRef: /\bISO\s*(?:9001|14001|27001|45001)(?::\d{4})?\b/i
      },
      {
        rx: /\baudited\s+(?:accounts|financial\s+statements?)\b/i,
        label: 'Audited Financial Accounts',
        extractRef: null
      }
    ];

    for (const pat of patterns) {
      if (!pat.rx.test(text)) continue;
      const refMatch = pat.extractRef ? text.match(pat.extractRef)?.[0] : undefined;
      cards.push({
        card_type: 'statutory_proof',
        title: refMatch ? `${pat.label} (${refMatch})` : pat.label,
        valid_until: expiry,
        fields: {
          credential_type: pat.label,
          ...(refMatch ? { reference_no: refMatch } : {}),
          summary: cleanSnippet(text, 280)
        }
      });
    }

    if (cards.length === 0) {
      cards.push({
        card_type: 'statutory_proof',
        title: item.title,
        valid_until: expiry,
        fields: { summary: cleanSnippet(text, 280) }
      });
    }
    return cards.slice(0, 6);
  }

  if (item.doc_kind === 'cv') {
    const nameMatch = text.match(/(?:^|\n)\s*(?:Name|Candidate\s*Name|Expert\s*Name)\s*[:\-]\s*([^\n]{3,80})/i);
    const firstLine =
      text
        .split(/\r?\n/)
        .map(l => l.trim())
        .find(l => l.length >= 3 && l.length <= 70) || item.title;
    const personName = (nameMatch?.[1] || firstLine || item.title).replace(/\s+/g, ' ').trim();
    const degree =
      text
        .match(/\b(Ph\.?D\.?|M\.?Sc\.?|M\.?S\.?|M\.?B\.?A\.?|B\.?Sc\.?|B\.?E\.?|B\.?S\.?)\b[^\n,;]{0,50}/i)?.[0]
        ?.trim() || '';
    const exp = text.match(/\b(\d{1,2}\+?)\s+years?\b(?:\s+of\s+experience)?/i)?.[0]?.trim() || '';
    const role =
      text.match(/(?:^|\n)\s*(?:Role|Designation|Position|Title)\s*[:\-]\s*([^\n]{3,80})/i)?.[1]?.trim() || '';

    cards.push({
      card_type: 'personnel_cv',
      title: role ? `${personName} — ${role}` : personName,
      valid_until: null,
      fields: {
        full_name: personName,
        ...(role ? { proposed_role: role } : {}),
        ...(degree ? { highest_degree: degree } : {}),
        ...(exp ? { experience: exp } : {}),
        summary: cleanSnippet(text, 320)
      }
    });
    return cards;
  }

  if (item.doc_kind === 'work_order_or_certificate') {
    const valueMatch =
      text.match(/(?:PKR|Rs\.?|USD|\$)\s*[0-9,]+(?:\.[0-9]+)?(?:\s*(?:million|billion|M|B))?/i)?.[0]?.trim() || '';
    const clientMatch =
      text
        .match(/(?:Client|Authority|Organization|Procuring\s+Agency|Employer)\s*[:\-]\s*([^\n]{3,100})/i)?.[1]
        ?.trim() || '';
    const refMatch =
      text
        .match(/(?:Ref(?:erence)?|Work\s+Order|Contract\s+No\.?|PO\s+No\.?)\s*[:\-#]?\s*([A-Z0-9/_-]{4,40})/i)?.[1]
        ?.trim() || '';

    cards.push({
      card_type: 'project_credential',
      title: item.title,
      valid_until: null,
      fields: {
        ...(clientMatch ? { client: clientMatch } : {}),
        ...(valueMatch ? { contract_value_pkr: valueMatch } : {}),
        ...(refMatch ? { reference_no: refMatch } : {}),
        role: 'Lead Bidder',
        summary: cleanSnippet(text, 350)
      }
    });
    return cards;
  }

  const targetType: KnowledgeCardType = item.doc_kind === 'past_proposal' ? 'methodology_block' : 'boilerplate_block';
  const sections = splitSectionsFromText(text, 4);
  if (sections.length === 0) {
    return [
      {
        card_type: targetType,
        title: item.title,
        valid_until: null,
        fields: {
          summary: cleanSnippet(text, 350),
          body: text.slice(0, 1200)
        }
      }
    ];
  }

  return sections.map((sec, idx) => ({
    card_type: targetType,
    title: sec.heading
      ? `${item.title} — ${sec.heading}`
      : sections.length > 1
        ? `${item.title} (Part ${idx + 1})`
        : item.title,
    valid_until: null,
    fields: {
      section_title: sec.heading || item.title,
      summary: cleanSnippet(sec.body, 320),
      body: sec.body
    }
  }));
}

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
    return parsed.text || '';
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

  if (getDeepSeekApiKey() && tryConsumeDailyAiText()) {
    const rawAi = await callTextAiCompletion({
      privacyClass: 'firm_private',
      jsonMode: true,
      temperature: 0.1,
      systemPrompt:
        'You extract factual Firm Vault knowledge cards from company documents. Never invent facts, dates, values, or registrations not grounded in the source text. Return strict JSON: {"cards":[{"card_type":"project_credential|personnel_cv|statutory_proof|methodology_block|boilerplate_block","title":"...","valid_until":"YYYY-MM-DD or null","fields":{"summary":"..."}}]}. Maximum 6 cards.',
      userPrompt: `Document title: ${item.title}\nDocument kind: ${item.doc_kind}\n\nSource text:\n${text.slice(0, 12_000)}`
    });

    const parsed = parseJsonObjectSafe(rawAi);
    const rawCards = Array.isArray(parsed?.cards) ? parsed.cards : [];
    const aiCandidates: CandidateVaultCard[] = [];
    for (const c of rawCards.slice(0, 6)) {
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
    const err: any = new Error('Target company not found in Firm Vault');
    err.code = 'NOT_FOUND';
    throw err;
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
    const err: any = new Error('Create a company in Firm Vault before promoting winning proposal content');
    err.code = 'NO_COMPANY';
    throw err;
  }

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

  const cardType = params.cardType ?? 'methodology_block';
  const rawTitle =
    params.title?.trim() || (cardType === 'project_credential' ? tender.title : `${draft.title} — ${tender.title}`);
  const title = rawTitle.replace(/\s+/g, ' ').trim().slice(0, 160);

  const fields: Record<string, any> =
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
