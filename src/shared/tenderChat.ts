/** Tender document chat: types and limits shared by the server and the Chat tab. */

export const TENDER_CHAT_QUESTION_MAX_CHARS = 2000;

/** How a question was answered: the whole document pack, or only the most relevant pages. */
export type TenderChatMode = 'full' | 'retrieval';

/** One source an answer cites, e.g. `{ file: 'RFP.pdf', page: 12 }` from "(RFP.pdf p.12)". */
export interface TenderChatCitation {
  file: string;
  page: number | null;
}

export interface TenderChatMessage {
  id: string;
  tender_id: string;
  question: string;
  answer: string;
  citations: TenderChatCitation[];
  model: string | null;
  prompt_tokens: number | null;
  cache_hit_tokens: number | null;
  completion_tokens: number | null;
  mode: TenderChatMode;
  created_at: string;
}

/** `GET /api/tenders/:id/chat`. */
export interface TenderChatThread {
  messages: TenderChatMessage[];
  /** The tender has saved documents the chat can read. */
  hasDocuments: boolean;
}
