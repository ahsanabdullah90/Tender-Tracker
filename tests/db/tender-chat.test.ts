import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  db,
  DOSSIERS_DIR,
  clearTenderChatMessages,
  getTenderChatCorpus,
  initDatabase,
  insertTenderChatMessage,
  listTenderChatChunks,
  listTenderChatMessages,
  slimPassedTenders
} from '../../src/server/db/index.js';
import { buildChatContext, ensureTenderChatCorpus } from '../../src/server/services/tenderChatCorpus.js';
import type { CachedDossier } from '../../src/shared/types.js';
import { makeMultiPagePdf, makePdf } from '../fixtures/documents/buildFixtures.js';

const ID = 't-chat-db-1';

function addTender(extractedText = '') {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url,
                          pipeline_status, ingestion_status, extracted_text)
     VALUES (?, ?, 'School repairs', 'Works Department', 'sppra', 'SPPRA', 'https://example.com/c',
             'New Opportunity', 'ready', ?)`
  ).run(ID, ID, extractedText);
}

function saveFile(name: string, buf: Buffer, sha256: string): CachedDossier {
  const dir = path.join(DOSSIERS_DIR, ID);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), buf);
  return {
    label: name,
    originalName: name,
    localPath: `/api/dossiers/${ID}/${encodeURIComponent(name)}`,
    originalUrl: `https://example.com/${name}`,
    mimeType: 'application/pdf',
    sha256
  };
}

const LONG = 'The bid security shall be two percent of the bid price, payable as a bank guarantee.';

describe('Tender chat corpus and storage', () => {
  const cleanup = () => {
    db.prepare('DELETE FROM tenders WHERE id = ?').run(ID);
    fs.rmSync(path.join(DOSSIERS_DIR, ID), { recursive: true, force: true });
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
  });
  afterEach(cleanup);

  it('tags each PDF page, caches the corpus, and rebuilds it only when the documents change', async () => {
    addTender();
    const rfp = saveFile(
      'RFP.pdf',
      makeMultiPagePdf([[LONG], ['Completion period is six months from the start.']]),
      'h1'
    );
    const first = await ensureTenderChatCorpus(ID, [rfp]);
    expect(first?.text).toContain(`[RFP.pdf p.1]\n${LONG}`);
    expect(first?.text).toContain('[RFP.pdf p.2]\nCompletion period');
    const builtAt = first!.built_at;

    expect((await ensureTenderChatCorpus(ID, [rfp]))?.built_at).toBe(builtAt);

    const corrigendum = saveFile(
      'Corrigendum.pdf',
      makePdf(['Corrigendum: the closing date is extended to 20 January 2027.']),
      'h2'
    );
    const rebuilt = await ensureTenderChatCorpus(ID, [rfp, corrigendum]);
    expect(rebuilt?.text).toContain('[Corrigendum.pdf p.1]');
    expect(getTenderChatCorpus(ID)?.fingerprint).not.toBe(first?.fingerprint);
  });

  it("falls back to the tender's OCR text for a scanned file, tagged with its name", async () => {
    addTender('Scanned notice text: the tender fee is Rs 1,000 and the site visit is on Monday.');
    const scan = saveFile('Notice.pdf', makePdf([]), 'h3');
    const corpus = await ensureTenderChatCorpus(ID, [scan]);
    expect(corpus?.text).toContain('[Notice.pdf]\nScanned notice text');
  });

  it('returns null when nothing is readable', async () => {
    addTender();
    expect(await ensureTenderChatCorpus(ID, [saveFile('Blank.pdf', makePdf([]), 'h4')])).toBeNull();
  });

  it('sends only the relevant tagged pieces for a large pack, embedding them once', async () => {
    addTender();
    const rfp = saveFile('RFP.pdf', makeMultiPagePdf([[LONG], ['Completion period is six months.']]), 'h5');
    const corpus = (await ensureTenderChatCorpus(ID, [rfp]))!;
    const big = { ...corpus, token_estimate: 500_000 };
    const res = await buildChatContext(ID, big, 'What is the bid security?');
    expect(res.mode).toBe('retrieval');
    expect(res.context).toContain('[RFP.pdf p.1]');
    expect(listTenderChatChunks(ID).length).toBe(2);
    expect((await buildChatContext(ID, corpus, 'x')).mode).toBe('full');
  });

  it('saves, lists and clears messages; removing or slimming the tender removes chat data', async () => {
    addTender();
    const msg = insertTenderChatMessage({
      tenderId: ID,
      question: 'Fee?',
      answer: 'Rs 1,000 (Notice.pdf)',
      citations: [{ file: 'Notice.pdf', page: null }],
      model: 'claude-haiku-5-5',
      promptTokens: 1200,
      cacheHitTokens: 0,
      completionTokens: 30,
      mode: 'full'
    });
    expect(listTenderChatMessages(ID)).toEqual([msg]);
    expect(msg.citations).toEqual([{ file: 'Notice.pdf', page: null }]);
    expect(clearTenderChatMessages(ID)).toBe(1);

    insertTenderChatMessage({ ...msg, tenderId: ID, mode: 'full' });
    await ensureTenderChatCorpus(ID, [saveFile('RFP.pdf', makePdf([LONG]), 'h6')]);
    slimPassedTenders([ID]);
    expect(listTenderChatMessages(ID)).toEqual([]);
    expect(getTenderChatCorpus(ID)).toBeNull();

    insertTenderChatMessage({ ...msg, tenderId: ID, mode: 'full' });
    db.prepare('DELETE FROM tenders WHERE id = ?').run(ID);
    expect(db.prepare('SELECT COUNT(*) AS c FROM tender_chat_messages WHERE tender_id = ?').get(ID)).toEqual({ c: 0 });
  });

  it('excludes non-tender PDFs and non-tender fallback lines from the chat corpus', async () => {
    const payOrderText =
      'NATIONAL BANK OF PAKISTAN PAY ORDER No. 0045123 Date 05-12-2026 Pay to Works Department the sum of Rupees Two Lac Only';
    addTender(`${payOrderText}\nSchool repairs tender notice: earnest money is 2% of bid value.`);
    const payOrderPdf = saveFile('Pay_Order.pdf', makePdf([payOrderText]), 'h-po');
    const rfpPdf = saveFile('RFP.pdf', makePdf([LONG]), 'h-rfp');

    const corpus = await ensureTenderChatCorpus(ID, [payOrderPdf, rfpPdf]);
    expect(corpus?.text).toContain(`[RFP.pdf p.1]\n${LONG}`);
    expect(corpus?.text).not.toContain('PAY ORDER No.');

    const scanNotice = saveFile('Notice.pdf', makePdf([]), 'h-notice-scan');
    const scanPayOrder = saveFile('Pay_Order_Scan.pdf', makePdf([]), 'h-po-scan');
    const fallbackOnly = await ensureTenderChatCorpus(ID, [scanPayOrder, scanNotice]);
    expect(fallbackOnly?.text).toContain('[Notice.pdf]\nSchool repairs tender notice');
    expect(fallbackOnly?.text).not.toContain('PAY ORDER No.');
    expect(fallbackOnly?.text).not.toContain('Pay_Order_Scan.pdf');
  });
});
