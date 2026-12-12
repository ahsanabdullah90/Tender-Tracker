import { describe, it, expect } from 'vitest';
import {
  canBriefFromSource,
  classifyTenderSource,
  describeSkippedSources,
  filterNonTenderLines,
  isNonTenderSource,
  nonTenderLabelKind,
  saysNotATender,
  selectSummarySources
} from '../../src/server/domain/tenderSourceFilter.js';

const SOLAR = {
  title: 'Supply and Installation of 40KW Hybrid Solar Power System at IBA Community College Khairpur',
  organization: 'Sukkur IBA University',
  reference_no: 'EPADS-S-26120847529'
};

const NIT =
  'NOTICE INVITING TENDER. Sukkur IBA University invites sealed bids for Supply and Installation of 40KW Hybrid ' +
  'Solar Power System at IBA Community College Khairpur. Bidding documents with specifications and bill of ' +
  'quantities can be downloaded. Bid security of 2% in the form of a pay order or CDR shall be attached. ' +
  'Closing date: 21 December 2026 at 2:30 PM. Instructions to bidders apply. Eligibility criteria: PEC C-4 or above.';

const PAY_ORDER =
  'NATIONAL BANK OF PAKISTAN PAY ORDER No. 0045123 Date 05-12-2026 Pay to Sukkur IBA University the sum of ' +
  'Rupees Two Lac Only (Rs. 200,000/-) Branch Code 0412 Authorised Signatory Not over Rs. 200,000';

const RECEIPT =
  'A Received from M/s Khan Traders with letter No. 12 the sum of rupees five thousand in cash on account of ' +
  'tender fee. ORIGINAL FORM T.R. 5 (see rule 83) Signature Office Stamp showing Name and Designation';

const OTHER_TENDER =
  'TENDER NOTICE. The Islamic Ideology Council invites bids for Procurement of Stationery and Miscellaneous ' +
  'Items for Financial Year 2024-2025. Bidding documents, specifications and bid security details are available. ' +
  'Closing date: 10 October 2024. Instructions to bidders and eligibility criteria are given in the document.';

describe('tender source filter (SUM-1 source check)', () => {
  it('skips a pay order by its file name or its text', () => {
    expect(nonTenderLabelKind('Pay_Order_Bid_Security.pdf')).toBe('pay order');
    expect(nonTenderLabelKind('Standard Bidding Document')).toBeNull();
    expect(classifyTenderSource(PAY_ORDER, SOLAR)).toMatchObject({ verdict: 'junk', reason: 'pay order' });
    expect(classifyTenderSource(NIT, SOLAR, { label: 'payorder scan' }).verdict).toBe('tender');
  });

  it('skips a treasury receipt, an identity card and an earlier "not a tender" reading', () => {
    expect(classifyTenderSource(RECEIPT, SOLAR)).toMatchObject({ verdict: 'junk', reason: 'receipt or challan' });
    const cnic =
      'N/A N/A • The provided image is an official National Identity Card of Pakistan issued by NADRA. • This document does not constitute a tender notice.';
    expect(classifyTenderSource(cnic, SOLAR).verdict).toBe('junk');
    expect(saysNotATender('This document does not constitute a tender notice or procurement request.')).toBe(true);
    expect(saysNotATender('Supply and installation of a 40KW solar system with batteries.')).toBe(false);
  });

  it('keeps a normal NIT even though it mentions a pay order and CDR as bid security', () => {
    expect(classifyTenderSource(NIT, SOLAR)).toMatchObject({ verdict: 'tender' });
  });

  it("skips another tender's document and blank scans", () => {
    expect(classifyTenderSource(OTHER_TENDER, SOLAR)).toMatchObject({
      verdict: 'junk',
      reason: 'about a different tender'
    });
    expect(classifyTenderSource('CamScanner '.repeat(30), SOLAR).verdict).toBe('junk');
  });

  it('keeps a priced schedule that does not repeat the title, but puts it last', () => {
    const boq =
      'S.No Description Quantity Unit Rate Amount 1 Mono PERC panels 550W 74 Nos 32,000 2,368,000 2 Hybrid inverter ' +
      '10KW 4 Nos 410,000 1,640,000 3 Lithium battery bank 4 Nos 520,000 2,080,000 Total amount 6,088,000';
    expect(classifyTenderSource(boq, SOLAR).verdict).toBe('unsure');
    const selection = selectSummarySources([boq, PAY_ORDER, NIT].join('\n'), SOLAR);
    expect(selection.kept.map(c => c.verdict)).toEqual(['tender', 'unsure']);
    expect(selection.text.startsWith('NOTICE INVITING TENDER')).toBe(true);
    expect(selection.skipped.map(c => c.reason)).toEqual(['pay order']);
    expect(describeSkippedSources(selection.skipped, false)).toBe(
      'Left out 1 attached file that is not a tender document (pay order).'
    );
  });

  it('leaves nothing when every file is junk, and says so', () => {
    const selection = selectSummarySources([PAY_ORDER, RECEIPT].join('\n'), SOLAR);
    expect(selection.kept).toEqual([]);
    expect(selection.text).toBe('');
    expect(describeSkippedSources(selection.skipped, true)).toBe(
      'The attached files are not tender documents (pay order; receipt or challan).'
    );
  });

  it('keeps an Urdu document it cannot compare with the English title', () => {
    const urdu =
      'سکھر آئی بی اے یونیورسٹی کی جانب سے شمسی توانائی کے نظام کی تنصیب کے لیے ٹینڈر طلب کیے جاتے ہیں۔ '.repeat(4);
    expect(classifyTenderSource(urdu, SOLAR).verdict).not.toBe('junk');
  });
});

describe('quick brief source check (BID-1)', () => {
  it('lets the brief come from the tender notice only', () => {
    expect(canBriefFromSource(NIT, SOLAR)).toBe(true);
    expect(canBriefFromSource(PAY_ORDER, SOLAR)).toBe(false);
    expect(canBriefFromSource(RECEIPT, SOLAR)).toBe(false);
    expect(canBriefFromSource(OTHER_TENDER, SOLAR)).toBe(false);
  });

  it('refuses a Vision reading that says the file is an ID card, not a tender', () => {
    const vision =
      'N/A N/A - The provided image is an official National Identity Card of Pakistan issued by NADRA. ' +
      '- This document does not constitute a tender notice, procurement request, or any government bidding document.';
    expect(canBriefFromSource(vision, SOLAR)).toBe(false);
  });

  it('judges a file with no text by its name alone', () => {
    expect(canBriefFromSource('', SOLAR, 'NTN certificate.jpg')).toBe(false);
    expect(canBriefFromSource(null, SOLAR, 'Standard Bidding Document')).toBe(true);
  });

  it('excludes non-tender files from search and chat while keeping short corrigenda', () => {
    expect(isNonTenderSource(PAY_ORDER, SOLAR)).toBe(true);
    expect(isNonTenderSource(RECEIPT, SOLAR)).toBe(true);
    expect(isNonTenderSource(OTHER_TENDER, SOLAR)).toBe(true);
    expect(isNonTenderSource('CamScanner '.repeat(10), SOLAR)).toBe(true);
    expect(isNonTenderSource('', SOLAR, 'Pay_Order_Bid_Security.pdf')).toBe(true);
    expect(isNonTenderSource('Corrigendum: the closing date is extended to 20 January 2027.', SOLAR)).toBe(false);
    expect(isNonTenderSource(NIT, SOLAR)).toBe(false);

    const filtered = filterNonTenderLines([PAY_ORDER, NIT, RECEIPT].join('\n'), SOLAR);
    expect(filtered).toContain('NOTICE INVITING TENDER');
    expect(filtered).not.toContain('PAY ORDER No.');
    expect(filtered).not.toContain('FORM T.R. 5');
  });
});
