import { getOffsiteStatus } from '../services/backupOffsite.js';
import { getLastVacuumAt } from '../runtime/backupMaintenance.js';
import { Request, Response, Router } from 'express';
import {
  asyncHandler,
  getValidatedBody,
  getValidatedQuery,
  sendError,
  validateBody,
  validateQuery,
  v,
  type InferSchema
} from './routeUtils.js';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import {
  clearAllTenders,
  countTenderEmbeddingsBySpace,
  getAiUsageSummary,
  getStorageStats,
  pruneDossiersForPassed,
  setAppSetting,
  getTextAiToolModels,
  getAlertsDigest,
  listFailedDocumentJobs,
  retryDocumentJob,
  dismissFailedDocumentJob,
  getUsdToPkrRate,
  setUsdToPkrRate,
  getToastAlertSettings,
  updateToastAlertSettings,
  DOSSIERS_DIR
} from '../db/index.js';
import { getDefaultRuntimeContext, type RuntimeContext } from '../runtime/context.js';
import { getLearnedPriorityModel, updatePriorityModelSettings } from '../services/priorityModelService.js';

const updatePriorityModelSchema = v.object({
  enabled: v.optional(v.boolean()),
  reset: v.optional(v.boolean())
});
import { getEmbeddingEngineStatus } from '../domain/embeddingService.js';
import { listSessionLogs, readSessionLog, getCurrentSessionFilename } from '../services/logger.js';
import { getRetentionStatus, runRetentionCycle } from '../services/retention.js';
import { reconcileDossiers } from '../services/dossierStore.js';
import { getIngestBudgetSettings, updateIngestBudgetSettings } from '../services/ingestBudget.js';
import { reportIgnoredError } from '../../shared/errors.js';
import {
  clearTendersSchema,
  dryRunBodySchema,
  dryRunQuerySchema,
  ingestBudgetsSchema,
  logFileQuerySchema,
  retentionSettingsSchema,
  fxRateSchema,
  toastAlertsSchema,
  schedulePowerSchema
} from './systemSchemas.js';
import {
  getSchedulePowerSettings,
  saveSchedulePowerSettings,
  syncAutoStartWindowsTask
} from '../runtime/autoShutdown.js';
import { buildAiConnectionsSummary, buildVisionStatus, registerAiRoutes } from './systemAiRoutes.js';
import { buildFitStatus, registerFitSettingsRoutes } from './tenderFitRoutes.js';
import { registerExportRoutes } from './systemExportRoutes.js';
import { registerBackupRoutes } from './systemBackupRoutes.js';
import { registerDigestRoutes } from './systemDigestRoutes.js';
import { registerSupportRoutes } from './systemSupportRoutes.js';
import { registerBackgroundTasksRoutes } from './systemTasksRoutes.js';
import { registerSyncRoutes } from './systemSyncRoutes.js';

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

  router.get(
    '/storage',
    asyncHandler(async (_req, res) => {
      res.json({
        ...(await getStorageStats()),
        // One entry per AI connection (masked keys only) and which connection each AI feature uses.
        ai_connections: buildAiConnectionsSummary(),
        ai_tool_models: getTextAiToolModels(),
        ai_fit: buildFitStatus(),
        priority_model: getLearnedPriorityModel(),
        ...buildVisionStatus(),
        session_logs: listSessionLogs(),
        failed_doc_jobs: listFailedDocumentJobs(50),
        // Weekly OneDrive backup copy and monthly VACUUM, shown in the Backups panel.
        backup_status: { offsite: getOffsiteStatus(), lastVacuumAt: getLastVacuumAt() },
        retention: getRetentionStatus(),
        ingest_budgets: getIngestBudgetSettings(),
        ai_usage: getAiUsageSummary(30),
        usd_to_pkr_rate: getUsdToPkrRate(),
        toast_alerts: getToastAlertSettings(),
        digest: {
          summary: getAlertsDigest(48)
        }
      });
    })
  );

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

  // 4. Google AI Studio (Gemini API) & Multi-Model Text/Vision AI Routes
  registerAiRoutes(router);
  registerFitSettingsRoutes(router, ctx.scanState);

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

  // 8. Proactive 48h Closing Alerts (tray toast notifications)
  registerDigestRoutes(router);
  registerSupportRoutes(router);

  // 8b. Background Tasks Progress Dashboard
  registerBackgroundTasksRoutes(router, ctx);

  // 8c. OneDrive Machine-to-Machine Snapshot Sync (Phase 0B)
  registerSyncRoutes(router, ctx);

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

  // 11. Learned Priority Weights (ML)
  router.get('/system/priority-model', (_req, res) => {
    res.json(getLearnedPriorityModel());
  });

  router.put('/system/priority-model', validateBody(updatePriorityModelSchema), (req, res) => {
    const body = getValidatedBody<InferSchema<typeof updatePriorityModelSchema>>(res, req);
    res.json(updatePriorityModelSettings(body));
  });

  // 12. General: Machine-local Auto Start & Auto Close schedule (R-3b / G-22)
  router.get('/system/schedule-power', (_req: Request, res: Response) => {
    res.json(getSchedulePowerSettings());
  });

  router.put('/system/schedule-power', validateBody(schedulePowerSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof schedulePowerSchema>>(res, req);
    const before = getSchedulePowerSettings();
    const updated = saveSchedulePowerSettings({
      ...(body.autoStartEnabled !== undefined ? { autoStartEnabled: body.autoStartEnabled } : {}),
      ...(body.autoStartTime !== undefined ? { autoStartTime: body.autoStartTime } : {}),
      ...(body.autoCloseEnabled !== undefined ? { autoCloseEnabled: body.autoCloseEnabled } : {}),
      ...(body.autoCloseTime !== undefined ? { autoCloseTime: body.autoCloseTime } : {})
    });

    const startSettingChanged =
      before.autoStartEnabled !== updated.autoStartEnabled ||
      (updated.autoStartEnabled && before.autoStartTime !== updated.autoStartTime);

    const taskSync = startSettingChanged
      ? syncAutoStartWindowsTask(updated.autoStartEnabled, updated.autoStartTime)
      : { attempted: false, ok: true };

    res.json({
      success: true,
      ...updated,
      taskSync
    });
  });

  return router;
}
