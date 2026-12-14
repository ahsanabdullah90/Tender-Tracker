import type { DocType } from '../../shared/types.js';
import { inferDocType, isPdfBuffer, isDocxBuffer } from '../domain/fileUtils.js';
import { extractTenderFromImage, summarizeTenderTextWithAI, hasTextAiEngine } from './ocrService.js';
import { OcrExtractedData } from './ocrResponseParser.js';
import { extractTextWithLocalOcr, isLocalOcrEnabled } from './localOcrService.js';
import { hasTextAiKeyForTool, isAiToolEnabled } from '../db/index.js';
import { normalizeExtractedDate, formatClosingDate, isDefaultPktDeadlineTime } from '../domain/dateParser.js';
import {
  buildSmartTenderDigest,
  findSubmissionDeadlinesWithPrecision,
  inferDocTypeFromText,
  findScopeText,
  findReferenceNumber,
  findEstimatedValue,
  detectCancellation
} from './documentFieldExtractor.js';
import { tryConsumeDailyAiText, tryConsumeDailyVision } from './ingestBudget.js';
import { hasAnyVisionEngineConfigured } from './visionAiClient.js';
import { asErrorLike } from '../../shared/errors.js';
import { canBriefFromSource } from '../domain/tenderSourceFilter.js';

/**
 * Two-stage document extractor (docs/13-ingestion-pipeline-plan.md, Phase 2.2).
 *
 * Stage 1 reads the text layer of digital PDFs and Word files locally (no network, no Gemini)
 * and finds the submission deadline with phrase-anchored patterns. Stage 2 sends documents
 * without a text layer (scans, newspaper clippings, images) to Gemini Vision, falling back
 * to offline Tesseract OCR (`local_ocr`) when no Gemini key is configured or quota is exhausted.
 */

export const MIN_TEXT_CHARS = 200;

type ExtractionMethod =
  'local_text_regex' | 'local_text_ai' | 'gemini_vision' | 'claude_vision' | 'openai_vision' | 'local_ocr' | 'none';
type ExtractionConfidence = 'high' | 'medium' | 'low';

export interface DocumentExtractionResult extends OcrExtractedData {
  extractionMethod: ExtractionMethod;
  confidence: ExtractionConfidence;
  docType: DocType;
  closingDateHasExplicitTime?: boolean;
  /** Up to ~1,500 characters of the scope-of-work section, for track matching. */
  scopeText: string;
  /** Extracted plain text from digital PDFs/DOCX (or Vision summary) for SQLite FTS5 indexing. */
  extractedText?: string;
  /** A corrigendum that cancels or withdraws the tender. */
  isCancellation: boolean;
  /** Distinct submission deadlines found next to submission phrases (ISO, sorted). */
  anchoredDeadlines: string[];
  /** True when this result is strong enough to auto-expire a tender (rule I3). */
  canAutoExpire: boolean;
  /** Scanned/image document that still needs Vision (no key or budget exhausted). */
  needsVision: boolean;
  textChars: number;
}

export interface ExtractOptions {
  title?: string;
  organization?: string;
  /** The tender's reference, used to tell its own files from others before an Auto-Brief call. */
  referenceNo?: string | null;
  /** Called before each Gemini Vision call; return false to skip Vision (budget exhausted). */
  allowVisionCall?: () => boolean;
  /** Allow a Gemini text cross-check when the local result is ambiguous. Default true. */
  allowAiCrossCheck?: boolean;
  /** Called before each Gemini text call; defaults to the daily AI text budget. */
  allowAiTextCall?: () => boolean;
  /** Auto-brief digital text documents when `bid_brief` is missing and `auto_brief` is enabled. */
  autoBriefIfMissing?: boolean;
  /** Tool routing ID used when summarizing plain text (`'tender_summary'` or `'auto_brief'`). */
  summaryToolId?: 'tender_summary' | 'auto_brief';
  /**
   * Aborted when the caller has given up (for example the upfront scan budget ran out): no Vision
   * call starts after that, so a timed-out scan never pays for a read the worker repeats (SCR-3).
   */
  signal?: AbortSignal;
}

export interface DocumentText {
  text: string;
  pages: number;
  kind: 'pdf' | 'docx' | 'image' | 'other';
  /** PDF only: the text of each page, in order (the tender chat tags each with its page number). */
  pageTexts?: string[];
}

// ---------------------------------------------------------------------------
// Text extraction
// ---------------------------------------------------------------------------

/**
 * Joins pdf.js text items by their position on the page. Naively joining items with spaces
 * splits words that the PDF stores as separate glyph runs ("SC HOOL", "202 6"), which breaks
 * date and reference matching.
 */
/** A pdfjs text-content item; marked-content entries have no `str`. */
interface PdfTextItemLike {
  str?: string;
  transform?: number[];
  width?: number;
  hasEOL?: boolean;
}

function joinPdfTextItems(items: PdfTextItemLike[]): string {
  let out = '';
  let prevEndX: number | null = null;
  let prevY: number | null = null;
  for (const item of items) {
    if (typeof item?.str !== 'string') continue;
    const [a, b, c, d, x, y] = item.transform || [1, 0, 0, 1, 0, 0];
    const fontSize = Math.hypot(c, d) || Math.hypot(a, b) || 10;
    if (prevY !== null && Math.abs(y - prevY) > fontSize * 0.5) {
      out += '\n';
    } else if (prevEndX !== null) {
      const gap = x - prevEndX;
      if (gap > fontSize * 0.2 && !/\s$/.test(out) && !/^\s/.test(item.str)) out += ' ';
    }
    out += item.str;
    prevEndX = x + (item.width || 0);
    prevY = y;
    if (item.hasEOL) {
      out += '\n';
      prevEndX = null;
    }
  }
  return out;
}

export async function extractDocumentText(buf: Buffer, mimeType: string = ''): Promise<DocumentText> {
  if (mimeType.startsWith('image/')) return { text: '', pages: 0, kind: 'image' };

  if (isPdfBuffer(buf, mimeType)) {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await getDocument({
      data: new Uint8Array(buf),
      isEvalSupported: false,
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: 0
    }).promise;
    try {
      const pages: string[] = [];
      for (let p = 1; p <= doc.numPages; p++) {
        const content = await (await doc.getPage(p)).getTextContent();
        pages.push(joinPdfTextItems(content.items as PdfTextItemLike[]));
      }
      return { text: pages.join('\n\n'), pages: doc.numPages, kind: 'pdf', pageTexts: pages };
    } finally {
      await doc.destroy().catch(() => {});
    }
  }

  if (isDocxBuffer(buf, mimeType)) {
    const mammoth = await import('mammoth');
    const extractRawText = (
      mammoth as unknown as { extractRawText: (input: { buffer: Buffer }) => Promise<{ value?: string }> }
    ).extractRawText;
    const res = await extractRawText({ buffer: buf });
    return { text: String(res?.value || ''), pages: 1, kind: 'docx' };
  }

  return { text: '', pages: 0, kind: 'other' };
}

export function printableLength(text: string): number {
  return text.replace(/[^\x21-\x7E -￿]/g, '').length;
}

function sameInstant(a: string, b: string, toleranceMs: number = 60 * 60 * 1000): boolean {
  return Math.abs(new Date(a).getTime() - new Date(b).getTime()) <= toleranceMs;
}

function emptyResult(docType: DocType, method: ExtractionMethod, textChars: number): DocumentExtractionResult {
  return {
    referenceNo: null,
    organization: '',
    title: '',
    closingDateISO: null,
    closingDateFormatted: 'Not Available',
    estimatedValue: null,
    summaryScope: '',
    isCorrigendum: docType === 'corrigendum',
    extractionMethod: method,
    confidence: 'low',
    docType,
    scopeText: '',
    isCancellation: false,
    anchoredDeadlines: [],
    canAutoExpire: false,
    needsVision: false,
    textChars
  };
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

async function extractFromPlainText(
  text: string,
  label: string,
  labelType: DocType,
  textChars: number,
  opts: ExtractOptions,
  control: { baseMethod: ExtractionMethod; allowAiCrossCheck: boolean; allowAutoExpire: boolean }
): Promise<DocumentExtractionResult> {
  const anchoredWithPrecision = findSubmissionDeadlinesWithPrecision(text);
  const anchored = anchoredWithPrecision.map(d => d.iso);
  const precisionMap = new Map(anchoredWithPrecision.map(d => [d.iso, d.hasExplicitTime]));
  const docType: DocType = inferDocTypeFromText(text, labelType);
  const scopeText = findScopeText(text);

  let closing: string | null = anchored.length ? anchored[anchored.length - 1] : null; // latest wins
  let closingHasExplicitTime = closing ? (precisionMap.get(closing) ?? false) : false;
  let confidence: ExtractionConfidence = anchored.length === 1 ? 'high' : anchored.length > 1 ? 'medium' : 'low';
  let method: ExtractionMethod = control.baseMethod;
  let referenceNo = findReferenceNumber(text);
  let estimatedValue = findEstimatedValue(text);
  let summaryScope = scopeText.slice(0, 400);
  let bidBrief: DocumentExtractionResult['bidBrief'];

  // Optional AI text cross-check (when local reading is ambiguous) or Auto-Brief (when enabled and
  // structured BidBrief is missing). Every call counts against the daily AI text budget (docs/16 C3).
  const allowAiCall = opts.allowAiTextCall ?? tryConsumeDailyAiText;
  const wantsCrossCheck = control.allowAiCrossCheck && confidence !== 'high' && opts.allowAiCrossCheck !== false;
  // No AI brief from a file that is not this tender's document (pay order, NTN, another tender's papers).
  const wantsAutoBrief =
    opts.autoBriefIfMissing === true &&
    !bidBrief &&
    isAiToolEnabled('auto_brief') &&
    (!opts.title ||
      canBriefFromSource(
        text,
        { title: opts.title, organization: opts.organization, reference_no: opts.referenceNo },
        label
      ));
  const targetToolId = wantsAutoBrief && !wantsCrossCheck ? 'auto_brief' : (opts.summaryToolId ?? 'tender_summary');
  if (
    !opts.signal?.aborted &&
    (wantsCrossCheck || wantsAutoBrief) &&
    isAiToolEnabled(targetToolId) &&
    hasTextAiEngine(targetToolId) &&
    allowAiCall()
  ) {
    try {
      const digest = buildSmartTenderDigest(text, 40_000);
      const ai = await summarizeTenderTextWithAI({
        title: opts.title || label || 'Tender document',
        organization: opts.organization || '',
        rawText: digest,
        toolId: targetToolId
      });
      if (ai) {
        if (method !== 'local_ocr') {
          method = 'local_text_ai';
        }
        // Only let AI adjust closing date / confidence when the local regex reading was ambiguous (DOC-1/DL-7).
        if (confidence !== 'high') {
          const aiDate = normalizeExtractedDate(ai.closingDateISO);
          if (aiDate && anchored.some(d => sameInstant(d, aiDate, 24 * 3600000))) {
            closing = anchored.find(d => sameInstant(d, aiDate, 24 * 3600000))!;
            closingHasExplicitTime = precisionMap.get(closing) ?? false;
            confidence = 'high';
          } else if (aiDate && anchored.length === 0) {
            closing = aiDate;
            closingHasExplicitTime = !isDefaultPktDeadlineTime(aiDate);
            confidence = 'medium';
          } else if (aiDate) {
            // Disagreement: keep the later date, flag low.
            if (new Date(aiDate) > new Date(closing!)) {
              closing = aiDate;
              closingHasExplicitTime = !isDefaultPktDeadlineTime(aiDate);
            }
            confidence = 'low';
          }
        }
        referenceNo = referenceNo || ai.referenceNo;
        estimatedValue = estimatedValue || ai.estimatedValue;
        if (ai.summaryScope) summaryScope = ai.summaryScope;
        if (ai.bidBrief) bidBrief = ai.bidBrief;
      }
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      console.warn('[DocExtractor] AI cross-check failed:', err?.message);
    }
  }

  return {
    referenceNo,
    organization: opts.organization || '',
    title: opts.title || '',
    closingDateISO: closing,
    closingDateHasExplicitTime: closingHasExplicitTime,
    closingDateFormatted: closing ? formatClosingDate(closing) : 'Not Available',
    estimatedValue,
    summaryScope,
    ...(bidBrief ? { bidBrief } : {}),
    isCorrigendum: docType === 'corrigendum',
    extractionMethod: method,
    confidence,
    docType,
    scopeText,
    extractedText: text.replace(/\s+/g, ' ').trim().slice(0, 60_000),
    isCancellation: docType === 'corrigendum' && detectCancellation(text),
    anchoredDeadlines: anchored,
    // Only an unambiguous digital/AI reading may expire a tender; local OCR alone never auto-expires (DL-7/AI-3).
    canAutoExpire: control.allowAutoExpire && Boolean(closing) && confidence === 'high',
    needsVision: false,
    textChars
  };
}

/**
 * Reads one tender document and returns its deadline, reference, value and scope, with how it
 * was read and how far to trust it. Never throws for unreadable documents; returns a result
 * with no deadline instead.
 */
export async function extractFromDocument(
  buf: Buffer,
  mimeType: string,
  label: string = '',
  opts: ExtractOptions = {}
): Promise<DocumentExtractionResult> {
  let docText: DocumentText = { text: '', pages: 0, kind: 'other' };
  try {
    docText = await extractDocumentText(buf, mimeType);
  } catch (errCaught) {
    const err = asErrorLike(errCaught);
    console.warn('[DocExtractor] Local text extraction failed:', err?.message);
  }
  const chars = printableLength(docText.text);
  const labelType = inferDocType(label);

  // ---- Stage 2: no usable text layer → Gemini Vision, with offline Tesseract OCR fallback ----
  if (chars < MIN_TEXT_CHARS) {
    if (opts.signal?.aborted) return { ...emptyResult(labelType, 'none', chars), needsVision: true };
    const visual =
      docText.kind === 'image' ||
      docText.kind === 'pdf' ||
      mimeType.startsWith('image/') ||
      mimeType === 'application/pdf';
    const result = emptyResult(labelType, 'none', chars);
    if (!visual) return result;

    // Callers without their own budget (on-demand Fetch/Analyze) spend the daily Vision budget
    // only when a Vision engine is configured (still allowing test spies on extractTenderFromImage).
    const engineReady = hasAnyVisionEngineConfigured();
    const canCall = opts.signal?.aborted
      ? false
      : engineReady
        ? opts.allowVisionCall
          ? opts.allowVisionCall()
          : tryConsumeDailyVision()
        : true;
    let ocr: OcrExtractedData | null = null;
    if (canCall) {
      try {
        ocr = await extractTenderFromImage(buf, mimeType.startsWith('image/') ? mimeType : 'application/pdf', {
          visionBudgetSpent: engineReady,
          signal: opts.signal
        });
      } catch (errCaught) {
        const err = asErrorLike(errCaught);
        console.warn('[DocExtractor] Vision extraction failed:', err?.message);
      }
    }
    if (opts.signal?.aborted) return { ...result, needsVision: true };

    if (ocr) {
      const closing = normalizeExtractedDate(ocr.closingDateISO);
      const docType: DocType = ocr.isCorrigendum ? 'corrigendum' : labelType;
      return {
        ...ocr,
        closingDateISO: closing,
        closingDateHasExplicitTime: closing ? !isDefaultPktDeadlineTime(closing) : false,
        closingDateFormatted: closing ? ocr.closingDateFormatted || formatClosingDate(closing) : 'Not Available',
        extractionMethod:
          ocr.visionEngine === 'claude'
            ? 'claude_vision'
            : ocr.visionEngine === 'openai'
              ? 'openai_vision'
              : 'gemini_vision',
        confidence: 'medium',
        docType,
        scopeText: (ocr.summaryScope || '').slice(0, 1500),
        extractedText: [ocr.referenceNo, ocr.title, ocr.organization, ocr.summaryScope]
          .filter(Boolean)
          .join(' ')
          .slice(0, 8000),
        isCancellation: docType === 'corrigendum' && detectCancellation(ocr.summaryScope || ''),
        anchoredDeadlines: closing ? [closing] : [],
        // Vision reads the official document itself, so its deadline may expire a tender (I3).
        canAutoExpire: Boolean(closing),
        needsVision: false,
        textChars: chars
      };
    }

    // Fallback: offline Tesseract OCR when Gemini key is absent, budget spent, or Vision returned null
    if (isLocalOcrEnabled()) {
      try {
        const localOcr = await extractTextWithLocalOcr(buf, mimeType);
        const ocrChars = localOcr ? printableLength(localOcr.text) : 0;
        if (localOcr && ocrChars >= MIN_TEXT_CHARS) {
          return extractFromPlainText(localOcr.text, label, labelType, ocrChars, opts, {
            baseMethod: 'local_ocr',
            allowAiCrossCheck: hasTextAiKeyForTool(opts.summaryToolId ?? 'tender_summary'),
            allowAutoExpire: false
          });
        }
      } catch (errCaught) {
        const err = asErrorLike(errCaught);
        console.warn('[DocExtractor] Local OCR fallback failed:', err?.message);
      }
    }

    return {
      ...result,
      extractionMethod: engineReady && canCall ? 'gemini_vision' : 'none',
      needsVision: true
    };
  }

  // ---- Stage 1: local text ----
  return extractFromPlainText(docText.text, label, labelType, chars, opts, {
    baseMethod: 'local_text_regex',
    allowAiCrossCheck: true,
    allowAutoExpire: true
  });
}
