import { Request, Response, Router } from 'express';
import {
  asyncHandler,
  decodeBase64Payload,
  getValidatedBody,
  getValidatedQuery,
  maskApiKey,
  sendError,
  v,
  validateBody,
  validateQuery,
  type InferSchema,
  type Schema
} from './routeUtils.js';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import {
  BACKUPS_DIR,
  clearAllTenders,
  countTenderEmbeddingsBySpace,
  getAllTenders,
  getTenderById,
  listBackups,
  backupNow,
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
  restoreBackupBundle,
  BackupRestoreError,
  initDatabase,
  getUsdToPkrRate,
  setUsdToPkrRate,
  USD_TO_PKR_RATE_MIN,
  USD_TO_PKR_RATE_MAX,
  getToastAlertSettings,
  updateToastAlertSettings,
  TOAST_MIN_MATCH_SCORE_MIN,
  TOAST_MIN_MATCH_SCORE_MAX,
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
import { isValidEmailAddress, parseEmailRecipients, validateSmtpHost } from '../services/smtpDigest.js';
import { generateTenderIcs } from '../services/calendarExport.js';
import { isInboxTenderStatus } from '../../shared/types.js';
import { asErrorLike, reportIgnoredError } from '../../shared/errors.js';

const exportIcsQuerySchema = v.object({
  tenderId: v.optional(v.string({ trim: true })),
  scope: v.optional(v.oneOf(['pipeline', 'inbox', 'all'] as const))
});

/** Upload restores ride on the 15 MB JSON body limit; larger bundles are restored from data/backups. */
export const RESTORE_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

const restoreUploadSchema = v.object({
  base64Data: v.string({ minLength: 1, maxLength: Math.ceil((RESTORE_UPLOAD_MAX_BYTES * 4) / 3) + 128 })
});

const fxRateSchema = v.object({
  usdToPkrRate: v.nullable(v.number({ coerce: true, min: USD_TO_PKR_RATE_MIN, max: USD_TO_PKR_RATE_MAX }))
});

const toastAlertsSchema = v.object({
  enabled: v.optional(v.boolean()),
  minMatchScore: v.optional(v.number({ integer: true, min: TOAST_MIN_MATCH_SCORE_MIN, max: TOAST_MIN_MATCH_SCORE_MAX }))
});

const clearTendersSchema = v.object({
  unreviewedOnly: v.optional(v.boolean())
});

const exportCsvQuerySchema = v.object({
  track: v.optional(v.string()),
  portal: v.optional(v.string()),
  portalId: v.optional(v.string()),
  status: v.optional(v.string()),
  search: v.optional(v.string()),
  bookmarkedOnly: v.optional(v.queryBoolean()),
  corrigendumOnly: v.optional(v.queryBoolean()),
  unreadOnly: v.optional(v.queryBoolean()),
  watchingOnly: v.optional(v.queryBoolean()),
  scope: v.optional(v.oneOf(['all', 'inbox', 'pipeline'] as const))
});

const ingestBudgetsSchema = v.object({
  upfrontTimeBudgetSec: v.optional(v.number({ integer: true, min: 0, max: 3600 })),
  maxFileMb: v.optional(v.number({ integer: true, min: 1, max: 200 })),
  visionCallsPerScan: v.optional(v.number({ integer: true, min: 0, max: 500 })),
  visionCallsPerDay: v.optional(v.number({ integer: true, min: 0, max: 5000 })),
  aiTextCallsPerDay: v.optional(v.number({ integer: true, min: 0, max: 5000 }))
});

const aiConfigSchema = v.object({
  apiKey: v.nullish(v.string())
});

const textAiConfigSchema = v.object({
  apiKey: v.optional(v.nullish(v.string())),
  baseUrl: v.optional(v.externalHttpUrl({ requiredMessage: 'Base URL must be a valid external http(s) URL' })),
  model: v.optional(v.nonEmptyString('Model name cannot be empty'))
});

const extractFileSchema = v.object(
  {
    base64Data: v.optional(v.nonEmptyString()),
    dataBase64: v.optional(v.nonEmptyString()),
    mimeType: v.optional(v.string({ trim: true }))
  },
  {
    refine: val =>
      !val.base64Data && !val.dataBase64 ? [{ field: 'base64Data', message: 'base64Data is required' }] : null
  }
);

const logFileQuerySchema = v.object({
  download: v.optional(v.queryBoolean())
});

const dryRunQuerySchema = v.object({
  dryRun: v.optional(v.queryBoolean())
});

const dryRunBodySchema = v.object({
  dryRun: v.optional(v.boolean())
});

const retentionSettingsSchema = v.object({
  autoClean: v.optional(v.boolean()),
  graceDays: v.optional(v.number({ integer: true, min: 1, max: 365 })),
  passedDays: v.optional(v.number({ integer: true, min: 1, max: 365 }))
});

const digestQuerySchema = v.object({
  hours: v.optional(v.number({ coerce: true, min: 1, max: 336 }))
});

const optionalWebhookUrlSchema: Schema<string | undefined> = (input, field = 'webhookUrl') => {
  if (input === undefined) return { ok: true, value: undefined };
  if (typeof input !== 'string') {
    return { ok: false, issues: [{ field, message: `${field} must be a string` }] };
  }
  if (!input.trim()) {
    return { ok: true, value: '' };
  }
  return v.externalHttpUrl()(input, field);
};

const optionalSmtpHostSchema: Schema<string | undefined> = (input, field = 'smtp.host') => {
  if (input === undefined) return { ok: true, value: undefined };
  if (typeof input !== 'string') {
    return { ok: false, issues: [{ field, message: `${field} must be a string` }] };
  }
  const trimmed = input.trim();
  if (!trimmed) return { ok: true, value: '' };
  const verdict = validateSmtpHost(trimmed);
  if (!verdict.valid) {
    return { ok: false, issues: [{ field, message: verdict.reason }] };
  }
  return { ok: true, value: trimmed };
};

const optionalEmailSchema: Schema<string | undefined> = (input, field = 'smtp.from') => {
  if (input === undefined) return { ok: true, value: undefined };
  if (typeof input !== 'string') {
    return { ok: false, issues: [{ field, message: `${field} must be a string` }] };
  }
  const trimmed = input.trim();
  if (!trimmed) return { ok: true, value: '' };
  if (!isValidEmailAddress(trimmed)) {
    return { ok: false, issues: [{ field, message: `${field} must be a valid email address` }] };
  }
  return { ok: true, value: trimmed };
};

const optionalRecipientListSchema: Schema<string | undefined> = (input, field = 'smtp.to') => {
  if (input === undefined) return { ok: true, value: undefined };
  if (typeof input !== 'string') {
    return { ok: false, issues: [{ field, message: `${field} must be a string` }] };
  }
  const trimmed = input.trim();
  if (!trimmed) return { ok: true, value: '' };
  const parsed = parseEmailRecipients(trimmed);
  if (parsed.length === 0 || parsed.length > 10) {
    return { ok: false, issues: [{ field, message: `${field} must list 1 to 10 valid email addresses` }] };
  }
  const bad = parsed.find(addr => !isValidEmailAddress(addr));
  if (bad) {
    return { ok: false, issues: [{ field, message: `Invalid recipient email address: ${bad}` }] };
  }
  return { ok: true, value: parsed.join(', ') };
};

const digestSmtpSettingsSchema = v.object({
  enabled: v.optional(v.boolean()),
  host: optionalSmtpHostSchema,
  port: v.optional(v.number({ integer: true, min: 1, max: 65535 })),
  secure: v.optional(v.boolean()),
  user: v.optional(v.string({ trim: true })),
  pass: v.nullish(v.string()),
  clearPassword: v.optional(v.boolean()),
  from: optionalEmailSchema,
  to: optionalRecipientListSchema
});

const digestSettingsSchema = v.object({
  enabled: v.optional(v.boolean()),
  webhookUrl: optionalWebhookUrlSchema,
  withinHours: v.optional(v.number({ min: 1, max: 336 })),
  smtp: v.optional(digestSmtpSettingsSchema)
});

const digestTestSchema = v.object({
  channel: v.optional(v.oneOf(['webhook', 'email', 'all'] as const))
});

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

    if (req.query?.download === '1' || req.query?.download === 'true') {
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

  // 2. Export Tenders to CSV
  router.get('/export/csv', validateQuery(exportCsvQuerySchema), (_req, res) => {
    const query = getValidatedQuery<InferSchema<typeof exportCsvQuerySchema>>(res);
    let tenders = getAllTenders({
      track: query.track,
      portalId: query.portal || query.portalId,
      status: query.status,
      search: query.search,
      bookmarkedOnly: query.bookmarkedOnly,
      corrigendumOnly: query.corrigendumOnly
    });
    if (query.scope === 'inbox') {
      tenders = tenders.filter(t => isInboxTenderStatus(t.pipeline_status));
      if (query.watchingOnly) {
        tenders = tenders.filter(t => t.pipeline_status === 'Watching');
      } else {
        tenders = tenders.filter(t => t.pipeline_status === 'New Opportunity' || query.watchingOnly === undefined);
      }
      if (query.unreadOnly) {
        tenders = tenders.filter(t => t.viewed === 0);
      }
    } else if (query.scope === 'pipeline') {
      tenders = tenders.filter(t => !isInboxTenderStatus(t.pipeline_status) && t.pipeline_status !== 'Passed');
    }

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
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="tender_tracker_tenders_' + new Date().toISOString().slice(0, 10) + '.csv"'
    );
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
      const ics = generateTenderIcs([tender], tender.title);
      res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="tender-${tender.id.replace(/[^a-zA-Z0-9_-]/g, '_')}.ics"`
      );
      return res.send(ics);
    }

    const scope = query.scope ?? 'pipeline';
    let tenders = getAllTenders({});
    if (scope === 'pipeline') {
      tenders = tenders.filter(t => t.pipeline_status !== 'New Opportunity' && t.pipeline_status !== 'Passed');
    } else if (scope === 'inbox') {
      tenders = tenders.filter(t => isInboxTenderStatus(t.pipeline_status));
    }
    const ics = generateTenderIcs(tenders, `Tender Tracker (${scope})`);
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="tender-tracker-${scope}.ics"`);
    res.send(ics);
  });

  // 3. Backups & Storage
  router.get('/backups', (_req, res) => res.json(listBackups()));

  router.get('/backups/:filename/download', (req: Request, res: Response) => {
    const { filename } = req.params;
    if (!filename || filename.includes('..') || /[\\/:]/.test(filename) || !/\.(?:db|zip)$/i.test(filename)) {
      return sendError(res, 400, 'Invalid backup filename', 'BAD_REQUEST');
    }
    const backupsRoot = path.resolve(BACKUPS_DIR);
    const targetPath = path.resolve(backupsRoot, filename);
    if (!targetPath.startsWith(backupsRoot + path.sep)) {
      return sendError(res, 400, 'Invalid backup path', 'BAD_REQUEST');
    }
    try {
      if (!fs.statSync(targetPath).isFile()) {
        return sendError(res, 404, 'Backup file not found', 'NOT_FOUND');
      }
    } catch {
      return sendError(res, 404, 'Backup file not found', 'NOT_FOUND');
    }
    res.download(targetPath, path.basename(targetPath));
  });

  router.post(
    '/backups',
    asyncHandler(async (_req, res) => {
      const backup = await backupNow();
      if (!backup) return sendError(res, 500, 'Backup failed', 'INTERNAL_ERROR');
      res.json(backup);
    })
  );

  // 3-bis. One-click restore from a verified *_bundle.zip (Upgrade 4.1)
  const runRestore = async (res: Response, name: string, bundlePath?: string) => {
    try {
      const result = await restoreBackupBundle(name, {
        ...(bundlePath ? { bundlePath } : {}),
        postRestore: () => {
          initDatabase();
        }
      });
      res.json({ success: true, ...result });
    } catch (errCaught) {
      if (errCaught instanceof BackupRestoreError) {
        return sendError(res, 400, errCaught.message, 'BAD_REQUEST');
      }
      throw errCaught;
    }
  };

  router.post(
    '/backups/:filename/restore',
    asyncHandler(async (req: Request, res: Response) => {
      const { filename } = req.params;
      if (!filename || filename.includes('..') || /[\\/:\0]/.test(filename) || !/\.zip$/i.test(filename)) {
        return sendError(res, 400, 'Restore needs a .zip backup bundle name', 'BAD_REQUEST');
      }
      const backupsRoot = path.resolve(BACKUPS_DIR);
      const targetPath = path.resolve(backupsRoot, filename);
      if (!targetPath.startsWith(backupsRoot + path.sep)) {
        return sendError(res, 400, 'Invalid backup path', 'BAD_REQUEST');
      }
      let isFile = false;
      try {
        isFile = fs.statSync(targetPath).isFile();
      } catch {
        /* missing file → 404 below */
      }
      if (!isFile) return sendError(res, 404, 'Backup file not found', 'NOT_FOUND');
      await runRestore(res, filename);
    })
  );

  router.post(
    '/backups/restore-upload',
    validateBody(restoreUploadSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const { base64Data } = getValidatedBody<InferSchema<typeof restoreUploadSchema>>(res, req);
      const buffer = decodeBase64Payload(base64Data);
      if (buffer.length === 0) return sendError(res, 400, 'Uploaded bundle is empty', 'BAD_REQUEST');
      if (buffer.length > RESTORE_UPLOAD_MAX_BYTES) {
        return sendError(res, 400, 'Uploaded bundle is too large; copy it into data/backups instead', 'BAD_REQUEST');
      }
      const uploadName = `tender_tracker_upload_${Date.now()}_bundle.zip`;
      const uploadPath = path.resolve(BACKUPS_DIR, uploadName);
      fs.writeFileSync(uploadPath, buffer);
      await runRestore(res, uploadName, uploadPath);
    })
  );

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
