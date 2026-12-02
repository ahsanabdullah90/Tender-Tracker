import { Request, Response, Router } from 'express';
import {
  asyncHandler,
  decodeBase64Payload,
  getValidatedBody,
  getValidatedQuery,
  maskApiKey,
  sendError,
  validateBody,
  validateQuery,
  type InferSchema
} from './routeUtils.js';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import {
  clearAllTenders,
  countTenderEmbeddingsBySpace,
  getStorageStats,
  pruneDossiersForPassed,
  getGeminiApiKey,
  getDeepSeekConfig,
  setAppSetting,
  getAlertsDigest,
  getDigestSettings,
  getDigestSmtpRuntimeConfig,
  listFailedDocumentJobs,
  retryDocumentJob,
  dismissFailedDocumentJob,
  updateDigestSettings,
  getUsdToPkrRate,
  setUsdToPkrRate,
  getToastAlertSettings,
  updateToastAlertSettings,
  DOSSIERS_DIR
} from '../db/index.js';
import { getDefaultRuntimeContext, type RuntimeContext } from '../runtime/context.js';
import { CANDIDATE_MODELS, extractTenderFromImage } from '../services/ocrService.js';
import { isAnthropicVisionAvailable, isAnthropicVisionConfigured } from '../services/textAiClient.js';
import { getEmbeddingEngineStatus } from '../domain/embeddingService.js';
import { listSessionLogs, readSessionLog, getCurrentSessionFilename } from '../services/logger.js';
import { getRetentionStatus, runRetentionCycle } from '../services/retention.js';
import { reconcileDossiers } from '../services/dossierStore.js';
import { getIngestBudgetSettings, updateIngestBudgetSettings } from '../services/ingestBudget.js';
import { asErrorLike, reportIgnoredError } from '../../shared/errors.js';
import {
  aiConfigSchema,
  clearTendersSchema,
  digestQuerySchema,
  digestSettingsSchema,
  digestTestSchema,
  dryRunBodySchema,
  dryRunQuerySchema,
  extractFileSchema,
  ingestBudgetsSchema,
  logFileQuerySchema,
  retentionSettingsSchema,
  fxRateSchema,
  toastAlertsSchema,
  textAiConfigSchema
} from './systemSchemas.js';
import { registerExportRoutes } from './systemExportRoutes.js';
import { registerBackupRoutes } from './systemBackupRoutes.js';

export { RESTORE_UPLOAD_MAX_BYTES } from './systemSchemas.js';

/** Dossier extensions safe to render inline from the console origin (no script-capable formats). */
const INLINE_DOSSIER_EXTENSIONS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.txt']);

export function setShutdownHandler(handler: (() => void) | null): void {
  getDefaultRuntimeContext().setShutdownHandler(handler);
}

function tokensMatch(expected: string, provided: string): boolean {
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export function createSystemRouter(ctx: RuntimeContext = getDefaultRuntimeContext()): Router {
  const router = Router();

  // 0. Dossier Static File Serving with Path-Traversal Guard
  router.get('/dossiers/:tenderId/:filename', (req, res) => {
    const { tenderId, filename } = req.params;
    const dossiersRoot = path.resolve(DOSSIERS_DIR);

    if (
      !tenderId ||
      !filename ||
      tenderId === '.' ||
      tenderId === '..' ||
      filename === '.' ||
      filename === '..' ||
      tenderId.includes('\0') ||
      filename.includes('\0') ||
      tenderId.includes(':') ||
      filename.includes(':') ||
      path.basename(filename) !== filename ||
      path.basename(tenderId) !== tenderId
    ) {
      return res.status(400).send('Invalid dossier path');
    }

    const tenderDir = path.resolve(dossiersRoot, tenderId);
    const filePath = path.resolve(tenderDir, filename);

    if (!tenderDir.startsWith(dossiersRoot + path.sep) || !filePath.startsWith(tenderDir + path.sep)) {
      return res.status(400).send('Invalid dossier path');
    }

    let isFile = false;
    try {
      isFile = fs.existsSync(filePath) && fs.statSync(filePath).isFile();
    } catch {
      isFile = false;
    }
    if (!isFile) {
      return res.status(404).send('Dossier file not found on disk');
    }

    // SEC-9: dossier files come from third-party portals but are served from the console's own
    // origin. Never let the browser sniff them into script, and render inline only types that cannot
    // carry script (PDF, raster images, plain text); anything else (HTML, SVG, XML, Office) downloads.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const forceDownload = req.query?.download === '1' || req.query?.download === 'true';
    if (forceDownload || !INLINE_DOSSIER_EXTENSIONS.has(path.extname(filename).toLowerCase())) {
      return res.download(filePath, filename);
    }

    res.sendFile(filePath);
  });

  // 1. Tenders Wipe / Clear
  router.post('/tenders/clear', validateBody(clearTendersSchema), (req, res) => {
    const body = getValidatedBody<InferSchema<typeof clearTendersSchema>>(res, req);
    const unreviewedOnly = body.unreviewedOnly === true;
    clearAllTenders(unreviewedOnly);
    res.json({
      success: true,
      message: unreviewedOnly
        ? 'Unreviewed opportunities cleared. Active bid pursuits and bookmarks preserved.'
        : 'All tenders wiped. Database is now 100% clean.'
    });
  });

  registerExportRoutes(router);

  // 3. Backups & Storage
  registerBackupRoutes(router, ctx);

  router.get('/storage', (_req, res) => {
    const key = getGeminiApiKey();
    const maskedKey = maskApiKey(key);
    const deepSeek = getDeepSeekConfig();
    const digestSettings = getDigestSettings();
    res.json({
      ...getStorageStats(),
      ai_configured: Boolean(key),
      ai_masked_key: maskedKey,
      text_ai_configured: Boolean(deepSeek.apiKey),
      text_ai_masked_key: maskApiKey(deepSeek.apiKey),
      text_ai_base_url: deepSeek.baseUrl,
      text_ai_model: deepSeek.model,
      session_logs: listSessionLogs(),
      failed_doc_jobs: listFailedDocumentJobs(50),
      retention: getRetentionStatus(),
      ingest_budgets: getIngestBudgetSettings(),
      usd_to_pkr_rate: getUsdToPkrRate(),
      toast_alerts: getToastAlertSettings(),
      // Upgrade 5.3: Claude Vision stands in when Gemini is unconfigured or cooling down
      claude_vision: { configured: isAnthropicVisionConfigured(), available: isAnthropicVisionAvailable() },
      digest: {
        settings: digestSettings,
        summary: getAlertsDigest(digestSettings.withinHours)
      }
    });
  });

  router.post('/dossiers/prune-passed', (_req, res) => res.json(pruneDossiersForPassed()));

  // 3d. Windows tray toast alerts (Upgrade 4.3)
  router.get('/system/toast-alerts', (_req: Request, res: Response) => {
    res.json(getToastAlertSettings());
  });
  router.post('/system/toast-alerts', validateBody(toastAlertsSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof toastAlertsSchema>>(res, req);
    res.json({
      success: true,
      settings: updateToastAlertSettings({
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.minMatchScore !== undefined ? { minMatchScore: body.minMatchScore } : {})
      })
    });
  });

  // 3c. Bid value FX rate (Upgrade 4.2)
  router.get('/system/fx-rate', (_req: Request, res: Response) => {
    res.json({ usdToPkrRate: getUsdToPkrRate() });
  });
  router.post('/system/fx-rate', validateBody(fxRateSchema), (req: Request, res: Response) => {
    const { usdToPkrRate } = getValidatedBody<InferSchema<typeof fxRateSchema>>(res, req);
    res.json({ success: true, usdToPkrRate: setUsdToPkrRate(usdToPkrRate ?? null) });
  });

  // 3a. Failed Document Queue Inspector & Retry (Upgrade 3.5)
  router.get('/system/ingest-jobs/failed', (_req: Request, res: Response) => {
    const jobs = listFailedDocumentJobs(50);
    res.json({ jobs, totalFailed: jobs.length });
  });

  router.post('/system/ingest-jobs/:jobId/retry', (req: Request, res: Response) => {
    const result = retryDocumentJob(req.params.jobId);
    if (!result.retried) {
      return sendError(res, 404, 'Failed document job not found', 'NOT_FOUND');
    }
    void ctx.drainDocumentQueue({ maxBatches: 1, batchSize: 3 }).catch(() => {});
    res.json({ success: true, tenderId: result.tenderId });
  });

  router.delete('/system/ingest-jobs/:jobId', (req: Request, res: Response) => {
    const result = dismissFailedDocumentJob(req.params.jobId);
    if (!result.dismissed) {
      return sendError(res, 404, 'Failed document job not found', 'NOT_FOUND');
    }
    res.json({ success: true, tenderId: result.tenderId });
  });

  // 3b. Ingest & Vision Budgets Configuration
  const handleGetIngestBudgets = (_req: Request, res: Response) => {
    res.json(getIngestBudgetSettings());
  };

  const handleUpdateIngestBudgets = (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof ingestBudgetsSchema>>(res, req);
    const updated = updateIngestBudgetSettings(body);
    res.json({ success: true, budgets: updated });
  };

  router.get('/system/ingest-budgets', handleGetIngestBudgets);
  router.post('/system/ingest-budgets', validateBody(ingestBudgetsSchema), handleUpdateIngestBudgets);

  // 4. Google AI Studio (Gemini API) & Text AI (DeepSeek) Configuration & Extraction Routes
  router.get('/ai/status', (_req, res) => {
    const key = getGeminiApiKey();
    const maskedKey = maskApiKey(key);
    const deepSeek = getDeepSeekConfig();
    res.json({
      configured: Boolean(key),
      maskedKey,
      model: 'Gemini Flash (Multi-Model Failover)',
      candidateModels: CANDIDATE_MODELS,
      textEngine: {
        configured: Boolean(deepSeek.apiKey),
        maskedKey: maskApiKey(deepSeek.apiKey),
        baseUrl: deepSeek.baseUrl,
        model: deepSeek.model
      }
    });
  });

  router.post('/ai/text-config', validateBody(textAiConfigSchema), (req, res) => {
    const { apiKey, baseUrl, model } = getValidatedBody<InferSchema<typeof textAiConfigSchema>>(res, req);
    if (apiKey !== undefined) {
      setAppSetting('deepseek_api_key', typeof apiKey === 'string' ? apiKey : null);
    }
    if (baseUrl !== undefined) {
      setAppSetting('deepseek_base_url', baseUrl);
    }
    if (model !== undefined) {
      setAppSetting('deepseek_model', model);
    }
    const cfg = getDeepSeekConfig();
    res.json({
      success: true,
      configured: Boolean(cfg.apiKey),
      maskedKey: maskApiKey(cfg.apiKey),
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      message: cfg.apiKey ? `Text AI Engine (${cfg.model}) saved.` : 'Text AI Engine API key cleared.'
    });
  });

  router.post('/ai/config', validateBody(aiConfigSchema), (req, res) => {
    const { apiKey } = getValidatedBody<InferSchema<typeof aiConfigSchema>>(res, req);
    setAppSetting('gemini_api_key', typeof apiKey === 'string' ? apiKey : null);
    const key = getGeminiApiKey();
    const maskedKey = maskApiKey(key);
    res.json({
      success: true,
      configured: Boolean(key),
      maskedKey,
      message: key ? 'Google AI Studio API key saved.' : 'Google AI Studio API key cleared.'
    });
  });

  router.post(
    '/ai/extract-file',
    validateBody(extractFileSchema),
    asyncHandler(async (req, res) => {
      const { base64Data, dataBase64, mimeType } = getValidatedBody<InferSchema<typeof extractFileSchema>>(res, req);
      const rawBase64 = base64Data || dataBase64!;
      if (!getGeminiApiKey() && !isAnthropicVisionConfigured()) {
        return sendError(
          res,
          400,
          'Google AI Studio API key is not configured (nor an Anthropic Claude Text AI engine for Vision). Add it in Sources & Keywords > Data.',
          'BAD_REQUEST'
        );
      }
      const buffer = decodeBase64Payload(rawBase64);
      const extracted = await extractTenderFromImage(buffer, mimeType || 'image/jpeg');
      if (!extracted) {
        return sendError(
          res,
          422,
          'Could not extract structured tender information from this file.',
          'UNPROCESSABLE_ENTITY'
        );
      }
      res.json({ success: true, extracted });
    })
  );

  // 5. Local Hybrid Embedding Engine Status
  router.get('/system/embedding-status', (_req, res) => {
    const engineStatus = getEmbeddingEngineStatus();
    let counts = { totalTenders: 0, indexedTenders: 0, modelIndexedTenders: 0 };
    try {
      counts = countTenderEmbeddingsBySpace();
    } catch (err) {
      reportIgnoredError('SystemRoutes', err);
    }

    res.json({
      ...engineStatus,
      ...counts
    });
  });

  // 6. Session Execution Logs (Strict Last 3 Retained)
  const handleListLogs = (_req: Request, res: Response) => {
    res.json({
      currentSession: getCurrentSessionFilename(),
      sessions: listSessionLogs()
    });
  };

  const handleGetLogFile = (req: Request, res: Response) => {
    const { filename } = req.params;
    const content = readSessionLog(filename);
    if (content === null) {
      return sendError(res, 404, 'Session log file not found or invalid filename', 'NOT_FOUND');
    }

    const query = getValidatedQuery<InferSchema<typeof logFileQuerySchema>>(res);
    if (query.download) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.send(content);
    }

    res.json({ filename, content });
  };

  router.get('/system/logs', handleListLogs);
  router.get('/system/logs/:filename', validateQuery(logFileQuerySchema), handleGetLogFile);

  // 7. Automated Retention & Dossier Reconciliation
  const handleGetRetention = (_req: Request, res: Response) => {
    res.json(getRetentionStatus());
  };

  const handleRunRetention = (req: Request, res: Response) => {
    const query = getValidatedQuery<InferSchema<typeof dryRunQuerySchema>>(res);
    const body = getValidatedBody<InferSchema<typeof dryRunBodySchema>>(res, req);
    const dryRun = Boolean(query.dryRun ?? body.dryRun);
    const report = runRetentionCycle({ dryRun, forceAll: true });
    res.json(report);
  };

  const handleUpdateRetentionSettings = (req: Request, res: Response) => {
    const { autoClean, graceDays, passedDays } = getValidatedBody<InferSchema<typeof retentionSettingsSchema>>(
      res,
      req
    );
    if (autoClean !== undefined) setAppSetting('retention_auto_clean', String(autoClean));
    if (graceDays !== undefined) setAppSetting('retention_grace_days', String(graceDays));
    if (passedDays !== undefined) setAppSetting('retention_passed_days', String(passedDays));
    res.json({ success: true, status: getRetentionStatus() });
  };

  const handleReconcileDossiers = (req: Request, res: Response) => {
    const query = getValidatedQuery<InferSchema<typeof dryRunQuerySchema>>(res);
    const body = getValidatedBody<InferSchema<typeof dryRunBodySchema>>(res, req);
    const dryRun = Boolean(query.dryRun ?? body.dryRun);
    const result = reconcileDossiers({ dryRun, graceMinutes: 60 });
    res.json(result);
  };

  router.get('/system/retention', handleGetRetention);
  router.post(
    '/system/retention/run',
    validateQuery(dryRunQuerySchema),
    validateBody(dryRunBodySchema),
    handleRunRetention
  );
  router.post('/system/retention/settings', validateBody(retentionSettingsSchema), handleUpdateRetentionSettings);
  router.post(
    '/system/dossiers/reconcile',
    validateQuery(dryRunQuerySchema),
    validateBody(dryRunBodySchema),
    handleReconcileDossiers
  );

  // 8. Proactive 48h Closing Alerts & Daily Digest (Plan B)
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

  // 9. Token-Guarded Graceful Shutdown (for standalone desktop tray host)
  router.post('/system/shutdown', (req, res) => {
    const expectedToken = (process.env.TENDER_SHUTDOWN_TOKEN || '').trim();
    if (!expectedToken) {
      return sendError(res, 403, 'Shutdown endpoint is disabled.', 'FORBIDDEN');
    }

    const provided = (req.get('x-shutdown-token') || '').trim();
    if (!provided || !tokensMatch(expectedToken, provided)) {
      return sendError(res, 403, 'Invalid shutdown token.', 'FORBIDDEN');
    }

    const handler = ctx.getShutdownHandler();
    if (!handler) {
      return sendError(res, 503, 'Shutdown handler is not registered.', 'SERVICE_UNAVAILABLE');
    }

    res.setHeader('Connection', 'close');
    res.status(200).json({ success: true, message: 'Shutting down cleanly...' });
    setTimeout(() => handler(), 50);
  });

  // 10. Network Connectivity Health Diagnostics
  router.get(
    '/system/network',
    asyncHandler(async (_req, res) => {
      res.json(await ctx.networkMonitor.checkHealth());
    })
  );

  router.post(
    '/system/network/check',
    asyncHandler(async (_req, res) => {
      res.json(await ctx.networkMonitor.checkHealth({ force: true }));
    })
  );

  return router;
}

export const systemRouter = createSystemRouter();
