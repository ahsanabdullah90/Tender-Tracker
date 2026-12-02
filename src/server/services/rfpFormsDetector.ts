import { getTenderById, getTenderExtractedText, replaceRfpFormsForTender } from '../db/index.js';
import type { ProposalPackType, RfpFormFidelity, RfpPrescribedForm } from '../../shared/types.js';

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

/**
 * Deterministic page/heading scanner for RFP prescribed forms (docs/15 §6).
 * Scans tender extracted_text & description for Form / Annex / Appendix / Schedule / TECH-n / FIN-n /
 * Bid Form / Affidavit / Undertaking / Format of CV / BOQ headings.
 */
export function detectRfpPrescribedForms(tenderId: string): RfpPrescribedForm[] {
  const tender = getTenderById(tenderId);
  if (!tender) return [];

  const extractedText = getTenderExtractedText(tenderId);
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
  const found: Array<{
    form_code: string;
    title: string;
    source_doc: string;
    page_range: string;
    target_pack: ProposalPackType;
    fidelity: RfpFormFidelity;
    raw_excerpt?: string | null;
  }> = [];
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

  return replaceRfpFormsForTender(tenderId, found);
}
