import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import { epadsGuidUploadedAt, isForeignEpadsFile } from '../../src/server/domain/sppraFileOwnership.js';
import {
  parseSppraDownloadUrl,
  publishedDocsToUrls,
  type SppraPublishedDocRecord
} from '../../src/server/services/sppraClient.js';
import { foreignEpadsFileReason } from '../../src/server/services/epadsFileCleanup.js';
import { buildSppraDownloadUrl } from '../../src/server/services/sppraClient.js';

const fixture = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../fixtures/portals/sppra/published-docs.json'), 'utf8')
) as { data: SppraPublishedDocRecord[] };

describe('EPADS file ownership (upload time in the DMS GUID)', () => {
  it('reads the upload time at the end of the GUID as Pakistan time', () => {
    expect(epadsGuidUploadedAt('7aa5105f-1756-4f58-bd1d-0b4f08be5dfe261127125402599')?.toISOString()).toBe(
      '2026-11-27T07:54:02.599Z'
    );
    expect(epadsGuidUploadedAt('f2dd3acb-e49a-4dc7-9e87-63a080b1a90b240919114403296')?.getUTCFullYear()).toBe(2024);
  });

  it('returns null for GUIDs without a valid stamp', () => {
    expect(epadsGuidUploadedAt('f2dd3acb-e49a-4dc7-9e87-63a080b1a90b')).toBeNull();
    expect(epadsGuidUploadedAt('abc-261332125402599')).toBeNull(); // month 13
    expect(epadsGuidUploadedAt('abc-260231125402599')).toBeNull(); // 31 February
    expect(epadsGuidUploadedAt(null)).toBeNull();
  });

  it('calls a file foreign only when uploaded long before the tender was published', () => {
    const template = 'f2dd3acb-e49a-4dc7-9e87-63a080b1a90b240919114403296';
    const own = '7aa5105f-1756-4f58-bd1d-0b4f08be5dfe261127125402599';
    expect(isForeignEpadsFile(template, '2026-12-04T10:00:00.000Z')).toBe(true);
    expect(isForeignEpadsFile(own, '2026-12-04T10:00:00.000Z')).toBe(false);
    // A corrigendum is uploaded after publication.
    expect(isForeignEpadsFile(own, '2026-11-01T10:00:00.000Z')).toBe(false);
    // Unknown dates never count as foreign.
    expect(isForeignEpadsFile(template, null)).toBe(false);
    expect(isForeignEpadsFile('no-stamp', '2026-12-04')).toBe(false);
  });
});

describe('publishedDocsToUrls keeps only the tender’s own files', () => {
  it('drops the 2024 template file and a file published under another pdid', () => {
    const { urls, foreign } = publishedDocsToUrls(fixture.data, 717454, '2026-12-04T09:00:00.000Z');
    expect(foreign).toBe(2);
    expect(urls.map(u => parseSppraDownloadUrl(u)?.fileId)).toEqual([8987505, 9006001]);
    expect(parseSppraDownloadUrl(urls[1])?.label).toBe('Corrigendum No. 1');
  });

  it('keeps every file when the publish date is unknown, except another pdid’s', () => {
    const { urls, foreign } = publishedDocsToUrls(fixture.data, 717454, null);
    expect(foreign).toBe(1);
    expect(urls).toHaveLength(3);
  });

  it('names why a saved EPADS file is not the tender’s own', () => {
    const template = buildSppraDownloadUrl(
      768628,
      'f2dd3acb-e49a-4dc7-9e87-63a080b1a90b240919114403296',
      'Tender Notice'
    );
    const old = buildSppraDownloadUrl(
      768628,
      'f2dd3acb-e49a-4dc7-9e87-63a080b1a90b240919114403296',
      'Bidding Document'
    );
    const own = buildSppraDownloadUrl(8987505, '1b2f6c1e-6a5d-4f0e-9c3e-7d8e1a2b3c4d261203101530412', 'SBD');
    expect(foreignEpadsFileReason(template, '2026-12-04')).toBe('listing template link');
    expect(foreignEpadsFileReason(old, '2026-12-04')).toBe('uploaded long before the tender was published');
    expect(foreignEpadsFileReason(own, '2026-12-04')).toBeNull();
    expect(foreignEpadsFileReason('https://example.org/a.pdf', '2026-12-04')).toBeNull();
  });
});
