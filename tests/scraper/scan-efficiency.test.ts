import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/server/services/ocrService.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/server/services/ocrService.js')>()),
  extractTenderListFromHtmlWithAI: vi.fn(async () => [
    { title: 'AI found tender', organization: 'Org', directUrl: 'https://x.gov.pk/t/1' }
  ])
}));

import { extractTenderListFromHtmlWithAI } from '../../src/server/services/ocrService.js';
import {
  extractListWithAiFallback,
  clearAiListFallbackCache,
  AI_LIST_FALLBACK_COOLDOWN_MS
} from '../../src/server/scrapers/aiListFallback.js';
import { enrichUndatedItemsFromDetailPages, DETAIL_ENRICH_MAX_ITEMS } from '../../src/server/scrapers/parserHelpers.js';
import type { RawScrapedItem } from '../../src/server/scrapers/parserHelpers.js';
import { PORTAL_DEFINITIONS } from '../../src/server/domain/portalList.js';
import { ScanStateStore } from '../../src/server/scrapers/scanState.js';
import { isAiConnectionAllowedNow } from '../../src/shared/aiSchedule.js';
import {
  db,
  initDatabase,
  createManualTender,
  enqueueDocumentJobs,
  claimDueJobs,
  deferJob,
  getJobsForTender,
  backfillExistingTenderDocumentJobs
} from '../../src/server/db/index.js';

describe('Scan efficiency fixes (audit batch 3)', () => {
  describe('SCR-4: AI list fallback cache and cooldown', () => {
    beforeEach(() => {
      clearAiListFallbackCache();
      vi.mocked(extractTenderListFromHtmlWithAI).mockClear();
    });

    const call = (html: string, now: number) =>
      extractListWithAiFallback({
        portalId: 'p1',
        compactedHtml: html,
        portalName: 'Portal',
        baseUrl: 'https://x.gov.pk',
        tendersUrl: 'https://x.gov.pk/tenders',
        now
      });

    it('reuses the result for an unchanged page and holds a changed page until the cooldown ends', async () => {
      const t0 = 1_000_000;
      expect(await call('<table>a</table>', t0)).toHaveLength(1);
      await call('<table>a</table>', t0 + AI_LIST_FALLBACK_COOLDOWN_MS * 3);
      await call('<table>b</table>', t0 + 60_000);
      expect(extractTenderListFromHtmlWithAI).toHaveBeenCalledTimes(1);

      await call('<table>b</table>', t0 + AI_LIST_FALLBACK_COOLDOWN_MS + 1);
      expect(extractTenderListFromHtmlWithAI).toHaveBeenCalledTimes(2);
    });
  });

  describe('SCR-7: polite detail-page enrichment', () => {
    it('reads at most 20 pages, two at a time, pausing between requests', async () => {
      const portal = PORTAL_DEFINITIONS[0];
      const items: RawScrapedItem[] = Array.from({ length: 30 }, (_, i) => ({
        title: `Tender ${i}`,
        organization: 'Org',
        directUrl: `https://detail.example.gov.pk/tender/${i}`
      }));
      let active = 0;
      let peak = 0;
      let fetched = 0;
      const fetchHtml = async () => {
        active++;
        peak = Math.max(peak, active);
        fetched++;
        await new Promise(resolve => setTimeout(resolve, 1));
        active--;
        return '<html><body><p>Closing Date: 30 December 2026</p></body></html>';
      };
      const pause = vi.fn(async () => {});
      await enrichUndatedItemsFromDetailPages(items, portal, fetchHtml, pause);
      expect(fetched).toBe(DETAIL_ENRICH_MAX_ITEMS);
      expect(peak).toBeLessThanOrEqual(2);
      expect(pause).toHaveBeenCalledTimes(DETAIL_ENRICH_MAX_ITEMS - 2);
    });
  });

  describe('SCR-13: one on-demand document fetch per tender', () => {
    it('shares a pending fetch and forgets it only when that same fetch ends', () => {
      const store = new ScanStateStore();
      const first = Promise.resolve('a');
      const second = Promise.resolve('b');
      store.setDocFetchPromise('t-1', first);
      expect(store.getDocFetchPromise('t-1')).toBe(first);
      store.clearDocFetchPromise('t-1', second);
      expect(store.getDocFetchPromise('t-1')).toBe(first);
      store.clearDocFetchPromise('t-1', first);
      expect(store.getDocFetchPromise('t-1')).toBeUndefined();
    });
  });

  describe('SCR-16 and DA-10: job defer reasons and the startup backfill', () => {
    beforeEach(() => {
      initDatabase();
      db.prepare('DELETE FROM document_ingest_jobs').run();
      db.prepare('DELETE FROM tenders').run();
    });

    it('stores why a job waits as a code, not only as message text', () => {
      const t = createManualTender({ title: 'Supply of Servers', organization: 'PSEB' });
      enqueueDocumentJobs(t.id, [{ url: 'https://x/a.pdf' }, { url: 'https://x/b.pdf' }]);
      const [a, b] = claimDueJobs(2);
      expect(deferJob(a.id, 60, 'Waiting for the daily Vision budget', 'vision')).toBe(true);
      expect(deferJob(b.id, 10, 'Slow network')).toBe(true);
      const reasons = Object.fromEntries(getJobsForTender(t.id).map(j => [j.id, j.defer_reason]));
      expect(reasons[a.id]).toBe('vision');
      expect(reasons[b.id]).toBeNull();
    });

    it('queues backfill jobs for every waiting tender in one pass', () => {
      const ids = ['Alpha', 'Beta'].map(title => createManualTender({ title, organization: 'Org' }).id);
      for (const id of ids) {
        db.prepare(`UPDATE tenders SET direct_url = ?, doc_fetch_status = 'none' WHERE id = ?`).run(
          `https://x.gov.pk/${id}.pdf`,
          id
        );
      }
      expect(backfillExistingTenderDocumentJobs()).toBe(2);
      expect(backfillExistingTenderDocumentJobs()).toBe(0);
    });
  });

  describe('AI-13: the AI processing window holds only DeepSeek in off-peak mode', () => {
    const mondayPeakUtc = Date.UTC(2026, 11, 7, 2, 0);
    const mondayOffPeakUtc = Date.UTC(2026, 11, 7, 12, 0);
    const offpeak = { mode: 'deepseek_offpeak' as const, windows: [] };

    it('holds DeepSeek during peak hours and lets Claude and Gemini run', () => {
      expect(isAiConnectionAllowedNow('deepseek', offpeak, mondayPeakUtc)).toBe(false);
      expect(isAiConnectionAllowedNow('deepseek', offpeak, mondayOffPeakUtc)).toBe(true);
      expect(isAiConnectionAllowedNow('claude', offpeak, mondayPeakUtc)).toBe(true);
      expect(isAiConnectionAllowedNow('gemini', offpeak, mondayPeakUtc)).toBe(true);
      expect(isAiConnectionAllowedNow('deepseek', { mode: 'always', windows: [] }, mondayPeakUtc)).toBe(true);
    });
  });
});
