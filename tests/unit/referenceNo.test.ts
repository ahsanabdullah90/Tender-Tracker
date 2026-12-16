import { describe, it, expect } from 'vitest';
import {
  isValidReferenceNo,
  normalizeReferenceNo,
  extractNormalizedReferencesFromText,
  isStrongNormalizedReference
} from '../../src/server/domain/referenceNo.js';

describe('generic references and rule citations are never strong (D3-1)', () => {
  it('rejects document-type words with a year and citations of rules or systems', () => {
    for (const ref of [
      'TENDER NOTICE 2026',
      'Tender No. 5/2026',
      'SPP Rules-2010',
      'PPRA Rules-2004',
      'KPPRA-2014',
      'E-PADS/2026'
    ]) {
      const norm = normalizeReferenceNo(ref);
      expect(norm === null || !isStrongNormalizedReference(norm), ref).toBe(true);
    }
  });

  it('rejects document words with a serial or fiscal year, and a bare agency code with only a year (D-3b)', () => {
    for (const ref of [
      'NIT No. 01/2026-27',
      'Tender No. 12/2026-27',
      'Tender Notice No. 03 of 2026',
      'Tender Notice No. 1/2026-2027',
      'Tender Enquiry No. 15 of 2026-27',
      'RFP-2026-001',
      'IFB No. 2026/001',
      'TN-01/2026',
      'No. SO(G)/E&SED/2026'
    ]) {
      const norm = ref.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
      expect(isStrongNormalizedReference(norm), ref).toBe(false);
    }
  });

  it('keeps real agency references with their own serial strong (D-3b)', () => {
    for (const ref of [
      'A(01)/PSEB/2026-37',
      'PSDF/PROC/2026/112',
      'FDE/IT/2026-77',
      'NUST/IT-2026/01',
      'PHD/EQ/2026-88',
      'NITB/2026/045'
    ]) {
      const norm = ref.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
      expect(isStrongNormalizedReference(norm), ref).toBe(true);
    }
  });

  it('keeps agency references strong and ignores citations inside free text', () => {
    expect(isStrongNormalizedReference(normalizeReferenceNo('A(01)/PSEB/2026-37')!)).toBe(true);
    expect(isStrongNormalizedReference(normalizeReferenceNo('EPADS-S-26120847498')!)).toBe(true);
    expect(
      extractNormalizedReferencesFromText('Bids are invited under SPP Rules-2010 and PPRA Rules-2004 (E-PADS/2026).')
    ).toEqual([]);
    expect(extractNormalizedReferencesFromText('Tender No. A(01)/PSEB/2026-37 issued under SPP Rules-2010')).toEqual([
      normalizeReferenceNo('A(01)/PSEB/2026-37')
    ]);
  });
});

describe('referenceNo (Procurement Reference Normalization & Validation)', () => {
  describe('isValidReferenceNo', () => {
    it('returns false for null, undefined, empty, or whitespace-only inputs', () => {
      expect(isValidReferenceNo(null)).toBe(false);
      expect(isValidReferenceNo(undefined)).toBe(false);
      expect(isValidReferenceNo('')).toBe(false);
      expect(isValidReferenceNo('   ')).toBe(false);
    });

    it('returns false for strings shorter than 4 chars or longer than 40 chars', () => {
      expect(isValidReferenceNo('123')).toBe(false);
      expect(isValidReferenceNo('AB1')).toBe(false);
      expect(isValidReferenceNo('A'.repeat(41) + '1')).toBe(false);
    });

    it('returns false for generic words without valid reference structure', () => {
      expect(isValidReferenceNo('tender')).toBe(false);
      expect(isValidReferenceNo('procurement')).toBe(false);
      expect(isValidReferenceNo('corrigendum')).toBe(false);
      expect(isValidReferenceNo('quotation')).toBe(false);
      expect(isValidReferenceNo('bidding')).toBe(false);
    });

    it('returns false for strings without any digits', () => {
      expect(isValidReferenceNo('TENDER-NOTICE')).toBe(false);
      expect(isValidReferenceNo('PROCUREMENT-PKG')).toBe(false);
      expect(isValidReferenceNo('ABC-DEF-GHI')).toBe(false);
    });

    it('returns false for calendar dates formatted as references', () => {
      expect(isValidReferenceNo('15-06-2026')).toBe(false);
      expect(isValidReferenceNo('2026-06-15')).toBe(false);
      expect(isValidReferenceNo('06/2026')).toBe(false);
      expect(isValidReferenceNo('2026/04/12')).toBe(false);
    });

    it('returns false for non-reference prefixes (months, fiscal years, lots, upload paths)', () => {
      expect(isValidReferenceNo('Jun-2026')).toBe(false);
      expect(isValidReferenceNo('november-2025')).toBe(false);
      expect(isValidReferenceNo('FY-2026-27')).toBe(false);
      expect(isValidReferenceNo('Lot-12')).toBe(false);
      expect(isValidReferenceNo('covid-19')).toBe(false);
      expect(isValidReferenceNo('upload-12345')).toBe(false);
      expect(isValidReferenceNo('uploads/2026/05')).toBe(false);
      expect(isValidReferenceNo('item-42')).toBe(false);
      expect(isValidReferenceNo('annex-1')).toBe(false);
    });

    it('returns false for bare document types with short serials', () => {
      expect(isValidReferenceNo('RFP-01')).toBe(false);
      expect(isValidReferenceNo('rfp 12')).toBe(false);
      expect(isValidReferenceNo('NIT-5')).toBe(false);
      expect(isValidReferenceNo('EOI-99')).toBe(false);
      expect(isValidReferenceNo('Tender-1')).toBe(false);
    });

    it('returns false for file names and URL paths', () => {
      expect(isValidReferenceNo('tender_notice_123.pdf')).toBe(false);
      expect(isValidReferenceNo('specs_v2.docx')).toBe(false);
      expect(isValidReferenceNo('data/procurement/notice')).toBe(false);
      expect(isValidReferenceNo('uploads/2026/05/file')).toBe(false);
    });

    it('returns true for genuine procurement references', () => {
      expect(isValidReferenceNo('TSE-2425026')).toBe(true);
      expect(isValidReferenceNo('P&S/IT/2026/04')).toBe(true);
      expect(isValidReferenceNo('FDE/PROC/2026/SOLAR')).toBe(true);
      expect(isValidReferenceNo('No.F.1(2)/2026')).toBe(true);
      expect(isValidReferenceNo('NDMA/PROC/2026/01')).toBe(true);
      expect(isValidReferenceNo('PUNJAB-FDE-8821')).toBe(true);
      expect(isValidReferenceNo('TEVTA/GIZ/2026-99')).toBe(true);
      expect(isValidReferenceNo('PPRA-ADV-10492')).toBe(true);
    });

    it('extracts & references while ignoring URL path tokens', () => {
      const refs = extractNormalizedReferencesFromText(
        'Ref M&E/PROC/2026-01 details at https://portal.gov.pk/uploads/2026/FAKE-9999/notice.pdf'
      );
      expect(refs).toContain('meproc202601');
      expect(refs).not.toContain('fake9999');
    });
  });

  describe('normalizeReferenceNo', () => {
    it('returns null for invalid references', () => {
      expect(normalizeReferenceNo(null)).toBeNull();
      expect(normalizeReferenceNo('')).toBeNull();
      expect(normalizeReferenceNo('tender')).toBeNull();
      expect(normalizeReferenceNo('15-06-2026')).toBeNull();
      expect(normalizeReferenceNo('RFP-01')).toBeNull();
    });

    it('lowercases and strips punctuation/spaces for valid references', () => {
      expect(normalizeReferenceNo('TSE-2425026')).toBe('tse2425026');
      expect(normalizeReferenceNo('P&S/IT/2026/04')).toBe('psit202604');
      expect(normalizeReferenceNo('NDMA / PROC / 2026-01')).toBe('ndmaproc202601');
      expect(normalizeReferenceNo('PUNJAB_FDE.8821')).toBe('punjabfde8821');
    });

    it('returns null if normalized alphanumeric string is shorter than 4 chars', () => {
      // Even if raw passes boundary, if normalized has < 4 chars
      expect(normalizeReferenceNo('A-1')).toBeNull();
    });
  });
});
