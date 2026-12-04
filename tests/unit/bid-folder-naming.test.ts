import { describe, expect, it } from 'vitest';
import {
  BID_FOLDER_NAME_MAX,
  BID_PATH_MAX,
  buildBidFolderName,
  cleanPathSegment,
  fitFileName,
  shortReference,
  uniqueName
} from '../../src/server/domain/bidFolderNaming.js';

describe('bid folder naming', () => {
  it('builds "Title (Ref)" names within the length cap', () => {
    expect(buildBidFolderName('Supply of IT Equipment', 'KPITB-123')).toBe('Supply of IT Equipment (KPITB-123)');
    const long = buildBidFolderName(
      'Conduct of Quality Assurance Test (QAT) in PEIMA Schools for the academic year 2026-27',
      'NIT No. PEIMA/QAT/2026/45'
    );
    expect(long.length).toBeLessThanOrEqual(BID_FOLDER_NAME_MAX);
    expect(long).toMatch(/^Conduct of Quality Assurance .*\(PEIMA-QAT-2026-45\)$/);
  });

  it('uses the title alone without a reference and never returns an empty name', () => {
    expect(buildBidFolderName('Solar Plant', null)).toBe('Solar Plant');
    expect(buildBidFolderName('???', '')).toBe('Tender');
  });

  it('shortens long references to their last parts', () => {
    expect(shortReference('NIT No. KPITB/IT/2026/123')).toBe('KPITB-IT-2026-123');
    expect(shortReference('ABC/DEF/GHIJKLMNOP/QRSTUV/2026/00123', 12)).toBe('2026-00123');
    expect(shortReference(null)).toBe('');
  });

  it('removes characters Windows and OneDrive reject, and guards reserved names', () => {
    expect(cleanPathSegment('Pipes: a/b\\c *?"<>| end. ')).toBe('Pipes- a-b-c - end');
    expect(cleanPathSegment('CON')).toBe('CON_');
    expect(cleanPathSegment('nul.txt')).toBe('nul.txt_');
  });

  it('adds (2), (3) to clashing names, before the extension for files', () => {
    const taken = new Set(['Bid', 'Bid (2)', 'notice.pdf']);
    expect(uniqueName('Bid', n => taken.has(n))).toBe('Bid (3)');
    expect(uniqueName('notice.pdf', n => taken.has(n))).toBe('notice (2).pdf');
  });

  it('shortens file names that would exceed the path limit and keeps the extension', () => {
    const dir = `C:\\${'x'.repeat(200)}`;
    const name = fitFileName(dir, `${'long name '.repeat(20)}.pdf`);
    expect(dir.length + 1 + name.length).toBeLessThanOrEqual(BID_PATH_MAX);
    expect(name.endsWith('.pdf')).toBe(true);
  });
});
