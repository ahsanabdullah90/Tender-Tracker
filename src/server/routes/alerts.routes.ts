/** Alerts (docs/10 "Alerts"): list corrigendum / addendum changes, and accept (optionally edited) or reject them. */
import fs from 'fs';
import { Router } from 'express';
import { alertScreenshotPath } from '../domain/paths.js';
import {
  getValidatedBody,
  getValidatedQuery,
  sendError,
  v,
  validateBody,
  validateQuery,
  type InferSchema
} from './routeUtils.js';
import {
  AlertDecisionError,
  acceptAlert,
  countPendingAlerts,
  getAlert,
  getTenderById,
  listAlerts,
  rejectAlert
} from '../db/index.js';
import type { RuntimeContext } from '../runtime/context.js';
import { queueAlertRefresh } from '../runtime/alertRefresh.js';
import { syncMilestonesFromAcceptedAlert } from '../services/bidMilestonesService.js';

const listQuerySchema = v.object({
  status: v.optional(v.oneOf(['pending', 'done', 'all'] as const)),
  tenderId: v.optional(v.string({ trim: true }))
});

const acceptSchema = v.object({
  changes: v.optional(
    v.array(
      v.object({
        field: v.nonEmptyString('Each change needs a field.'),
        value: v.optional(v.string({ trim: true })),
        apply: v.optional(v.boolean())
      }),
      { maxLength: 20 }
    )
  )
});

function sendDecisionError(res: Parameters<typeof sendError>[0], err: unknown): boolean {
  if (!(err instanceof AlertDecisionError)) return false;
  sendError(res, err.status, err.message, err.status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST');
  return true;
}

export function createAlertsRouter(ctx: RuntimeContext): Router {
  const router = Router();

  router.get('/', validateQuery(listQuerySchema), (_req, res) => {
    const query = getValidatedQuery<InferSchema<typeof listQuerySchema>>(res);
    res.json({
      alerts: listAlerts({ status: query.status ?? 'pending', tenderId: query.tenderId || undefined }),
      pendingCount: countPendingAlerts()
    });
  });

  router.get('/:id', (req, res) => {
    const alert = getAlert(req.params.id);
    if (!alert) return sendError(res, 404, 'Alert not found', 'NOT_FOUND');
    res.json(alert);
  });

  router.get('/:id/screenshot', (req, res) => {
    const alert = getAlert(req.params.id);
    const file = alert ? alertScreenshotPath(alert.tender_id, alert.id) : null;
    if (!file || !fs.existsSync(file)) return sendError(res, 404, 'No screenshot for this alert', 'NOT_FOUND');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.type('png').sendFile(file);
  });

  router.post('/:id/accept', validateBody(acceptSchema), (req, res) => {
    const body = getValidatedBody<InferSchema<typeof acceptSchema>>(res, req);
    try {
      const result = acceptAlert(req.params.id, body.changes ?? []);
      syncMilestonesFromAcceptedAlert(result.alert.tender_id, result.alert.changes);
      // A refresh already waiting for this tender covers this alert too.
      if (result.needsDocumentRefresh) queueAlertRefresh(result.alert.tender_id, ctx.scanState);
      res.json({
        success: true,
        alert: result.alert,
        tender: getTenderById(result.alert.tender_id),
        refreshQueued: result.needsDocumentRefresh,
        pendingCount: countPendingAlerts()
      });
    } catch (err) {
      if (!sendDecisionError(res, err)) throw err;
    }
  });

  router.post('/:id/reject', (req, res) => {
    try {
      const alert = rejectAlert(req.params.id);
      res.json({ success: true, alert, tender: getTenderById(alert.tender_id), pendingCount: countPendingAlerts() });
    } catch (err) {
      if (!sendDecisionError(res, err)) throw err;
    }
  });

  return router;
}
