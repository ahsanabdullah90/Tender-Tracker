import {
  hasTextAiKeyForTool,
  getTenderById,
  getTenderExtractedText,
  isAiToolEnabled,
  replaceRfpFormsForTender
} from '../db/index.js';
import {
  PROPOSAL_PACK_TYPES,
  type ProposalPackType,
  type RfpFormFidelity,
  type RfpPrescribedForm
} from '../../shared/types.js';
import { buildSmartTenderDigest } from './documentFieldExtractor.js';
import { tryConsumeDailyAiText } from './ingestBudget.js';
import { callTextAiCompletion } from './textAiClient.js';

const FORM_HEADING_RX =
  /^(?:\s*)(?:(?:Section\s+\d+(?:\.\d+)*[:.\-–—]?\s*|\d+(?:\.\d+)*[.)]\s*|\([a-z0-9]+\)\s*))?(?:(TECH-\d+|FIN-\d+|Form\s+(?:of\s+[A-Za-z][A-Za-z0-9&/ ]{1,35}|[A-Z0-9.-]+)|Annex(?:ure)?\s*[A-Z0-9.-]+|Appendix\s*[A-Z0-9.-]+|Schedule\s*[A-Z0-9.-]+|Bid\s+(?:Submission\s+)?Form|Format\s+of\s+CV|Bill\s+of\s+Quantities|BOQ|Affidavit(?:\s+of\s+Non-Blacklisting)?|Undertaking|Power\s+of\s+Attorney|Standard\s+Forms?))\b(?:[:\s\-–—]+([^\n]{0,120}))?/i;

function classifyTargetPack(label: string): ProposalPackType {
  if (/^FIN-\d+|bill\s+of\s+quantities|\bboq\b|financial/i.test(label)) {
    return 'financial_framework';
  }
  if (
    /affidavit|undertaking|bid\s+(?:submission\s+)?form|power\s+of\s+attorney|declaration|integrity\s+pact/i.test(label)
  ) {
    return 'pack4_declarations';
  }
  return 'pack3_technical';
}

function inferSourceFidelity(
  tender: ReturnType<typeof getTenderById>,
  extractedLen: number
): { sourceDoc: string; fidelity: RfpFormFidelity } {
  const dossiers = Array.isArray(tender?.cached_dossiers) ? tender.cached_dossiers : [];
  const docx = dossiers.find(
    d =>
      /\.docx$/i.test(d.localPath || '') ||
      d.mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  );
  if (docx) return { sourceDoc: docx.label || 'RFP.docx', fidelity: 'exact' };

  const legacyDoc = dossiers.find(d => /\.doc$/i.test(d.localPath || '') || d.mimeType === 'application/msword');
  if (legacyDoc) return { sourceDoc: legacyDoc.label || 'RFP.doc', fidelity: 'rebuilt' };

  const pdf = dossiers.find(d => /\.pdf$/i.test(d.localPath || '') || d.mimeType === 'application/pdf');
  if (pdf && extractedLen < 200) {
    return { sourceDoc: pdf.label || 'Scanned RFP.pdf', fidelity: 'manual' };
  }
  if (pdf) {
    return { sourceDoc: pdf.label || 'RFP.pdf', fidelity: 'rebuilt' };
  }
  return { sourceDoc: 'Portal Notice / RFP Text', fidelity: 'rebuilt' };
}

/** Auto-fill template a prescribed form maps to (Upgrade 5.1); `null` means checklist-only. */
export type PrescribedFormTemplate = 'firm_profile' | 'similar_experience' | 'team_cvs' | 'statutory_declarations';

/** Proposal pack each auto-fill template is rendered into (Pack 3 technical tables, Pack 4 statutory tables). */
export const FORM_TEMPLATE_PACK: Record<PrescribedFormTemplate, ProposalPackType> = {
  firm_profile: 'pack3_technical',
  similar_experience: 'pack3_technical',
  team_cvs: 'pack3_technical',
  statutory_declarations: 'pack4_declarations'
};

/**
 * Maps a detected form to the Firm Vault table that pre-fills it: `TECH-1` firm profile (Lead + JV),
 * `TECH-2` similar experience (`project_credential`), `TECH-5`/`TECH-6` team & CVs (`personnel_cv`),
 * `FIN-1` and declaration-style forms (`statutory_proof`). Codes win over title keywords.
 */
export function classifyFormTemplate(
  form: Pick<RfpPrescribedForm, 'form_code' | 'title'>
): PrescribedFormTemplate | null {
  const code = form.form_code.toUpperCase();
  if (code === 'TECH-1') return 'firm_profile';
  if (code === 'TECH-2') return 'similar_experience';
  if (code === 'TECH-5' || code === 'TECH-6' || code === 'FORMAT-OF-CV') return 'team_cvs';
  if (code === 'FIN-1') return 'statutory_declarations';
  if (/^(?:TECH|FIN)-\d+$/.test(code)) return null;

  const title = form.title;
  if (/\bcv\b|curriculum\s+vitae|team\s+composition|key\s+(?:personnel|experts?)/i.test(title)) return 'team_cvs';
  if (/similar\s+(?:experience|assignments?|projects?)|firm'?s?\s+experience|past\s+performance/i.test(title)) {
    return 'similar_experience';
  }
  if (/firm\s+profile|bidder'?s?\s+(?:information|profile)|firm'?s?\s+(?:organi[sz]ation|particulars)/i.test(title)) {
    return 'firm_profile';
  }
  if (
    /affidavit|undertaking|declaration|integrity\s+pact|bid\s+(?:submission\s+)?form|power\s+of\s+attorney/i.test(title)
  ) {
    return 'statutory_declarations';
  }
  return null;
}

interface ScannedRfpFormCandidate {
  form_code: string;
  title: string;
  source_doc: string;
  page_range: string;
  target_pack: ProposalPackType;
  fidelity: RfpFormFidelity;
  raw_excerpt?: string | null;
}

function scanDeterministicRfpForms(
  tender: NonNullable<ReturnType<typeof getTenderById>>,
  extractedText: string
): { found: ScannedRfpFormCandidate[]; sourceDoc: string; fidelity: RfpFormFidelity } {
  const fullText = [extractedText, tender.description || ''].filter(Boolean).join('\n');
  const { sourceDoc, fidelity } = inferSourceFidelity(tender, extractedText.length);

  const rawLines = fullText.split(/\r?\n/);
  const lines: Array<{ text: string; fromCollapsed: boolean }> = rawLines.flatMap<{
    text: string;
    fromCollapsed: boolean;
  }>(raw =>
    raw.length > 140
      ? raw
          .replace(
            /\s+(?=(?:(?:Section\s+\d+(?:\.\d+)*[:.\-–—]?\s*|\d+(?:\.\d+)*[.)]\s*))?(?:TECH-\d+|FIN-\d+|Form\s+(?:of\s+[A-Z][A-Za-z]*|[A-Z0-9-]+)|Annex(?:ure)?\s+[A-Z0-9]+|Appendix\s+[A-Z0-9]+|Schedule\s+[A-Z0-9]+|Bid\s+(?:Submission\s+)?Form|Format\s+of\s+CV|Bill\s+of\s+Quantities|Affidavit(?:\s+of\s+Non-Blacklisting)?|Undertaking|Power\s+of\s+Attorney)\b)/g,
            '\n'
          )
          .split(/\r?\n/)
          .map(text => ({ text, fromCollapsed: true }))
      : [{ text: raw, fromCollapsed: false }]
  );
  const found: ScannedRfpFormCandidate[] = [];
  const seenCodes = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].text.trim();
    if (!line || (!lines[i].fromCollapsed && line.length > 160)) continue;
    const match = (lines[i].fromCollapsed ? line.slice(0, 180) : line).match(FORM_HEADING_RX);
    if (!match) continue;

    const code = match[1].replace(/\s+/g, ' ').trim();
    const normCode = code.toLowerCase();
    if (seenCodes.has(normCode)) continue;
    seenCodes.add(normCode);

    const subtitle = (match[2] || '').trim();
    const title = subtitle ? `${code}: ${subtitle}` : code;
    const estPage = Math.max(1, Math.floor(i / 45) + 1);
    const excerpt = lines
      .slice(i, Math.min(lines.length, i + 4))
      .map(l => l.text)
      .join('\n')
      .slice(0, 400);

    found.push({
      form_code: code.toUpperCase().replace(/\s+/g, '-').slice(0, 24),
      title: title.slice(0, 160),
      source_doc: sourceDoc,
      page_range: `p. ${estPage}`,
      target_pack: classifyTargetPack(title),
      fidelity,
      raw_excerpt: excerpt
    });
  }

  return { found, sourceDoc, fidelity };
}

/**
 * Deterministic page/heading scanner for RFP prescribed forms (docs/15 §6).
 * Scans tender extracted_text & description for Form / Annex / Appendix / Schedule / TECH-n / FIN-n /
 * Bid Form / Affidavit / Undertaking / Format of CV / BOQ headings.
 */
export function detectRfpPrescribedForms(tenderId: string): RfpPrescribedForm[] {
  const tender = getTenderById(tenderId);
  if (!tender) return [];
  const extractedText = getTenderExtractedText(tenderId);
  const { found } = scanDeterministicRfpForms(tender, extractedText);
  return replaceRfpFormsForTender(tenderId, found);
}

function parseAiDetectedForms(
  rawText: string | null,
  defaults: { sourceDoc: string; fidelity: RfpFormFidelity }
): ScannedRfpFormCandidate[] {
  if (!rawText) return [];
  try {
    const cleaned = rawText
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const start = cleaned.indexOf('{');
    const arrStart = cleaned.indexOf('[');
    const rootIdx = arrStart !== -1 && (start === -1 || arrStart < start) ? arrStart : start;
    if (rootIdx === -1) return [];
    const endIdx = rootIdx === arrStart ? cleaned.lastIndexOf(']') : cleaned.lastIndexOf('}');
    if (endIdx <= rootIdx) return [];
    const parsed = JSON.parse(cleaned.slice(rootIdx, endIdx + 1).replace(/,\s*([}\]])/g, '$1')) as {
      forms?: unknown;
    };
    const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.forms) ? parsed.forms : [];
    const validPacks = new Set<string>(PROPOSAL_PACK_TYPES);
    const out: ScannedRfpFormCandidate[] = [];
    for (const item of items.slice(0, 20)) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const rawCode = typeof rec.form_code === 'string' ? rec.form_code.trim() : '';
      const rawTitle = typeof rec.title === 'string' ? rec.title.trim() : '';
      if (!rawCode && !rawTitle) continue;
      const code = (rawCode || rawTitle.slice(0, 24)).toUpperCase().replace(/\s+/g, '-').slice(0, 24);
      const title = (rawTitle || rawCode).slice(0, 160);
      const rawPack = typeof rec.target_pack === 'string' ? rec.target_pack.trim() : '';
      const targetPack: ProposalPackType = validPacks.has(rawPack)
        ? (rawPack as ProposalPackType)
        : classifyTargetPack(`${code} ${title}`);
      const pageRange =
        typeof rec.page_range === 'string' && rec.page_range.trim() ? rec.page_range.trim().slice(0, 32) : 'RFP';
      const excerpt = typeof rec.raw_excerpt === 'string' ? rec.raw_excerpt.trim().slice(0, 400) : null;
      out.push({
        form_code: code,
        title,
        source_doc: defaults.sourceDoc,
        page_range: pageRange,
        target_pack: targetPack,
        fidelity: defaults.fidelity,
        raw_excerpt: excerpt
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Hybrid deterministic + Text AI prescribed RFP form detector: scans regex headings first, then
 * asks `proposal_studio` AI to catch non-standard proformas/schedules/undertakings across the digest.
 */
export async function detectRfpPrescribedFormsWithAi(
  tenderId: string
): Promise<{ forms: RfpPrescribedForm[]; mode: 'deterministic' | 'hybrid_ai' }> {
  const tender = getTenderById(tenderId);
  if (!tender) return { forms: [], mode: 'deterministic' };

  const extractedText = getTenderExtractedText(tenderId);
  const { found, sourceDoc, fidelity } = scanDeterministicRfpForms(tender, extractedText);

  if (
    extractedText.trim().length >= 200 &&
    isAiToolEnabled('proposal_studio') &&
    hasTextAiKeyForTool('proposal_studio') &&
    tryConsumeDailyAiText()
  ) {
    const digest = buildSmartTenderDigest(extractedText, 48_000);
    const raw = await callTextAiCompletion({
      systemPrompt:
        'You identify prescribed bid submission forms, schedules, proformas, BOQs, and statutory undertakings in Pakistani RFP documents. Return strict JSON.',
      userPrompt: `Tender: ${tender.title}\nAlready detected codes: ${found.map(f => f.form_code).join(', ') || 'None'}\n\nRFP Digest:\n${digest}\n\nList ALL prescribed forms, schedules, proformas, CVs, BOQs, affidavits, or declarations required for submission that may not be listed above. Return JSON: {"forms":[{"form_code":"FORM-A","title":"Short descriptive title","target_pack":"pack3_technical|pack4_declarations|financial_framework","page_range":"p. 12","raw_excerpt":"..."}]}.`,
      jsonMode: true,
      temperature: 0.1,
      maxTokens: 1500,
      privacyClass: 'public_tender',
      toolId: 'proposal_studio'
    });

    const aiForms = parseAiDetectedForms(raw, { sourceDoc, fidelity });
    if (aiForms.length > 0) {
      const merged: ScannedRfpFormCandidate[] = [...found];
      const seenCodes = new Set(merged.map(f => f.form_code.toLowerCase()));
      const seenTitles = new Set(
        merged.map(f =>
          f.title
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ' ')
            .trim()
        )
      );
      for (const cand of aiForms) {
        if (merged.length >= 30) break;
        const normCode = cand.form_code.toLowerCase();
        const normTitle = cand.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();
        if (seenCodes.has(normCode) || seenTitles.has(normTitle)) continue;
        seenCodes.add(normCode);
        seenTitles.add(normTitle);
        merged.push(cand);
      }
      return { forms: replaceRfpFormsForTender(tenderId, merged), mode: 'hybrid_ai' };
    }
  }

  return { forms: replaceRfpFormsForTender(tenderId, found), mode: 'deterministic' };
}
