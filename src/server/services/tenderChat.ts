/**
 * Tender document chat: answers one standalone question from a tender's documents with the
 * `tender_chat` AI (Claude Haiku first, DeepSeek Flash as backup) and saves the answer.
 * Earlier questions are never sent, so each question costs the same.
 */
import { getTenderById, hasTextAiKeyForTool, insertTenderChatMessage, isAiToolEnabled } from '../db/index.js';
import {
  buildChatQuestionPrompt,
  parseCitations,
  TENDER_CHAT_MAX_ANSWER_TOKENS,
  TENDER_CHAT_SYSTEM_PROMPT
} from '../domain/tenderChat.js';
import type { TenderChatMessage } from '../../shared/tenderChat.js';
import { tryConsumeDailyAiText } from './ingestBudget.js';
import { callTextAiCompletionDetailed } from './textAiClient.js';
import { buildChatContext, ensureTenderChatCorpus } from './tenderChatCorpus.js';

export type TenderChatErrorCode = 'NOT_FOUND' | 'NO_DOCUMENTS' | 'AI_OFF' | 'AI_NOT_CONNECTED' | 'BUDGET' | 'AI_FAILED';

export class TenderChatError extends Error {
  constructor(
    readonly code: TenderChatErrorCode,
    message: string
  ) {
    super(message);
  }
}

const STATUS_BY_CODE: Record<TenderChatErrorCode, number> = {
  NOT_FOUND: 404,
  NO_DOCUMENTS: 409,
  AI_OFF: 409,
  AI_NOT_CONNECTED: 409,
  BUDGET: 429,
  AI_FAILED: 502
};

export function tenderChatErrorStatus(code: TenderChatErrorCode): number {
  return STATUS_BY_CODE[code];
}

export async function askTenderChat(tenderId: string, question: string): Promise<TenderChatMessage> {
  const tender = getTenderById(tenderId);
  if (!tender) throw new TenderChatError('NOT_FOUND', 'Tender not found');
  if (!isAiToolEnabled('tender_chat')) {
    throw new TenderChatError('AI_OFF', 'Tender Document Chat is turned off in Settings & data > AI Tools.');
  }
  if (!hasTextAiKeyForTool('tender_chat')) {
    throw new TenderChatError(
      'AI_NOT_CONNECTED',
      'Connect Claude or DeepSeek in Settings & data > AI Tools to use the chat.'
    );
  }

  const corpus = await ensureTenderChatCorpus(tender.id, tender.cached_dossiers || [], tender);
  if (!corpus) {
    throw new TenderChatError('NO_DOCUMENTS', 'This tender has no readable documents yet. Fetch its documents first.');
  }
  if (!tryConsumeDailyAiText()) {
    throw new TenderChatError('BUDGET', "Today's AI budget is used up. Try again tomorrow or raise the daily limit.");
  }

  const { context, mode } = await buildChatContext(tender.id, corpus, question);
  const result = await callTextAiCompletionDetailed({
    toolId: 'tender_chat',
    privacyClass: 'public_tender',
    systemPrompt: TENDER_CHAT_SYSTEM_PROMPT,
    cachePrefix: `Documents for tender "${tender.title}":\n\n${context}`,
    userPrompt: buildChatQuestionPrompt(question, mode),
    maxTokens: TENDER_CHAT_MAX_ANSWER_TOKENS,
    disableThinking: true
  });
  const answer = result?.text?.trim();
  if (!result || !answer) {
    throw new TenderChatError('AI_FAILED', 'The AI did not answer. Try again in a minute.');
  }

  return insertTenderChatMessage({
    tenderId: tender.id,
    question: question.trim(),
    answer,
    citations: parseCitations(answer),
    model: result.model,
    promptTokens: result.usage?.promptTokens ?? null,
    cacheHitTokens: result.usage?.cacheHitTokens ?? null,
    completionTokens: result.usage?.completionTokens ?? null,
    mode
  });
}
