import { recordPortalScanRun } from '../db/index.js';
import type { PortalScanRun } from '../../shared/portalHealth.js';
import { reportIgnoredError } from '../../shared/errors.js';
import type { ScrapeResult } from './parserHelpers.js';

/**
 * Collects one portal scan's numbers while `scanSinglePortal` runs and writes them to
 * `portal_scan_runs` at the end. A failed write never fails the scan.
 */
export class ScanRunLog {
  private readonly startedMs = Date.now();
  private run: Omit<PortalScanRun, 'started_at' | 'finished_at' | 'duration_ms'>;

  constructor(portalId: string) {
    this.run = {
      portal_id: portalId,
      outcome: 'error',
      error_code: null,
      listed_count: 0,
      new_count: 0,
      relevant_count: 0,
      filtered_count: 0,
      pages_read: 0,
      pages_available: null,
      used_ai_fallback: false
    };
  }

  setOutcome(outcome: PortalScanRun['outcome'], errorCode: string | null): void {
    this.run.outcome = outcome;
    this.run.error_code = errorCode;
  }

  countTender(result: { isNew?: boolean; matched?: boolean }): void {
    if (result.isNew) this.run.new_count++;
    if (result.matched) this.run.relevant_count++;
    else this.run.filtered_count++;
  }

  /** A scrape that returned: `empty` when the page gave nothing (or only the AI fallback read it). */
  finishScrape(result: ScrapeResult, selectorMiss: boolean): void {
    this.setOutcome(selectorMiss ? 'empty' : 'ok', selectorMiss ? 'PARSE_EMPTY' : null);
    this.run.listed_count = result.items.length;
    this.run.pages_read = result.pagesScanned || 1;
    this.run.pages_available = result.pagesAvailable ?? null;
    this.run.used_ai_fallback = Boolean(result.usedAiFallback);
  }

  save(): void {
    const finished = Date.now();
    try {
      recordPortalScanRun({
        ...this.run,
        started_at: new Date(this.startedMs).toISOString(),
        finished_at: new Date(finished).toISOString(),
        duration_ms: finished - this.startedMs
      });
    } catch (err) {
      reportIgnoredError('scanRunLog.save', err);
    }
  }
}
