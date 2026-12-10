/** Pure rules for the tender document chat: page tags, citations, fingerprints and mode choice. */
import crypto from 'crypto';
import type { TenderChatCitation, TenderChatMode } from '../../shared/tenderChat.js';

/**
 * Above this many estimated prompt tokens the chat sends only the relevant pages: Claude Haiku
 * charges five times more once a prompt passes 100K tokens, so this leaves room for the question.
 */
export const TENDER_CHAT_FULL_CORPUS_MAX_TOKENS = 90_000;
/** Pieces sent in retrieval mode. */
export const TENDER_CHAT_RETRIEVAL_TOP_K = 20;
export const TENDER_CHAT_MAX_ANSWER_TOKENS = 800;
/** Bump when the corpus format changes so saved corpora are rebuilt. */
export const TENDER_CHAT_CORPUS_VERSION = 'v1';

export const TENDER_CHAT_SYSTEM_PROMPT = [
  "You answer questions about one public tender using only the tender's documents provided.",
  'Each document part starts with a tag such as [RFP.pdf p.12].',
  'Cite every fact with its source in round brackets, written exactly like (RFP.pdf p.12), or (file.docx) when the tag has no page.',
  'If the documents do not cover the question, say plainly that the documents do not say, and do not guess.',
  'Be concise: a short direct answer, then the key details as short bullet points when useful.'
].join(' ');

/** A part tag: `[RFP.pdf p.12]`, or `[Forms.docx]` when the file has no pages. */
export function formatPageTag(file: string, page?: number | null): string {
  const clean = file.replace(/[[\]()]/g, '').trim() || 'document';
  return page ? `[${clean} p.${page}]` : `[${clean}]`;
}

/** Rough token count (about four characters per token), used only to choose the mode. */
export function estimateTokens(text: string): number {
  return Math.ceil((text || '').length / 4);
}

export function chooseChatMode(tokenEstimate: number): TenderChatMode {
  return tokenEstimate > TENDER_CHAT_FULL_CORPUS_MAX_TOKENS ? 'retrieval' : 'full';
}

/**
 * Identifies the document set a corpus was built from: the files' hashes (order-free) and the size of
 * the tender's own extracted text, which scanned files fall back to. A new file or corrigendum changes it.
 */
export function buildCorpusFingerprint(documentHashes: string[], fallbackTextLength: number): string {
  const sorted = [...documentHashes].map(h => h || '').sort();
  return crypto
    .createHash('sha256')
    .update(`${TENDER_CHAT_CORPUS_VERSION}|${sorted.join(',')}|${fallbackTextLength}`)
    .digest('hex');
}

/** Finds `(File.pdf p.12)` / `(File.docx)` citations in an answer, without duplicates, in order. */
export function parseCitations(answer: string): TenderChatCitation[] {
  const out: TenderChatCitation[] = [];
  const seen = new Set<string>();
  const pattern =
    /[([]\s*([^()[\]\n]{1,160}?\.(?:pdf|docx?|xlsx?|txt|rtf|odt|jpe?g|png|tiff?))(?:\s*,?\s*(?:p\.|page|pp\.)\s*(\d{1,5}))?\s*[)\]]/gi;
  for (const match of (answer || '').matchAll(pattern)) {
    const file = match[1].trim();
    const page = match[2] ? Number(match[2]) : null;
    const key = `${file.toLowerCase()}|${page ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file, page });
  }
  return out;
}

/** The user message: the question alone (the documents go in the cached prefix). */
export function buildChatQuestionPrompt(question: string, mode: TenderChatMode): string {
  const scope =
    mode === 'retrieval'
      ? 'The parts above are the most relevant pages of a large document pack, not all of it.'
      : 'The parts above are all of the documents.';
  return `${scope}\n\nQuestion: ${question.trim()}`;
}
