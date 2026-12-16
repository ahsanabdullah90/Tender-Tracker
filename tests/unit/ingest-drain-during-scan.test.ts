import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DOSSIERS_DIR,
  claimDueJobs,
  db,
  enqueueDocumentJobs,
  getJobsForTender,
  initDatabase
} from '../../src/server/db/index.js';
import { configureCrawlerPorts, resetCrawlerPorts } from '../../src/server/scrapers/crawlerDeps.js';
import { scanState } from '../../src/server/scrapers/scanState.js';
import { drainDocumentQueue, processDocumentQueue } from '../../src/server/runtime/ingestWorker.js';
import { resetNetworkMonitorForTests } from '../../src/server/services/networkMonitor.js';
import { makePdf, FILLER } from '../fixtures/documents/buildFixtures.js';

/** D7-2: a deep scan no longer holds every document download back; a quick scan still does. */
describe('document downloads during a scan', () => {
  const addTender = (id: string, portalId: string, files: number) => {
    db.prepare(
      `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url, ingestion_status)
       VALUES (?, ?, ?, ?, ?, 'Org', 'https://example.com/x', 'ready')`
    ).run(id, id, portalId, portalId.toUpperCase(), `Tender ${id}`);
    enqueueDocumentJobs(
      id,
      Array.from({ length: files }, (_, i) => ({ url: `https://x.pk/${id}/doc${i}.pdf`, label: `Tender notice ${i}` }))
    );
  };
  const done = (id: string) => getJobsForTender(id).filter(j => j.status === 'done').length;

  beforeEach(() => {
    initDatabase();
    for (const t of ['document_ingest_jobs', 'tenders']) db.prepare(`DELETE FROM ${t}`).run();
    scanState.reset();
    resetCrawlerPorts();
    let active = 0;
    let maxActive = 0;
    (globalThis as { __maxActive?: () => number }).__maxActive = () => maxActive;
    configureCrawlerPorts({
      downloadAndCacheDossier: vi.fn().mockImplementation(async (tenderId: string, url: string, label?: string) => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise(r => setTimeout(r, 5));
        active--;
        const name = path.basename(new URL(url).pathname);
        const dir = path.resolve(DOSSIERS_DIR, tenderId);
        fs.mkdirSync(dir, { recursive: true });
        const body = makePdf([...FILLER, 'Last date for submission of bids: 30-12-2099 at 11:00 AM']);
        fs.writeFileSync(path.resolve(dir, name), body);
        return {
          label: label || name,
          localPath: `/api/dossiers/${tenderId}/${name}`,
          originalUrl: url,
          mimeType: 'application/pdf',
          sha256: `sha-${tenderId}-${name}`,
          sizeBytes: body.length
        };
      })
    });
  });

  afterEach(() => {
    resetCrawlerPorts();
    scanState.reset();
    resetNetworkMonitorForTests();
    fs.rmSync(DOSSIERS_DIR, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('claimDueJobs leaves out jobs of the excluded portals', () => {
    addTender('t-a', 'sppra', 2);
    addTender('t-b', 'kppra', 2);
    const claimed = claimDueJobs(10, 5, ['sppra']);
    expect(claimed).toHaveLength(2);
    expect(claimed.every(j => j.tender_id === 't-b')).toBe(true);
    expect(claimDueJobs(10, 5)).toHaveLength(2); // the excluded portal's jobs are still waiting
  });

  it('a quick scan still holds the documents back', async () => {
    addTender('t-a', 'sppra', 2);
    scanState.beginScan({ depth: 'quick', totalPortals: 2 });
    expect((await processDocumentQueue(5)).skipped).toBe('scan_running');
    expect((await drainDocumentQueue()).skipped).toBe('scan_running');
    expect(done('t-a')).toBe(0);
  });

  it('a deep scan lets small batches through, one at a time, and skips the portal being scanned', async () => {
    addTender('t-a', 'sppra', 3);
    addTender('t-b', 'kppra', 3);
    scanState.beginScan({ depth: 'deep', totalPortals: 2 });
    scanState.setActivePortals(['sppra']);

    const report = await processDocumentQueue(12);
    expect(report.skipped).toBeUndefined();
    expect(report.claimed).toBe(3); // 12 asked for, only the other portal's 3 jobs are eligible
    expect(done('t-b')).toBe(3);
    expect(done('t-a')).toBe(0);
    expect((globalThis as { __maxActive?: () => number }).__maxActive?.()).toBe(1);
  });

  it('a deep scan claims at most 4 jobs per batch', async () => {
    addTender('t-b', 'kppra', 9);
    scanState.beginScan({ depth: 'deep', totalPortals: 2 });
    expect((await processDocumentQueue(12)).claimed).toBe(4);
  });

  it('the drain also keeps going during a deep scan, and stops when the scan ends with the queue empty', async () => {
    addTender('t-b', 'kppra', 6);
    scanState.beginScan({ depth: 'deep', totalPortals: 1 });
    const report = await drainDocumentQueue();
    expect(report.completed).toBe(6);
    expect(done('t-b')).toBe(6);
  });
});
