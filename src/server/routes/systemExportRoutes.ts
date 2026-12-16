/** CSV and calendar (.ics) export endpoints of the system router. */
import { Request, Response, Router } from 'express';
import { getValidatedQuery, sendError, validateQuery, type InferSchema } from './routeUtils.js';
import { getAllTenders, getTenderById, listUpcomingMilestones } from '../db/index.js';
import { generateTenderIcs } from '../services/calendarExport.js';
import { isInboxTenderStatus, type Tender } from '../../shared/types.js';
import { isReviewTender } from '../../shared/tenderFit.js';
import { getPktDateKey } from '../../shared/pktDate.js';
import { exportCsvQuerySchema, exportIcsQuerySchema } from './systemSchemas.js';

/**
 * One definition of the export scopes for CSV and calendar files: `inbox` is the Inbox stages
 * (New Opportunity, Watching) minus the fit-check Review list; `pipeline` is every later stage
 * except Passed. Any other scope keeps every tender.
 */
function matchesExportScope(t: Tender, scope: string | undefined): boolean {
  if (scope === 'inbox') return isInboxTenderStatus(t.pipeline_status) && !isReviewTender(t);
  if (scope === 'pipeline') return !isInboxTenderStatus(t.pipeline_status) && t.pipeline_status !== 'Passed';
  return true;
}

export function registerExportRoutes(router: Router): void {
  // 2. Export Tenders to CSV
  router.get('/export/csv', validateQuery(exportCsvQuerySchema), (_req, res) => {
    const query = getValidatedQuery<InferSchema<typeof exportCsvQuerySchema>>(res);
    // Inbox only: watchingOnly=true keeps Watching, false keeps New Opportunity, absent keeps both.
    const inboxStatus =
      query.watchingOnly === true ? 'Watching' : query.watchingOnly === false ? 'New Opportunity' : null;
    const tenders = getAllTenders({
      track: query.track,
      portalId: query.portal || query.portalId,
      status: query.status,
      search: query.search,
      bookmarkedOnly: query.bookmarkedOnly,
      corrigendumOnly: query.corrigendumOnly
    }).filter(
      t =>
        matchesExportScope(t, query.scope) &&
        (query.scope !== 'inbox' ||
          ((!inboxStatus || t.pipeline_status === inboxStatus) && (!query.unreadOnly || t.viewed === 0)))
    );

    const headers = [
      'Reference No',
      'Title',
      'Organization',
      'Portal Name',
      'Domain Tracks',
      'Matched Keywords',
      'Pipeline Status',
      'Closing Date',
      'Estimated Value',
      'Location',
      'Has Corrigendum',
      'Direct URL',
      'Notes'
    ];

    const escapeCsv = (str: string | null | undefined) => {
      if (!str) return '""';
      let raw = String(str);
      if (/^[=+\-@\t\r]/.test(raw)) {
        raw = `'${raw}`;
      }
      const s = raw.replace(/"/g, '""');
      return `"${s}"`;
    };

    const rows = tenders.map(t => [
      escapeCsv(t.reference_no),
      escapeCsv(t.title),
      escapeCsv(t.organization),
      escapeCsv(t.portal_name),
      escapeCsv(t.domain_tracks.join(', ')),
      escapeCsv(t.matched_keywords.join(', ')),
      escapeCsv(t.pipeline_status),
      escapeCsv(
        !t.closing_date || t.closing_date_formatted === 'Not Available'
          ? 'No deadline stated'
          : t.closing_date_formatted
      ),
      escapeCsv(t.estimated_value),
      escapeCsv(t.location),
      escapeCsv(t.has_corrigendum ? 'Yes' : 'No'),
      escapeCsv(t.direct_url),
      escapeCsv(t.status_notes)
    ]);

    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map(r => r.join(','))].join('\r\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="tender_tracker_tenders_' + getPktDateKey() + '.csv"');
    res.send(csvContent);
  });

  // 2b. Export Closing Deadlines to Calendar (.ics, Upgrade 3.4)
  router.get('/export/ics', validateQuery(exportIcsQuerySchema), (_req: Request, res: Response) => {
    const query = getValidatedQuery<InferSchema<typeof exportIcsQuerySchema>>(res);
    if (query.tenderId) {
      const tender = getTenderById(query.tenderId);
      if (!tender) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
      if (!tender.closing_date) {
        return sendError(res, 400, 'Tender does not have a closing date to export', 'VALIDATION_ERROR');
      }
      const milestones = listUpcomingMilestones(365).filter(m => m.milestone.tender_id === tender.id);
      const ics = generateTenderIcs([tender], tender.title, milestones);
      res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="tender-${tender.id.replace(/[^a-zA-Z0-9_-]/g, '_')}.ics"`
      );
      return res.send(ics);
    }

    const scope = query.scope ?? 'pipeline';
    const tenders = getAllTenders({}).filter(t => matchesExportScope(t, scope));
    const tenderIdSet = new Set(tenders.map(t => t.id));
    const milestones = listUpcomingMilestones(365).filter(m => tenderIdSet.has(m.milestone.tender_id));
    const ics = generateTenderIcs(tenders, `Tender Tracker (${scope})`, milestones);
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="tender-tracker-${scope}.ics"`);
    res.send(ics);
  });
}
