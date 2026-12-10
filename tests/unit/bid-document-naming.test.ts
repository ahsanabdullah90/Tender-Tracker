import { describe, expect, it } from 'vitest';
import type { CachedDossier } from '../../src/shared/types.js';
import { readsLikeWords } from '../../src/server/domain/bidFolderNaming.js';
import { bidDocumentFileName, docTypeIndexes } from '../../src/server/services/bidDocumentNaming.js';

const dossier = (over: Partial<CachedDossier>): CachedDossier => ({
  label: 'Bidding Document',
  localPath: '/api/dossiers/t1/PPRA_107122026-1_Bidding-Document-1.pdf',
  originalUrl: 'https://ppra.gov.pk/download/1702345678',
  mimeType: 'application/pdf',
  sha256: 'a',
  docType: 'bidding-document',
  ...over
});

const tender = { reference_no: '107122026-1' };

describe('readable bid document names', () => {
  it('tells words from codes', () => {
    expect(readsLikeWords('SBD for Works.pdf')).toBe(true);
    expect(readsLikeWords('Corrigendum No 2.pdf')).toBe(true);
    expect(readsLikeWords('1702345678.pdf')).toBe(false);
    expect(readsLikeWords('20261207_113045_12.pdf')).toBe(false);
    expect(readsLikeWords('3f2a9c4b7d1e0f6a.pdf')).toBe(false);
    expect(readsLikeWords('0b5e8d4c-1f2a-4c3b-9d8e-7a6b5c4d3e2f.pdf')).toBe(false);
    expect(readsLikeWords('ab12.pdf')).toBe(false);
    expect(readsLikeWords('download.php')).toBe(false);
    expect(readsLikeWords('PPRA_107122026-1_Bidding-Document-1.pdf')).toBe(false);
    expect(readsLikeWords('')).toBe(false);
  });

  it('uses the portal name when it reads like words', () => {
    expect(bidDocumentFileName(dossier({ originalName: 'SBD for Works.pdf' }), tender, 1)).toBe('SBD for Works.pdf');
    expect(
      bidDocumentFileName(dossier({ originalUrl: 'https://kppra.gov.pk/files/Tender%20Notice%20Roads.pdf' }), tender, 1)
    ).toBe('Tender Notice Roads.pdf');
    expect(bidDocumentFileName(dossier({ originalName: 'Bid Form.aspx' }), tender, 1)).toBe('Bid Form.pdf');
  });

  it('falls back to "<type> - <reference>" for numeric names', () => {
    expect(bidDocumentFileName(dossier({ originalName: '1702345678.pdf' }), tender, 1)).toBe(
      'Bidding Document - 107122026-1.pdf'
    );
    expect(bidDocumentFileName(dossier({ docType: 'corrigendum', originalName: '99812.pdf' }), tender, 2)).toBe(
      'Corrigendum 2 - 107122026-1.pdf'
    );
    expect(
      bidDocumentFileName(
        dossier({ localPath: '/api/dossiers/t1/x.docx', mimeType: 'application/msword', originalUrl: '' }),
        { reference_no: null },
        1
      )
    ).toBe('Bidding Document.docx');
  });

  it('numbers documents per type in their order', () => {
    const a = dossier({ sha256: 'a', docType: 'corrigendum' });
    const b = dossier({ sha256: 'b' });
    const c = dossier({ sha256: 'c', docType: 'corrigendum' });
    const indexes = docTypeIndexes([a, b, c]);
    expect([indexes.get(a), indexes.get(b), indexes.get(c)]).toEqual([1, 1, 2]);
  });
});
