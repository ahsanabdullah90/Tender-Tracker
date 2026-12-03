import { parseDateString } from '../domain/dateParser.js';
import type { KnowledgeBaseItem, KnowledgeCardType } from '../../shared/types.js';

export interface CandidateVaultCard {
  card_type: KnowledgeCardType;
  title: string;
  valid_until: string | null;
  fields: Record<string, unknown>;
}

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

export function parseJsonObjectSafe(raw: string | null | undefined): Record<string, unknown> | null {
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

export function cleanSnippet(text: string, maxLen: number = 350): string {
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
