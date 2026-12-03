import { Request, Response, Router } from 'express';
import {
  asyncHandler,
  getValidatedBody,
  getValidatedQuery,
  sendError,
  validateBody,
  validateQuery,
  type InferSchema
} from './routeUtils.js';
import { getAlertsDigest, getDigestSettings, getDigestSmtpRuntimeConfig, updateDigestSettings } from '../db/index.js';
import type { RuntimeContext } from '../runtime/context.js';
import { asErrorLike } from '../../shared/errors.js';
import { digestQuerySchema, digestSettingsSchema, digestTestSchema } from './systemSchemas.js';

/** Closing alerts & daily digest routes (Plan B / Upgrade 2.4). */
export function registerDigestRoutes(router: Router, ctx: RuntimeContext): void {
  const handleGetDigest = (_req: Request, res: Response) => {
    const settings = getDigestSettings();
    const query = getValidatedQuery<InferSchema<typeof digestQuerySchema>>(res);
    const summary = getAlertsDigest(query.hours ?? settings.withinHours);
    res.json({ ...summary, settings });
  };

  const handleUpdateDigestSettings = (req: Request, res: Response) => {
    const { enabled, webhookUrl, withinHours, smtp } = getValidatedBody<InferSchema<typeof digestSettingsSchema>>(
      res,
      req
    );
    const updated = updateDigestSettings({
      ...(enabled !== undefined ? { enabled } : {}),
      ...(webhookUrl !== undefined ? { webhookUrl } : {}),
      ...(withinHours !== undefined ? { withinHours } : {}),
      ...(smtp !== undefined ? { smtp } : {})
    });
    res.json({ success: true, settings: updated });
  };

  const handleTestDigest = async (req: Request, res: Response) => {
    const { channel } = getValidatedBody<InferSchema<typeof digestTestSchema>>(res, req);
    const requestedChannel = channel ?? 'all';
    const settings = getDigestSettings();
    const smtpConfig = getDigestSmtpRuntimeConfig();
    const summary = getAlertsDigest(settings.withinHours);
    const ports = ctx.scheduler.getPorts();

    const wantWebhook = requestedChannel === 'all' || requestedChannel === 'webhook';
    const wantEmail = requestedChannel === 'all' || requestedChannel === 'email';
    const hasWebhook = wantWebhook && Boolean(settings.webhookUrl);
    const hasEmail = wantEmail && Boolean(smtpConfig.host) && Boolean(smtpConfig.to);

    if (!hasWebhook && !hasEmail) {
      return sendError(
        res,
        400,
        'Configure a webhook URL and/or SMTP host + recipient emails before sending a test digest.',
        'VALIDATION_ERROR'
      );
    }

    const sentChannels: Array<'webhook' | 'email'> = [];
    const errors: string[] = [];

    if (hasWebhook) {
      try {
        await ports.sendDigestWebhook(settings.webhookUrl, summary);
        sentChannels.push('webhook');
      } catch (errCaught) {
        const err = asErrorLike(errCaught);
        errors.push(`webhook: ${err?.message || 'delivery failed'}`);
      }
    }

    if (hasEmail) {
      try {
        await ports.sendDigestEmail(smtpConfig, summary);
        sentChannels.push('email');
      } catch (errCaught) {
        const err = asErrorLike(errCaught);
        errors.push(`email: ${err?.message || 'delivery failed'}`);
      }
    }

    if (sentChannels.length === 0) {
      return sendError(res, 502, `Test digest delivery failed (${errors.join('; ')})`, 'SERVICE_UNAVAILABLE');
    }

    res.json({
      success: true,
      sentChannels,
      ...(errors.length > 0 ? { warnings: errors } : {}),
      summary
    });
  };

  router.get('/system/digest', validateQuery(digestQuerySchema), handleGetDigest);
  router.post('/system/digest/settings', validateBody(digestSettingsSchema), handleUpdateDigestSettings);
  router.post('/system/digest/test', validateBody(digestTestSchema), asyncHandler(handleTestDigest));
}
