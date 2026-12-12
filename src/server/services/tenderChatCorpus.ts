/**
 * Builds the page-tagged text of a tender's documents for the tender chat, caches it, and (for large
 * packs) the embedded pieces used to send only the relevant pages.
 */
import {
  getTenderById,
  getTenderChatCorpus,
  getTenderExtractedText,
  listTenderChatChunks,
  replaceTenderChatChunks,
  saveTenderChatCorpus,
  type TenderChatCorpus
} from '../db/index.js';
import {
  filterNonTenderLines,
  isNonTenderSource,
  nonTenderLabelKind,
  type SourceTenderInfo
} from '../domain/tenderSourceFilter.js';
import {
  buildCorpusFingerprint,
  chooseChatMode,
  estimateTokens,
  formatPageTag,
  TENDER_CHAT_RETRIEVAL_TOP_K
} from '../domain/tenderChat.js';
import {
  computeFastSemanticEmbedding,
  cosineSimilarity,
  generateEmbeddingsWithSpaceBatchAsync,
  generateEmbeddingWithSpaceAsync,
  readEmbeddingBlob,
  serializeEmbedding
} from '../domain/embeddingService.js';
import type { CachedDossier } from '../../shared/types.js';
import type { TenderChatMode } from '../../shared/tenderChat.js';
import { reportIgnoredError } from '../../shared/errors.js';
import { safeDecodeURIComponent } from '../../shared/documentUtils.js';
import { extractDocumentText, printableLength } from './documentExtractor.js';
import { readCachedDossier } from './dossierMaintenance.js';
import { chunkText } from './ragService.js';

/** Below this much text a file counts as having no text layer (a scan). */
const MIN_FILE_TEXT_CHARS = 40;
/** Pages of a readable file with less than this (blank or stamp-only pages) are left out. */
const MIN_PAGE_TEXT_CHARS = 5;
const PART_SEPARATOR = '\n\n';

export interface ChatCorpusPart {
  tag: string;
  text: string;
}

/** The name an answer cites for a file: its original name, else its label, else the saved file name. */
export function dossierDisplayName(doc: CachedDossier): string {
  const fromPath = safeDecodeURIComponent((doc.localPath || '').split('/').pop() || '');
  return (doc.originalName || '').trim() || (doc.label || '').trim() || fromPath || 'document';
}

/** Reads each saved file into tagged parts; files with no text layer are listed in `scanned`. */
export async function readDossierParts(
  tenderId: string,
  dossiers: CachedDossier[],
  readFile: (tenderId: string, doc: CachedDossier) => Buffer | null = readCachedDossier,
  tender?: SourceTenderInfo | null
): Promise<{ parts: ChatCorpusPart[]; scanned: string[] }> {
  const parts: ChatCorpusPart[] = [];
  const scanned: string[] = [];
  for (const doc of dossiers) {
    const name = dossierDisplayName(doc);
    let added = false;
    let skippedNonTender = false;
    try {
      const buf = readFile(tenderId, doc);
      if (buf) {
        const extracted = await extractDocumentText(buf, doc.mimeType || '');
        if (extracted.pageTexts && printableLength(extracted.text) >= MIN_FILE_TEXT_CHARS) {
          if (tender && isNonTenderSource(extracted.text, tender, name)) {
            skippedNonTender = true;
          } else {
            extracted.pageTexts.forEach((pageText, i) => {
              if (printableLength(pageText) < MIN_PAGE_TEXT_CHARS) return;
              parts.push({ tag: formatPageTag(name, i + 1), text: pageText.trim() });
              added = true;
            });
          }
        } else if (!extracted.pageTexts && printableLength(extracted.text) >= MIN_FILE_TEXT_CHARS) {
          if (tender && isNonTenderSource(extracted.text, tender, name)) {
            skippedNonTender = true;
          } else {
            parts.push({ tag: formatPageTag(name), text: extracted.text.trim() });
            added = true;
          }
        }
      }
    } catch (err) {
      reportIgnoredError('TenderChatCorpus', err);
    }
    if (!added && !skippedNonTender && nonTenderLabelKind(name) === null) scanned.push(name);
  }
  return { parts, scanned };
}

export function joinCorpusParts(parts: ChatCorpusPart[]): string {
  return parts.map(p => `${p.tag}\n${p.text}`).join(PART_SEPARATOR);
}

/**
 * The tender's corpus, rebuilt only when its document set changed. Scanned files fall back to the
 * tender's own extracted (OCR) text, tagged with their file names. Null when there is nothing to read.
 */
export async function ensureTenderChatCorpus(
  tenderId: string,
  dossiers: CachedDossier[],
  tenderInfo?: SourceTenderInfo | null
): Promise<TenderChatCorpus | null> {
  const tender = tenderInfo ?? getTenderById(tenderId);
  const rawFallback = getTenderExtractedText(tenderId) || '';
  const fallbackText = tender ? filterNonTenderLines(rawFallback, tender) : rawFallback;
  const fingerprint = buildCorpusFingerprint(
    dossiers.map(d => d.sha256 || d.localPath),
    fallbackText.length
  );
  const cached = getTenderChatCorpus(tenderId);
  if (cached && cached.fingerprint === fingerprint) return cached.text ? cached : null;

  const { parts, scanned } = await readDossierParts(tenderId, dossiers, readCachedDossier, tender);
  if ((scanned.length > 0 || dossiers.length === 0) && printableLength(fallbackText) >= MIN_FILE_TEXT_CHARS) {
    const label = scanned.length > 0 ? scanned.join(', ') : 'Tender notice';
    parts.push({ tag: formatPageTag(label), text: fallbackText.trim() });
  }
  const text = joinCorpusParts(parts);
  saveTenderChatCorpus(tenderId, fingerprint, text, estimateTokens(text));
  return text ? getTenderChatCorpus(tenderId) : null;
}

/** Splits the corpus back into its tagged parts. */
export function splitCorpusParts(corpusText: string): ChatCorpusPart[] {
  return corpusText.split(PART_SEPARATOR).reduce<ChatCorpusPart[]>((acc, block) => {
    const tagMatch = /^(\[[^\]\n]+\])\n/.exec(block);
    if (tagMatch) acc.push({ tag: tagMatch[1], text: block.slice(tagMatch[0].length) });
    else if (acc.length > 0) acc[acc.length - 1].text += PART_SEPARATOR + block;
    return acc;
  }, []);
}

/** Embeds the corpus pieces once per corpus (they are dropped when the corpus is rebuilt). */
async function ensureChunks(tenderId: string, corpusText: string) {
  const existing = listTenderChatChunks(tenderId);
  if (existing.length > 0) return existing;
  const pieces = splitCorpusParts(corpusText).flatMap(part =>
    chunkText(part.text).map(content => ({ pageTag: part.tag, content }))
  );
  const vectors = await generateEmbeddingsWithSpaceBatchAsync(pieces.map(p => p.content));
  const withVectors = pieces.map((piece, i) => ({
    ...piece,
    embedding: serializeEmbedding(vectors[i].vec, vectors[i].space)
  }));
  replaceTenderChatChunks(tenderId, withVectors);
  return listTenderChatChunks(tenderId);
}

/** The most relevant pieces for a question, in document order, each with its page tag. */
export async function retrieveChatContext(tenderId: string, corpusText: string, question: string): Promise<string> {
  const chunks = await ensureChunks(tenderId, corpusText);
  const { vec: queryVec, space: querySpace } = await generateEmbeddingWithSpaceAsync(question);
  let fastQuery: Float32Array | null = querySpace === 'fast' ? queryVec : null;
  const scored = chunks.map(chunk => {
    const decoded = readEmbeddingBlob(chunk.embedding);
    let score = 0;
    if (decoded?.space === querySpace) score = cosineSimilarity(queryVec, decoded.vec);
    else if (decoded?.space === 'fast') {
      fastQuery ??= computeFastSemanticEmbedding(question);
      score = cosineSimilarity(fastQuery, decoded.vec);
    }
    return { chunk, score };
  });
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, TENDER_CHAT_RETRIEVAL_TOP_K)
    .sort((a, b) => a.chunk.chunk_index - b.chunk.chunk_index)
    .map(({ chunk }) => `${chunk.page_tag}\n${chunk.content}`)
    .join(PART_SEPARATOR);
}

/** The document text to send with a question, and whether it is the whole pack or retrieved pages. */
export async function buildChatContext(
  tenderId: string,
  corpus: TenderChatCorpus,
  question: string
): Promise<{ context: string; mode: TenderChatMode }> {
  const mode = chooseChatMode(corpus.token_estimate);
  if (mode === 'full') return { context: corpus.text, mode };
  return { context: await retrieveChatContext(tenderId, corpus.text, question), mode };
}
