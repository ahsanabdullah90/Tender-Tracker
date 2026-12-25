import type { RequestHandler } from 'express';
import { reportIgnoredError } from '../../shared/errors.js';
import { recordLocalDbChange } from '../db/index.js';

/**
 * Write requests that leave nothing for the other PC to lose: sync itself, scans and scheduled jobs, opening or
 * looking at things, connection tests, document re-fetches and this PC's own settings. A new route counts unless it
 * is listed here, so a missed one asks before a Pull and never loses work.
 */
const NOT_OPERATOR_CHANGES: readonly RegExp[] = [
  /^\/sync\//,
  /^\/scan\//,
  /^\/health\//,
  /^\/system\/(shutdown|network|tasks|ingest-jobs|schedule-power)(\/|$)/,
  /^\/ai\/(models|test)$/,
  /^\/tenders\/bid-folders\/(settings|sync)$/,
  /\/(viewed|open|reveal|open-root|open-folder|browse|hitl-launch|hitl-verify|preview|cancel|search)$/,
  /\/(retry-documents|retry-missing-documents)$/
];

/**
 * UP-9b: only what the operator does is a local change for OneDrive sync (stage, star, note, edits, settings), so the
 * app's start-up work, scans and scheduled jobs never make an untouched PC report changes.
 */
export function trackOperatorChanges(): RequestHandler {
  return (req, res, next) => {
    const reads = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
    if (!reads && !NOT_OPERATOR_CHANGES.some(pattern => pattern.test(req.path))) {
      // "close" also fires when the page is closed before the answer, while the route carries on (U-2).
      res.on('close', () => {
        if (res.writableFinished && res.statusCode >= 400 && res.statusCode < 500) return; // refused
        try {
          recordLocalDbChange();
        } catch (err) {
          reportIgnoredError('OperatorChange', err);
        }
      });
    }
    next();
  };
}
