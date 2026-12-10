/** Tender document chat storage: the page-tagged corpus, its embedded pieces and saved questions. */
import crypto from 'crypto';
import { db } from '../connection.js';
import type { TenderChatCitation, TenderChatMessage, TenderChatMode } from '../../../shared/tenderChat.js';

export interface TenderChatCorpus {
  tender_id: string;
  fingerprint: string;
  text: string;
  token_estimate: number;
  built_at: string;
}

export interface TenderChatChunkInput {
  pageTag: string;
  content: string;
  embedding: Buffer | null;
}

export interface TenderChatChunkRow {
  chunk_index: number;
  page_tag: string;
  content: string;
  embedding: Buffer | null;
}

type TenderChatMessageRow = Omit<TenderChatMessage, 'citations'> & { citations: string | null };

export function getTenderChatCorpus(tenderId: string): TenderChatCorpus | null {
  return (
    (db.prepare('SELECT * FROM tender_chat_corpus WHERE tender_id = ?').get(tenderId) as
      TenderChatCorpus | undefined) ?? null
  );
}

/** Saves a rebuilt corpus and drops the old embedded pieces, which belonged to the old text. */
export function saveTenderChatCorpus(tenderId: string, fingerprint: string, text: string, tokenEstimate: number): void {
  db.transaction(() => {
    db.prepare('DELETE FROM tender_chat_chunks WHERE tender_id = ?').run(tenderId);
    db.prepare(
      `INSERT INTO tender_chat_corpus (tender_id, fingerprint, text, token_estimate, built_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(tender_id) DO UPDATE SET fingerprint = excluded.fingerprint, text = excluded.text,
         token_estimate = excluded.token_estimate, built_at = excluded.built_at`
    ).run(tenderId, fingerprint, text, tokenEstimate, new Date().toISOString());
  })();
}

export function replaceTenderChatChunks(tenderId: string, chunks: TenderChatChunkInput[]): void {
  const insert = db.prepare(
    `INSERT INTO tender_chat_chunks (tender_id, chunk_index, page_tag, content, embedding) VALUES (?, ?, ?, ?, ?)`
  );
  db.transaction(() => {
    db.prepare('DELETE FROM tender_chat_chunks WHERE tender_id = ?').run(tenderId);
    chunks.forEach((c, i) => insert.run(tenderId, i, c.pageTag, c.content, c.embedding));
  })();
}

export function listTenderChatChunks(tenderId: string): TenderChatChunkRow[] {
  return db
    .prepare(
      'SELECT chunk_index, page_tag, content, embedding FROM tender_chat_chunks WHERE tender_id = ? ORDER BY chunk_index'
    )
    .all(tenderId) as TenderChatChunkRow[];
}

function toMessage(row: TenderChatMessageRow): TenderChatMessage {
  let citations: TenderChatCitation[] = [];
  try {
    const parsed: unknown = JSON.parse(row.citations || '[]');
    if (Array.isArray(parsed)) citations = parsed as TenderChatCitation[];
  } catch {
    /* malformed citations column: show the answer without chips */
  }
  return { ...row, citations, mode: row.mode === 'retrieval' ? 'retrieval' : 'full' };
}

/** Saved questions and answers, oldest first. */
export function listTenderChatMessages(tenderId: string): TenderChatMessage[] {
  return (
    db
      .prepare('SELECT * FROM tender_chat_messages WHERE tender_id = ? ORDER BY created_at, rowid')
      .all(tenderId) as TenderChatMessageRow[]
  ).map(toMessage);
}

export interface NewTenderChatMessage {
  tenderId: string;
  question: string;
  answer: string;
  citations: TenderChatCitation[];
  model: string | null;
  promptTokens?: number | null;
  cacheHitTokens?: number | null;
  completionTokens?: number | null;
  mode: TenderChatMode;
}

export function insertTenderChatMessage(input: NewTenderChatMessage): TenderChatMessage {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO tender_chat_messages (id, tender_id, question, answer, citations, model, prompt_tokens,
       cache_hit_tokens, completion_tokens, mode, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.tenderId,
    input.question,
    input.answer,
    JSON.stringify(input.citations),
    input.model,
    input.promptTokens ?? null,
    input.cacheHitTokens ?? null,
    input.completionTokens ?? null,
    input.mode,
    new Date().toISOString()
  );
  return toMessage(db.prepare('SELECT * FROM tender_chat_messages WHERE id = ?').get(id) as TenderChatMessageRow);
}

export function clearTenderChatMessages(tenderId: string): number {
  return db.prepare('DELETE FROM tender_chat_messages WHERE tender_id = ?').run(tenderId).changes;
}

/** Drops the corpus and pieces built from a tender's files (when the files are removed). */
export function clearTenderChatCorpus(tenderIds: string[]): void {
  if (tenderIds.length === 0) return;
  const ph = tenderIds.map(() => '?').join(',');
  db.prepare(`DELETE FROM tender_chat_chunks WHERE tender_id IN (${ph})`).run(...tenderIds);
  db.prepare(`DELETE FROM tender_chat_corpus WHERE tender_id IN (${ph})`).run(...tenderIds);
}
