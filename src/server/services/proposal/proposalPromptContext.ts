import type { CompanyProfile, KnowledgeCard, ProposalOutlineSection, Tender } from '../../../shared/types.js';
import { buildSmartTenderDigest } from '../documentFieldExtractor.js';
import { callTextAiCompletion } from '../textAiClient.js';

/** Stable system prompt shared across Proposal Studio & Gap Analysis for DeepSeek prompt-cache hits. */
export const FIRM_BID_SYSTEM_PROMPT =
  'You are a senior Pakistani public-procurement specialist (PPRA, EPMS, World Bank, ADB). ' +
  'STRICT FACT-LOCK RULE: Ground every claim strictly in the verified Firm Vault evidence and RFP text provided below. ' +
  'Never invent contract values, dates, NTN/PEC numbers, or personnel credentials. ' +
  'Whenever a required fact or document is missing from the Firm Vault, explicitly insert "[ACTION REQUIRED: <what is needed>]".';

/** Strips binary/local disk path fields before serializing a company profile into AI prompts. */
export function sanitizeCompanyForAi(company: CompanyProfile | null | undefined): Record<string, unknown> | null {
  if (!company) return null;
  const {
    logo_path: _logo,
    letterhead_path: _letterhead,
    ...rest
  } = company as CompanyProfile & {
    logo_path?: string | null;
    letterhead_path?: string | null;
  };
  return rest;
}

/**
 * Layer 1 prefix: deterministically sorted Firm Vault companies and verified cards.
 * Keeping this exact ordering at the front maximizes cross-request KV prefix cache hits.
 */
export function buildFirmVaultPrefix(companies: CompanyProfile[], verifiedCards: KnowledgeCard[]): string {
  const cleanCompanies = [...companies]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(sanitizeCompanyForAi)
    .filter(Boolean);

  const sortedCards = [...verifiedCards]
    .sort((a, b) => `${a.card_type}:${a.id}`.localeCompare(`${b.card_type}:${b.id}`))
    .slice(0, 40)
    .map(c => ({
      type: c.card_type,
      title: c.title,
      valid_until: c.valid_until ?? null,
      fields: c.fields
    }));

  return [
    '=== FIRM VAULT CONTEXT ===',
    `Bid Team Profiles:\n${JSON.stringify(cleanCompanies)}`,
    `Verified Knowledge Cards:\n${JSON.stringify(sortedCards)}`
  ].join('\n\n');
}

/**
 * Layer 2 prefix: structured tender metadata + up to `maxRfpChars` (default 48,000 chars)
 * high-signal RFP digest built by `buildSmartTenderDigest`.
 */
export function buildTenderRfpPrefix(tender: Tender, extractedText: string, maxRfpChars: number = 48_000): string {
  const cleanExtracted = (extractedText || '').trim();
  const rfpDigest = cleanExtracted ? buildSmartTenderDigest(cleanExtracted, maxRfpChars) : '';

  return [
    '=== TENDER & FULL RFP CONTEXT ===',
    `Title: ${tender.title}`,
    `Agency: ${tender.organization}`,
    `Reference No: ${tender.reference_no || 'N/A'}`,
    `Closing Date: ${tender.closing_date_formatted || tender.closing_date || 'N/A'}`,
    tender.bid_brief ? `BidBrief JSON: ${JSON.stringify(tender.bid_brief)}` : '',
    tender.description ? `Summary / Notice Text:\n${tender.description.slice(0, 8_000)}` : '',
    rfpDigest ? `Extracted RFP Text (${rfpDigest.length} chars):\n${rfpDigest}` : ''
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * Combines Layer 1 (Firm Vault) + Layer 2 (Tender & Full RFP Digest) in deterministic prefix-cache order,
 * leaving task-specific instructions for the very end of the user prompt.
 */
export function buildSharedBidContextPrefix(params: {
  tender: Tender;
  extractedText: string;
  companies: CompanyProfile[];
  verifiedCards: KnowledgeCard[];
  maxRfpChars?: number;
}): string {
  return [
    buildFirmVaultPrefix(params.companies, params.verifiedCards),
    buildTenderRfpPrefix(params.tender, params.extractedText, params.maxRfpChars ?? 48_000)
  ].join('\n\n');
}

function parseOutlineJson(rawText: string | null): ProposalOutlineSection[] | null {
  if (!rawText) return null;
  try {
    const cleaned = rawText
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const objStart = cleaned.indexOf('{');
    const arrStart = cleaned.indexOf('[');
    const start = arrStart !== -1 && (objStart === -1 || arrStart < objStart) ? arrStart : objStart;
    if (start === -1) return null;
    const isArr = start === arrStart;
    const end = isArr ? cleaned.lastIndexOf(']') : cleaned.lastIndexOf('}');
    if (end <= start) return null;
    const repaired = cleaned.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1');
    const parsed = JSON.parse(repaired) as { sections?: unknown } | unknown[];
    const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.sections) ? parsed.sections : [];
    const sections: ProposalOutlineSection[] = [];
    for (const item of items.slice(0, 10)) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const heading = typeof rec.heading === 'string' ? rec.heading.trim() : '';
      const notes = typeof rec.notes === 'string' ? rec.notes.trim() : '';
      if (!heading) continue;
      sections.push({ heading: heading.slice(0, 160), notes: notes.slice(0, 500) });
    }
    return sections.length >= 2 ? sections : null;
  } catch {
    return null;
  }
}

/**
 * Generates an RFP-tailored custom document outline (3–10 sections) via `proposal_studio` Text AI.
 * Returns `null` when unavailable, disabled, or invalid so callers can fall back deterministically.
 */
export async function generateAiCustomOutline(params: {
  tender: Tender;
  extractedText: string;
  companies: CompanyProfile[];
  verifiedCards: KnowledgeCard[];
  title: string;
  topic: string;
}): Promise<ProposalOutlineSection[] | null> {
  const sharedPrefix = buildSharedBidContextPrefix({
    tender: params.tender,
    extractedText: params.extractedText,
    companies: params.companies,
    verifiedCards: params.verifiedCards
  });

  const userPrompt = `${sharedPrefix}

=== TASK: TAILORED DOCUMENT OUTLINE ===
Design a concise, numbered, high-scoring outline (4 to 8 sections) for a custom bid submission document tailored specifically to this RFP and Firm Vault context.
Document Title: ${params.title}
Operator Topic / Focus: ${params.topic}

Return strictly valid JSON:
{"sections":[{"heading":"1. Section Heading","notes":"Key RFP points and verified Firm Vault evidence to cite"}]}`;

  const raw = await callTextAiCompletion({
    systemPrompt: FIRM_BID_SYSTEM_PROMPT,
    userPrompt,
    jsonMode: true,
    temperature: 0.2,
    maxTokens: 1500,
    privacyClass: 'firm_private',
    toolId: 'proposal_studio'
  });

  return parseOutlineJson(raw);
}

/** Builds a Fact-Locked deterministic section redraft snippet when Text AI is off or unavailable. */
export function buildDeterministicRedraftMarkdown(params: {
  tender: Tender;
  heading: string;
  instructions: string;
  lead: CompanyProfile | null;
  jvPartners: CompanyProfile[];
  verifiedCards: KnowledgeCard[];
  ragItems: Array<{ itemTitle: string; content: string }>;
  currentText?: string;
}): string {
  const { tender, heading, instructions, lead, jvPartners, verifiedCards, ragItems, currentText } = params;
  const lines: string[] = [
    `## ${heading}`,
    '',
    `Prepared for **${tender.organization}** — *${tender.title}*${tender.reference_no ? ` (Ref: ${tender.reference_no})` : ''}.`,
    '',
    `**Redraft Focus:** ${instructions}`,
    ''
  ];
  if (lead) {
    lines.push(
      `**Lead Bidder:** ${lead.legal_name}${jvPartners.length > 0 ? ` (with JV Partners: ${jvPartners.map(j => j.short_name).join(', ')})` : ''}`,
      ''
    );
  }
  const relevantCards = verifiedCards.slice(0, 5);
  if (relevantCards.length > 0) {
    lines.push('### Verified Firm Evidence');
    for (const c of relevantCards) {
      const summary = typeof c.fields?.summary === 'string' && c.fields.summary ? ` — ${c.fields.summary}` : '';
      lines.push(`- **${c.title}** (${c.card_type})${summary}`);
    }
    lines.push('');
  } else {
    lines.push(
      '[ACTION REQUIRED: Add and verify relevant Firm Vault Knowledge Cards to ground this section with verified credentials.]',
      ''
    );
  }
  if (ragItems.length > 0) {
    lines.push('### Past Proposal Reference', ragItems[0].content.slice(0, 500), '');
  }
  if (currentText?.trim()) {
    lines.push('### Operator Draft Context', currentText.trim().slice(0, 800));
  }
  return lines.join('\n');
}
