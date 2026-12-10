import { describe, expect, it } from 'vitest';
import {
  buildChatQuestionPrompt,
  buildCorpusFingerprint,
  chooseChatMode,
  estimateTokens,
  formatPageTag,
  parseCitations,
  TENDER_CHAT_FULL_CORPUS_MAX_TOKENS
} from '../../src/server/domain/tenderChat.js';

describe('Tender chat rules', () => {
  it('tags parts by file and page, without brackets that would break the tag', () => {
    expect(formatPageTag('RFP.pdf', 12)).toBe('[RFP.pdf p.12]');
    expect(formatPageTag('Forms.docx')).toBe('[Forms.docx]');
    expect(formatPageTag('Bid [final] (v2).pdf', 1)).toBe('[Bid final v2.pdf p.1]');
  });

  it('parses (file p.N) citations once each, ignoring amounts and section numbers', () => {
    const answer =
      'Bid security is 2% (RFP.pdf p.12). Submit by 5 May (RFP.pdf p.12) and (Bidding Document.pdf, page 3). ' +
      'Forms are in (Forms.docx). Fee is (Rs. 50,000.00) per section (2.1).';
    expect(parseCitations(answer)).toEqual([
      { file: 'RFP.pdf', page: 12 },
      { file: 'Bidding Document.pdf', page: 3 },
      { file: 'Forms.docx', page: null }
    ]);
    expect(parseCitations('The documents do not say.')).toEqual([]);
  });

  it('switches to retrieval mode only above the Haiku long-context threshold', () => {
    expect(chooseChatMode(TENDER_CHAT_FULL_CORPUS_MAX_TOKENS)).toBe('full');
    expect(chooseChatMode(TENDER_CHAT_FULL_CORPUS_MAX_TOKENS + 1)).toBe('retrieval');
    expect(estimateTokens('a'.repeat(400))).toBe(100);
  });

  it('fingerprints the document set regardless of order, and changes when a file or OCR text is added', () => {
    const base = buildCorpusFingerprint(['a', 'b'], 0);
    expect(buildCorpusFingerprint(['b', 'a'], 0)).toBe(base);
    expect(buildCorpusFingerprint(['a', 'b', 'c'], 0)).not.toBe(base);
    expect(buildCorpusFingerprint(['a', 'b'], 500)).not.toBe(base);
  });

  it('sends the question alone, saying whether the documents are complete', () => {
    expect(buildChatQuestionPrompt(' What is the fee? ', 'full')).toContain('Question: What is the fee?');
    expect(buildChatQuestionPrompt('Fee?', 'retrieval')).toContain('most relevant pages');
  });
});
