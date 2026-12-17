import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, initDatabase } from '../../src/server/db/index.js';
import { configureCrawlerPorts, resetCrawlerPorts } from '../../src/server/scrapers/crawlerDeps.js';
import { analyzeTenderById } from '../../src/server/scrapers/tenderAnalysis.js';

const ID = 't-refresh-skip';
const DIRECT_PDF = 'https://portal.example.pk/files/tender-doc.pdf';

function pdfBuffer() {
  return { buffer: Buffer.from('%PDF-1.4 new file'), contentType: 'application/pdf', contentDisposition: null };
}

/** F2-21: Refresh must not download a file it already holds. */
describe('refreshing a tender skips files it already has (F2-21)', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tenders WHERE id = ?').run(ID);
    resetCrawlerPorts();
  });
  afterEach(() => {
    db.prepare('DELETE FROM tenders WHERE id = ?').run(ID);
    resetCrawlerPorts();
  });

  const seed = (directUrl: string) => {
    const dossiers = [
      {
        label: 'Tender Document',
        localPath: `/api/dossiers/${ID}/tender-doc.pdf`,
        originalUrl: DIRECT_PDF,
        mimeType: 'application/pdf',
        sha256: 'already-saved'
      }
    ];
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, pipeline_status, cached_dossiers)
       VALUES (?, ?, 'gilgit', 'GBPPRA', 'Refresh skip test', 'Govt of GB', ?, 'New Opportunity', ?)`
    ).run(ID, ID, directUrl, JSON.stringify(dossiers));
  };

  it('does not fetch the direct document again on Refresh', async () => {
    seed(DIRECT_PDF);
    const fetchFileBuffer = vi.fn().mockResolvedValue(pdfBuffer());
    configureCrawlerPorts({ fetchFileBuffer, fetchHtml: vi.fn().mockResolvedValue('<html></html>') });
    await analyzeTenderById(ID, { forceRefresh: true });
    expect(fetchFileBuffer).not.toHaveBeenCalled();
  });

  it('still fetches a document it does not have yet', async () => {
    seed('https://portal.example.pk/files/other-doc.pdf');
    const fetchFileBuffer = vi.fn().mockResolvedValue(pdfBuffer());
    configureCrawlerPorts({ fetchFileBuffer, fetchHtml: vi.fn().mockResolvedValue('<html></html>') });
    await analyzeTenderById(ID, { forceRefresh: true });
    expect(fetchFileBuffer).toHaveBeenCalledTimes(1);
    expect(fetchFileBuffer).toHaveBeenCalledWith('https://portal.example.pk/files/other-doc.pdf');
  });
});
