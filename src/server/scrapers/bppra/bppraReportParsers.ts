import { BPPRA_REPORT_API_BASE, BppraDetailMeta, normalizeBppraUrl } from './bppraUrls.js';

/** Deterministic parsers for the BPPRA NIT, RFP and PQN report APIs (bid brief, FTS text, BOQ link, corrigenda). */

/** One object from a BPPRA report API payload. Values are untrusted JSON; read them via cleanText/Number. */
export type BppraJsonRow = Record<string, unknown>;

/** Narrows an untrusted payload to a {@link BppraJsonRow}, or null when it is not a plain object. */
export function asJsonRow(val: unknown): BppraJsonRow | null {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as BppraJsonRow) : null;
}

/**
 * Decodes a BPPRA array field, which may arrive as an array, a JSON string, or a JSON string wrapped in a
 * one-element array. Elements are returned as-is (callers skip non-objects).
 */
export function parseJsonArrayField(val: unknown): BppraJsonRow[] {
  let cur: unknown = val;
  for (let depth = 0; depth < 3; depth++) {
    if (typeof cur === 'string') {
      const trimmed = cur.trim();
      if (!trimmed || trimmed === 'null' || !trimmed.startsWith('[')) return [];
      try {
        cur = JSON.parse(trimmed);
        continue;
      } catch {
        return [];
      }
    }
    if (Array.isArray(cur)) {
      const curArr = cur as BppraJsonRow[];
      const first: unknown = curArr[0];
      if (curArr.length === 1 && typeof first === 'string' && first.trim().startsWith('[')) {
        try {
          cur = JSON.parse(first.trim());
          continue;
        } catch {
          return curArr;
        }
      }
      return curArr;
    }
    return [];
  }
  return Array.isArray(cur) ? (cur as BppraJsonRow[]) : [];
}

function cleanText(val: unknown): string {
  return typeof val === 'string' ? val.replace(/\s+/g, ' ').trim() : '';
}

function pushUnique(arr: string[], value: string) {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (!clean) return;
  if (!arr.some(existing => existing.toLowerCase() === clean.toLowerCase())) {
    arr.push(clean);
  }
}

function resolveBoqPdfUrl(attachDoc: string): string | null {
  if (!attachDoc || !/\.pdf$/i.test(attachDoc)) return null;
  if (/^https?:\/\//i.test(attachDoc)) return normalizeBppraUrl(attachDoc);
  const rel = attachDoc.replace(/^\/+/, '');
  const prefix = /^(?:Images|Upload|Uploads|Documents|Reports)\//i.test(rel) ? '' : 'Images/BOQManual/';
  return `${BPPRA_REPORT_API_BASE}/${prefix}${rel
    .split('/')
    .map(s => encodeURIComponent(s))
    .join('/')}`;
}

function resolveBppraAttachmentUrl(raw: string): string | null {
  const trimmed = cleanText(raw);
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return normalizeBppraUrl(trimmed);
  if (!/\.(pdf|docx?|xlsx?|jpe?g|png|webp)(\?|$)/i.test(trimmed)) return null;
  const rel = trimmed.replace(/^\/+/, '');
  const prefix = /^(?:Images|Upload|Uploads|Documents|Reports)\//i.test(rel) ? '' : 'Images/BOQManual/';
  return `${BPPRA_REPORT_API_BASE}/${prefix}${rel
    .split('/')
    .map(s => encodeURIComponent(s))
    .join('/')}`;
}

const BPPRA_DOC_KEYS = [
  'AttachDocument',
  'CorrigendumDocument',
  'CorrigendumFile',
  'FilePath',
  'DocumentPath',
  'Attachment',
  'FileName',
  'DocumentUrl',
  'AttachFile',
  'AttachmentUrl',
  'BOQDocument',
  'NITDocument',
  'RFPDocument',
  'TORFile',
  'TORUrl',
  'PQDocument',
  'EOIDocument',
  'DocumentFile'
] as const;

function extractBppraRowAttachmentUrls(rows: BppraJsonRow[]): string[] {
  const urls: string[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    for (const key of BPPRA_DOC_KEYS) {
      const resolved = resolveBppraAttachmentUrl(cleanText(row[key]));
      if (resolved && !urls.includes(resolved)) urls.push(resolved);
    }
  }
  return urls;
}

function extractBppraPayloadAttachmentUrls(raw: BppraJsonRow, ...groups: BppraJsonRow[][]): string[] {
  const extraGroups = [...groups, parseJsonArrayField(raw.Attachments), parseJsonArrayField(raw.Documents)];
  const out: string[] = [];
  for (const group of extraGroups) {
    for (const u of extractBppraRowAttachmentUrls(group)) {
      if (!out.includes(u)) out.push(u);
    }
  }
  return out;
}

function combineAttachmentUrls(boqPdfUrl: string | null, extraUrls: string[]): string[] {
  const out: string[] = [];
  if (boqPdfUrl) out.push(boqPdfUrl);
  for (const u of extraUrls) {
    if (u && !out.includes(u)) out.push(u);
  }
  return out;
}

function extractBppraEligibility(eligibility: BppraJsonRow[]): {
  requiredRegistrations: string[];
  requiredExperience: string | null;
  eligibilityTextLines: string[];
} {
  const requiredRegistrations: string[] = [];
  const experienceParts: string[] = [];
  const eligibilityTextLines: string[] = [];

  for (const row of eligibility) {
    if (!row || typeof row !== 'object') continue;
    const factor = cleanText(row.EligibilityFactor);
    const desc = cleanText(row.FactorDescription);
    const reqDoc = cleanText(row.RequiredDocument);
    const combined = `${factor} ${desc} ${reqDoc}`;

    if (row.IncomeTaxCheck || /\b(tax payer|atl|ntn|income tax)\b/i.test(combined)) {
      pushUnique(requiredRegistrations, 'NTN / Active Tax Payer (ATL)');
    }
    if (row.BRARegistrationcheck || row.BRACheck || /\b(bra|balochistan revenue)\b/i.test(combined)) {
      pushUnique(requiredRegistrations, 'BRA Registration');
    }
    if (row.PECCheck || /\b(pec|pakistan engineering council)\b/i.test(combined)) {
      pushUnique(
        requiredRegistrations,
        cleanText(row.SpecializedCode) ? `PEC (${cleanText(row.SpecializedCode)})` : 'PEC Registration'
      );
    }
    if (row.SalesTaxCheck || /\b(gst|sales tax|strn)\b/i.test(combined)) {
      pushUnique(requiredRegistrations, 'Sales Tax / GST');
    }
    if (!row.IncomeTaxCheck && !row.BRARegistrationcheck && !row.BRACheck && !row.PECCheck && !row.SalesTaxCheck) {
      if (/registration|license|certificate/i.test(factor)) {
        pushUnique(requiredRegistrations, factor);
      }
    }

    if (
      row.RelevantCheck ||
      row.FinancialCapabilityCheck ||
      /\b(experience|turnover|financial capacity|financial capability|similar nature|similar assignment|annual)\b/i.test(
        `${factor} ${desc}`
      )
    ) {
      const expLine = desc || factor;
      if (expLine && !experienceParts.includes(expLine)) {
        experienceParts.push(expLine);
      }
    }

    const line = [factor, desc, reqDoc ? `Doc: ${reqDoc}` : ''].filter(Boolean).join(' — ');
    if (line) eligibilityTextLines.push(line);
  }

  return {
    requiredRegistrations,
    requiredExperience: experienceParts.length > 0 ? experienceParts.join('; ').slice(0, 500) : null,
    eligibilityTextLines
  };
}

/**
 * Parses the JSON response from `GetProc_NITItemsReportDataHTML?id=<id>` into
 * deterministic `BidBrief`, FTS5 `extractedText`, BOQ PDF URL, and corrigendum flag.
 */
export function parseBppraNitApiResponse(payload: unknown): BppraDetailMeta | null {
  const raw = asJsonRow(payload);
  if (!raw) return null;
  const biddingArr = parseJsonArrayField(raw.BiddingData);
  const bd = asJsonRow(biddingArr[0]);
  if (!bd) return null;

  const bidId = Number(bd.Bidding_ID ?? bd.BidIdCopy ?? 0);
  const eligibility = parseJsonArrayField(raw.EligibilityCriteria);
  const tenderItems = parseJsonArrayField(raw.TenderItems);
  const corrigenda = parseJsonArrayField(raw.CorrigendumData);

  // 1. Bid Security
  const secPct = Number(bd.BidSecurityPercentage);
  let bidSecurityAmount: string | null = null;
  if (Number.isFinite(secPct) && secPct > 0) {
    const payType = cleanText(bd.BidPaymentType);
    const payMethod = cleanText(bd.BidSecurityPaymentMethod);
    const methodLabel = payType || (payMethod && !/^[\d,\s]+$/.test(payMethod) ? payMethod : '');
    bidSecurityAmount = methodLabel ? `${secPct}% (${methodLabel.replace(/,(?=\S)/g, ', ')})` : `${secPct}%`;
  } else if (cleanText(bd.BidSecurity)) {
    bidSecurityAmount = cleanText(bd.BidSecurity);
  }

  // 2. Tender Document Fee
  const docFee = Number(bd.TenderDocFee);
  const tenderFee = Number.isFinite(docFee) && docFee > 0 ? `PKR ${docFee.toLocaleString('en-US')}` : null;

  // 3. Required Registrations & Experience from EligibilityCriteria
  const { requiredRegistrations, requiredExperience, eligibilityTextLines } = extractBppraEligibility(eligibility);

  // 4. Deliverables summary
  const deliverablesSummary: string[] = [];
  const itemTextLines: string[] = [];
  for (const item of tenderItems) {
    if (!item || typeof item !== 'object') continue;
    const name = cleanText(item.ItemName || item.SubItemName || item.SubsubItemName || item.ItemDetail);
    const detail = cleanText(item.ItemDetail);
    const qty =
      item.Quantity !== null && item.Quantity !== undefined && item.Quantity !== '' ? String(item.Quantity).trim() : '';
    if (!name) continue;
    const line = qty ? `${name} (Qty: ${qty})` : name;
    if (deliverablesSummary.length < 8) pushUnique(deliverablesSummary, line);
    itemTextLines.push(detail && detail !== name ? `${line}: ${detail}` : line);
  }
  if (deliverablesSummary.length === 0) {
    for (const candidate of [
      cleanText(bd.ProcurementTitle) || cleanText(bd.TenderName),
      cleanText(bd.Nature) ? `Scope: ${cleanText(bd.Nature)}` : '',
      cleanText(bd.ProcurementCategory) ? `Category: ${cleanText(bd.ProcurementCategory)}` : ''
    ]) {
      if (candidate && deliverablesSummary.length < 5) pushUnique(deliverablesSummary, candidate);
    }
  }

  // 5. Bid Method
  const methodParts = [cleanText(bd.Method), cleanText(bd.EVALUATIONTYPE), cleanText(bd.Criteria)].filter(Boolean);
  const bidMethod = methodParts.length > 0 ? methodParts.join(' • ') : null;

  // 6. BOQ PDF URL
  const boqPdfUrl = resolveBoqPdfUrl(cleanText(bd.AttachDocument));

  // 7. FTS5 searchable text
  const textSections: string[] = [];
  const budgetNum = Number(bd.ApprovedBudget);
  const headerFields = [
    cleanText(bd.TSENumber) ? `Reference: ${cleanText(bd.TSENumber)}` : '',
    cleanText(bd.TenderName || bd.ProcurementTitle),
    cleanText(bd.AgencyName || bd.Agency) ? `Procuring Agency: ${cleanText(bd.AgencyName || bd.Agency)}` : '',
    cleanText(bd.BiddingPlace) ? `Submission Place: ${cleanText(bd.BiddingPlace)}` : '',
    cleanText(bd.Address) ? `Address: ${cleanText(bd.Address)}` : '',
    bd.ApprovedBudget !== null &&
    bd.ApprovedBudget !== undefined &&
    bd.ApprovedBudget !== '' &&
    Number.isFinite(budgetNum)
      ? `Approved Budget: PKR ${budgetNum.toLocaleString('en-US')}`
      : '',
    bidMethod ? `Method: ${bidMethod}` : '',
    tenderFee ? `Tender Fee: ${tenderFee}` : '',
    bidSecurityAmount ? `Bid Security: ${bidSecurityAmount}` : ''
  ].filter(Boolean);

  if (headerFields.length > 0) textSections.push(headerFields.join(' | '));
  if (eligibilityTextLines.length > 0) textSections.push(`Eligibility: ${eligibilityTextLines.join(' ; ')}`);
  if (itemTextLines.length > 0) textSections.push(`Items: ${itemTextLines.slice(0, 40).join(' ; ')}`);

  const attachmentUrls = combineAttachmentUrls(
    boqPdfUrl,
    extractBppraPayloadAttachmentUrls(raw, [bd], tenderItems, corrigenda)
  );

  return {
    bidId,
    bidBrief: {
      bidSecurityAmount,
      tenderFee,
      requiredRegistrations,
      requiredExperience,
      deliverablesSummary,
      bidMethod
    },
    extractedText: textSections.join('\n').trim(),
    boqPdfUrl,
    attachmentUrls: attachmentUrls.length > 0 ? attachmentUrls : undefined,
    isCorrigendum: Boolean(bd.IsCorrigendum || corrigenda.length > 0)
  };
}

/**
 * Parses the JSON response from `api/CSDocument/GetRFPReportLatest/<id>` into deterministic `BidBrief` and FTS5 text.
 */
export function parseBppraRfpApiResponse(payload: unknown): BppraDetailMeta | null {
  const raw = asJsonRow(payload);
  if (!raw) return null;
  const docs = parseJsonArrayField(raw.Document);
  const doc = asJsonRow(docs[0]);
  if (!doc) return null;

  const bidId = Number(doc.RFP_ID ?? doc.ID ?? 0);
  const secPct = Number(doc.BidSecurityPercentage);
  let bidSecurityAmount: string | null = null;
  if (Number.isFinite(secPct) && secPct > 0) {
    bidSecurityAmount = `${secPct}%`;
  } else {
    const rawSec = cleanText(doc.BidSecurity);
    if (rawSec && rawSec !== '0') bidSecurityAmount = rawSec;
  }

  const rawFee = Number(doc.TenderDocFee ?? doc.PayableAmount);
  const tenderFee = Number.isFinite(rawFee) && rawFee > 0 ? `PKR ${rawFee.toLocaleString('en-US')}` : null;

  const qWeight = Number(doc.QualityWeightage);
  const cWeight = Number(doc.CostWeightage);
  const qMarks = Number(doc.QualifyingMarks);
  const methodParts = [
    cleanText(doc.Method),
    Number.isFinite(qWeight) && qWeight > 0 && Number.isFinite(cWeight) && cWeight > 0
      ? `QCBS ${qWeight}/${cWeight}`
      : '',
    Number.isFinite(qMarks) && qMarks > 0 ? `Min ${qMarks} marks` : ''
  ].filter(Boolean);
  const bidMethod = methodParts.length > 0 ? methodParts.join(' • ') : null;

  const { requiredRegistrations, requiredExperience, eligibilityTextLines } = extractBppraEligibility(
    parseJsonArrayField(raw.EligibilityCriteria)
  );

  const deliverablesSummary: string[] = [];
  for (const candidate of [
    cleanText(doc.ProcurementTitle),
    cleanText(doc.ProcurementCategory) ? `Category: ${cleanText(doc.ProcurementCategory)}` : ''
  ]) {
    if (candidate) pushUnique(deliverablesSummary, candidate);
  }

  const boqPdfUrl = resolveBoqPdfUrl(cleanText(doc.AttachDocument));
  const budgetNum = Number(doc.ApprovedBudget);
  const headerFields = [
    cleanText(doc.TSENumber) ? `Reference: ${cleanText(doc.TSENumber)}` : '',
    cleanText(doc.ProcurementTitle),
    cleanText(doc.AgencyName || doc.Agency) ? `Procuring Agency: ${cleanText(doc.AgencyName || doc.Agency)}` : '',
    cleanText(doc.Address || doc.Address1) ? `Address: ${cleanText(doc.Address || doc.Address1)}` : '',
    doc.ApprovedBudget !== null &&
    doc.ApprovedBudget !== undefined &&
    doc.ApprovedBudget !== '' &&
    Number.isFinite(budgetNum)
      ? `Approved Budget: PKR ${budgetNum.toLocaleString('en-US')}`
      : '',
    bidMethod ? `Method: ${bidMethod}` : '',
    tenderFee ? `Tender Fee: ${tenderFee}` : '',
    bidSecurityAmount ? `Bid Security: ${bidSecurityAmount}` : ''
  ].filter(Boolean);

  const textSections: string[] = [];
  if (headerFields.length > 0) textSections.push(headerFields.join(' | '));
  if (eligibilityTextLines.length > 0) textSections.push(`Eligibility: ${eligibilityTextLines.join(' ; ')}`);

  const attachmentUrls = combineAttachmentUrls(
    boqPdfUrl,
    extractBppraPayloadAttachmentUrls(raw, [doc], parseJsonArrayField(raw.CorrigendumData))
  );

  return {
    bidId,
    bidBrief: {
      bidSecurityAmount,
      tenderFee,
      requiredRegistrations,
      requiredExperience,
      deliverablesSummary,
      bidMethod
    },
    extractedText: textSections.join('\n').trim(),
    boqPdfUrl,
    attachmentUrls: attachmentUrls.length > 0 ? attachmentUrls : undefined,
    isCorrigendum: Boolean(doc.IsCorrigendum || doc.InstructionIsChanged)
  };
}

/**
 * Parses the JSON response from `api/BiddingDocumentWorks/PQGet?PlanID=<id>` into deterministic `BidBrief` and FTS5 text.
 */
export function parseBppraPqnApiResponse(payload: unknown): BppraDetailMeta | null {
  const raw = asJsonRow(payload);
  if (!raw) return null;
  const docs = parseJsonArrayField(raw.Data);
  const doc = asJsonRow(docs[0]);
  if (!doc) return null;

  const bidId = Number(doc.ProcPlan_ID ?? doc.ProcurementPlanID ?? doc.NIP_ID ?? 0);
  const secPct = Number(doc.BidSecurityPercentage);
  let bidSecurityAmount: string | null = null;
  if (Number.isFinite(secPct) && secPct > 0) {
    bidSecurityAmount = `${secPct}%`;
  } else {
    const rawSec = cleanText(doc.BidSecurity);
    if (rawSec && rawSec !== '0') bidSecurityAmount = rawSec;
  }

  const rawFee = Number(doc.TenderDocFee ?? doc.PayableAmount);
  const tenderFee = Number.isFinite(rawFee) && rawFee > 0 ? `PKR ${rawFee.toLocaleString('en-US')}` : null;

  const methodParts = [
    doc.ISEOI ? 'EOI / Shortlisting' : 'Pre-Qualification',
    cleanText(doc.Status1),
    cleanText(doc.EligibilityGroup)
  ].filter(Boolean);
  const bidMethod = methodParts.length > 0 ? methodParts.join(' • ') : null;

  const { requiredRegistrations, requiredExperience, eligibilityTextLines } = extractBppraEligibility(
    parseJsonArrayField(raw.eligibilityList)
  );

  const deliverablesSummary: string[] = [];
  for (const candidate of [
    cleanText(doc.ProcurementTitle || doc.Name),
    cleanText(doc.PlanStatus) ? `Stage: ${cleanText(doc.PlanStatus)}` : ''
  ]) {
    if (candidate) pushUnique(deliverablesSummary, candidate);
  }

  const boqPdfUrl = resolveBoqPdfUrl(cleanText(doc.AttachDocument));
  const budgetNum = Number(doc.EstimatedBudget);
  const headerFields = [
    cleanText(doc.TSENumber) ? `Reference: ${cleanText(doc.TSENumber)}` : '',
    cleanText(doc.ProcurementTitle || doc.Name),
    cleanText(doc.AgencyName) ? `Procuring Agency: ${cleanText(doc.AgencyName)}` : '',
    cleanText(doc.BidsOpeningPlace || doc.Address) ? `Address: ${cleanText(doc.BidsOpeningPlace || doc.Address)}` : '',
    doc.EstimatedBudget !== null &&
    doc.EstimatedBudget !== undefined &&
    doc.EstimatedBudget !== '' &&
    Number.isFinite(budgetNum)
      ? `Estimated Budget: PKR ${budgetNum.toLocaleString('en-US')}`
      : '',
    bidMethod ? `Method: ${bidMethod}` : ''
  ].filter(Boolean);

  const textSections: string[] = [];
  if (headerFields.length > 0) textSections.push(headerFields.join(' | '));
  if (eligibilityTextLines.length > 0) textSections.push(`Eligibility: ${eligibilityTextLines.join(' ; ')}`);

  const attachmentUrls = combineAttachmentUrls(
    boqPdfUrl,
    extractBppraPayloadAttachmentUrls(raw, [doc], parseJsonArrayField(raw.CorrigendumData))
  );

  return {
    bidId,
    bidBrief: {
      bidSecurityAmount,
      tenderFee,
      requiredRegistrations,
      requiredExperience,
      deliverablesSummary,
      bidMethod
    },
    extractedText: textSections.join('\n').trim(),
    boqPdfUrl,
    attachmentUrls: attachmentUrls.length > 0 ? attachmentUrls : undefined,
    isCorrigendum: Boolean(doc.IsCorrigendum)
  };
}
