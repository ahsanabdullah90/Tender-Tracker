import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  FIRM_VAULT_DIR,
  createKnowledgeItem,
  deleteKnowledgeItem,
  isAiToolEnabled,
  KB_CHUNK_MODEL_TAG,
  listChunksForRetrieval,
  replaceItemChunks
} from '../db/index.js';
import { extractDocumentText, printableLength } from './documentExtractor.js';
import { detectExtensionAndMime } from './dossierManager.js';
import { tryConsumeDailyVision } from './ingestBudget.js';
import { extractTextWithLocalOcr, isLocalOcrEnabled } from './localOcrService.js';
import { parseAiJsonObject } from './ocrResponseParser.js';
import {
  callAnthropicVisionExtraction,
  callOpenAiVisionExtraction,
  isAnthropicVisionAvailable,
  isOpenAiVisionAvailable
} from './textAiClient.js';
import {
  computeFastSemanticEmbedding,
  cosineSimilarity,
  generateEmbeddingWithSpaceAsync,
  readEmbeddingBlob,
  serializeEmbedding
} from '../domain/embeddingService.js';
import type { KnowledgeBaseItem, VaultDocumentKind } from '../../shared/types.js';

export const DEFAULT_CHUNK_SIZE = 1500;
export const DEFAULT_CHUNK_OVERLAP = 150;

/**
 * Splits text into overlapping word-boundary chunks (default 1,500 chars, 150 overlap)
 * matching Sentinel's RAG ingest chunker.
 */
export function chunkText(
  rawText: string,
  chunkSize: number = DEFAULT_CHUNK_SIZE,
  overlap: number = DEFAULT_CHUNK_OVERLAP
): string[] {
  const clean = (rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
  if (!clean) return [];
  if (clean.length <= chunkSize) return [clean];

  const safeOverlap = Math.max(0, Math.min(overlap, Math.floor(chunkSize / 2)));
  const chunks: string[] = [];
  let start = 0;

  while (start < clean.length) {
    let end = Math.min(clean.length, start + chunkSize);
    if (end < clean.length) {
      // Snap back to nearest whitespace boundary so words aren't sliced mid-token
      const lastSpace = clean.lastIndexOf(' ', end);
      const lastNewline = clean.lastIndexOf('\n', end);
      const snap = Math.max(lastSpace, lastNewline);
      if (snap > start + Math.floor(chunkSize * 0.5)) {
        end = snap;
      }
    }
    const slice = clean.slice(start, end).trim();
    if (slice) chunks.push(slice);
    if (end >= clean.length) break;
    const nextStart = end - safeOverlap;
    start = nextStart > start ? nextStart : end;
  }

  return chunks;
}

function sanitizeFilename(name: string): string {
  const base = path.basename(name || 'document.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
  return base || `doc-${Date.now()}.bin`;
}

const VAULT_SCAN_OCR_PROMPT =
  'Transcribe all factual text, headings, certificate/registration numbers (PEC, NTN, SECP, STRN, PRA, SRB, KPRA), issue and expiry dates, project titles, client names, contract values, and personnel qualifications from this company document. Return strict JSON: {"text": "..."}.';

function extractScanTextPayload(raw: string | null | undefined): string {
  if (!raw || !raw.trim()) return '';
  const parsed = parseAiJsonObject<{ text?: unknown }>(raw);
  if (parsed && typeof parsed.text === 'string' && parsed.text.trim()) {
    return parsed.text.trim();
  }
  return raw.trim();
}

/**
 * Extracts readable text from a scanned Firm Vault PDF or certificate image using the
 * assigned `vault_ocr` Vision model (never Gemini, preserving `firm_private` isolation),
 * falling back to offline Tesseract OCR (`DOC-11`) when Vision is off, unconfigured, or fails.
 */
export async function extractVaultScanText(
  buffer: Buffer,
  mimeType: string,
  opts: { rasterizePdf?: (buf: Buffer, maxPages?: number) => Promise<Buffer[]> } = {}
): Promise<string> {
  const cleanMime = (mimeType || '').split(';')[0].trim().toLowerCase();
  const isPdfOrImage = cleanMime === 'application/pdf' || cleanMime.startsWith('image/');
  if (!isPdfOrImage || !buffer || buffer.length === 0) return '';

  if (isAiToolEnabled('vault_ocr')) {
    if (isOpenAiVisionAvailable('vault_ocr') && tryConsumeDailyVision()) {
      const res = await callOpenAiVisionExtraction({
        toolId: 'vault_ocr',
        buffer,
        mimeType: cleanMime,
        maxPdfPages: 5,
        userPrompt: VAULT_SCAN_OCR_PROMPT,
        ...(opts.rasterizePdf ? { rasterizePdf: opts.rasterizePdf } : {})
      });
      const text = extractScanTextPayload(res?.text);
      if (text) return text;
    }
    if (isAnthropicVisionAvailable('vault_ocr') && tryConsumeDailyVision()) {
      const raw = await callAnthropicVisionExtraction({
        toolId: 'vault_ocr',
        base64Data: buffer.toString('base64'),
        mimeType: cleanMime,
        userPrompt: VAULT_SCAN_OCR_PROMPT
      });
      const text = extractScanTextPayload(raw);
      if (text) return text;
    }
  }

  if (isLocalOcrEnabled()) {
    try {
      const local = await extractTextWithLocalOcr(buffer, cleanMime);
      if (local?.text?.trim()) return local.text.trim();
    } catch {
      /* offline OCR fallback is best-effort */
    }
  }

  return '';
}

export async function ingestKnowledgeDocument(params: {
  companyId: string;
  title: string;
  docKind: VaultDocumentKind;
  filename: string;
  buffer: Buffer;
  mimeType?: string;
}): Promise<KnowledgeBaseItem> {
  const safeCompanyDir = path.join(FIRM_VAULT_DIR, params.companyId.replace(/[^a-zA-Z0-9_-]/g, '_'));
  fs.mkdirSync(safeCompanyDir, { recursive: true });

  const uniqueName = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}-${sanitizeFilename(params.filename)}`;
  const destPath = path.join(safeCompanyDir, uniqueName);
  const tempPath = `${destPath}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tempPath, params.buffer);
    fs.renameSync(tempPath, destPath);
  } catch (err) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {
      /* temp file cleanup is best-effort */
    }
    throw err;
  }

  const lowerName = params.filename.toLowerCase();
  const effectiveMime = lowerName.endsWith('.txt')
    ? 'text/plain'
    : lowerName.endsWith('.md')
      ? 'text/markdown'
      : lowerName.endsWith('.csv')
        ? 'text/csv'
        : detectExtensionAndMime(params.buffer, params.mimeType, params.filename).mimeType;

  let extractedText = '';
  if (effectiveMime.startsWith('text/') || /\.txt$|\.md$|\.csv$/i.test(params.filename)) {
    extractedText = params.buffer.toString('utf8');
  } else {
    try {
      const doc = await extractDocumentText(params.buffer, effectiveMime);
      extractedText = doc.text || '';
    } catch {
      extractedText = '';
    }
    if (
      printableLength(extractedText) < 120 &&
      (effectiveMime === 'application/pdf' || effectiveMime.startsWith('image/'))
    ) {
      const scanText = await extractVaultScanText(params.buffer, effectiveMime);
      if (scanText) extractedText = scanText;
    }
  }

  const chunks = chunkText(extractedText);
  const item = createKnowledgeItem({
    company_id: params.companyId,
    title: params.title,
    doc_kind: params.docKind,
    filename: params.filename,
    local_path: destPath,
    mime_type: effectiveMime,
    size_bytes: params.buffer.length,
    extracted_text: extractedText.slice(0, 120_000),
    chunk_count: chunks.length
  });

  if (chunks.length > 0) {
    const embeddedChunks: Array<{
      chunkIndex: number;
      content: string;
      embedding: Buffer | null;
      embeddingModel: string | null;
    }> = [];

    for (let i = 0; i < chunks.length; i++) {
      const { vec, space } = await generateEmbeddingWithSpaceAsync(chunks[i]);
      const buf = serializeEmbedding(vec, space);
      embeddedChunks.push({
        chunkIndex: i,
        content: chunks[i],
        embedding: buf,
        embeddingModel: space === 'minilm' ? KB_CHUNK_MODEL_TAG : 'fast-hash-384'
      });
    }
    replaceItemChunks(item.id, params.companyId, embeddedChunks);
  }

  return { ...item, chunk_count: chunks.length };
}

export function removeKnowledgeDocument(itemId: string): boolean {
  const deleted = deleteKnowledgeItem(itemId);
  if (!deleted) return false;
  try {
    if (deleted.local_path && fs.existsSync(deleted.local_path)) {
      fs.unlinkSync(deleted.local_path);
    }
  } catch {
    // Best-effort file cleanup
  }
  return true;
}

export interface RagChunkHit {
  chunkId: string;
  itemId: string;
  companyId: string;
  itemTitle: string;
  docKind: string;
  chunkIndex: number;
  content: string;
  score: number;
}

/**
 * Fast in-memory dot-product cosine similarity search over SQLite-stored chunk vectors.
 */
export async function retrieveTopChunks(
  queryText: string,
  opts: { companyIds?: string[]; topK?: number; minScore?: number } = {}
): Promise<RagChunkHit[]> {
  const cleanQuery = (queryText || '').trim();
  if (!cleanQuery) return [];

  const topK = opts.topK ?? 5;
  const minScore = opts.minScore ?? 0.05;

  const { vec: queryVec, space: querySpace } = await generateEmbeddingWithSpaceAsync(cleanQuery);
  let fastQueryVec: Float32Array | null = querySpace === 'fast' ? queryVec : null;
  const candidates = listChunksForRetrieval(opts.companyIds);
  if (candidates.length === 0) return [];

  // Scores from the MiniLM and fast-hash spaces have different ranges, so each space is ranked on
  // its own and MiniLM hits come first; fast-hash hits only fill the remaining places (AI-16).
  const scored: Array<{ hit: RagChunkHit; modelSpace: boolean }> = [];
  for (const row of candidates) {
    const decoded = readEmbeddingBlob(row.embedding);
    if (!decoded) continue;
    let activeQueryVec: Float32Array | null = null;
    if (decoded.space === querySpace) {
      activeQueryVec = queryVec;
    } else if (decoded.space === 'fast') {
      fastQueryVec ??= computeFastSemanticEmbedding(cleanQuery);
      activeQueryVec = fastQueryVec;
    }
    if (!activeQueryVec) continue;
    const score = cosineSimilarity(activeQueryVec, decoded.vec);
    if (score >= minScore) {
      scored.push({
        hit: {
          chunkId: row.id,
          itemId: row.item_id,
          companyId: row.company_id,
          itemTitle: row.item_title || 'Reference Document',
          docKind: row.doc_kind || 'other',
          chunkIndex: row.chunk_index,
          content: row.content,
          score
        },
        modelSpace: decoded.space === 'minilm'
      });
    }
  }

  scored.sort((a, b) => Number(b.modelSpace) - Number(a.modelSpace) || b.hit.score - a.hit.score);
  return scored.slice(0, topK).map(s => s.hit);
}
