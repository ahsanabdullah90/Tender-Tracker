/** AI configuration, model listing/probing, and file extraction endpoints of the system router. */
import { Router } from 'express';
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
import {
  getAiConnectionConfig,
  getAiDailySpendCapUsd,
  getAiProcessingWindowConfig,
  getAiUsageSummary,
  getTextAiToolModels,
  isAiOffPeakBatchOnly,
  isAutoPrepareOnTrackEnabled,
  isWithinDeepSeekOffPeakUtc,
  resolveTextAiConfigForTool,
  setAiConnection,
  setTextAiToolModels
} from '../db/index.js';
import { getNextAiWindowOpenLabel, isAiProcessingWindowOpen } from '../../shared/aiSchedule.js';
import {
  AI_PROVIDER_IDS,
  AI_PROVIDER_LABELS,
  breaksClaudeOnlyRule,
  isValidAiToolId,
  type AiConnectionsMap,
  type AiProviderId
} from '../../shared/aiTools.js';
import { extractTenderFromImage } from '../services/ocrService.js';
import { buildFitSpendReport } from '../services/fitSpendReport.js';
import {
  hasAnyVisionEngineConfigured,
  isAnthropicVisionAvailable,
  isAnthropicVisionConfigured,
  isOpenAiVisionAvailable,
  isOpenAiVisionConfigured
} from '../services/visionAiClient.js';
import { getAiConnectionStatus, listAiModels, testAiConnection } from '../services/aiConnectionTest.js';
import {
  aiConnectionSchema,
  aiToolModelsSchema,
  aiUsageQuerySchema,
  extractFileSchema,
  listAiModelsSchema,
  testAiModelSchema
} from './systemSchemas.js';

/** Status of every AI connection with masked keys only (`GET /api/storage` → `ai_connections`). */
export function buildAiConnectionsSummary(): AiConnectionsMap {
  const entries = AI_PROVIDER_IDS.map(provider => {
    const cfg = getAiConnectionConfig(provider);
    return [
      provider,
      {
        provider,
        configured: Boolean(cfg.apiKey),
        maskedKey: maskApiKey(cfg.apiKey),
        keySource: cfg.keySource,
        model: cfg.model,
        baseUrl: cfg.baseUrl,
        ...(provider === 'claude' ? { workspaceId: cfg.workspaceId ?? '' } : {}),
        status: getAiConnectionStatus(provider)
      }
    ] as const;
  });
  return Object.fromEntries(entries) as AiConnectionsMap;
}

/** Scanned-document OCR readiness per engine (`GET /api/storage` and `GET /api/ai/status`). */
export function buildVisionStatus() {
  return {
    claude_vision: { configured: isAnthropicVisionConfigured(), available: isAnthropicVisionAvailable() },
    openai_vision: {
      configured: isOpenAiVisionConfigured(),
      available: isOpenAiVisionAvailable(),
      model: resolveTextAiConfigForTool('vision_ocr').model
    }
  };
}

function connectionSavedMessage(
  provider: AiProviderId,
  apiKey: string | null | undefined,
  configured: boolean
): string {
  const label = AI_PROVIDER_LABELS[provider];
  if (apiKey === undefined) return `${label} settings saved.`;
  if (apiKey) return `${label} connected.`;
  return configured ? `${label} key removed; the key from .env is still used.` : `${label} disconnected.`;
}

export function registerAiRoutes(router: Router): void {
  router.get('/ai/status', (_req, res) => {
    res.json({ connections: buildAiConnectionsSummary(), toolModels: getTextAiToolModels(), ...buildVisionStatus() });
  });

  router.post('/ai/connection', validateBody(aiConnectionSchema), (req, res) => {
    const { provider, apiKey, model, baseUrl, workspaceId } = getValidatedBody<InferSchema<typeof aiConnectionSchema>>(
      res,
      req
    );
    if (provider === 'openai_compat' && apiKey && !(baseUrl ?? getAiConnectionConfig(provider).baseUrl)) {
      return sendError(res, 400, 'Enter the base URL of the OpenAI-compatible service.', 'BAD_REQUEST');
    }
    if (provider === 'claude' && workspaceId && !/^wrkspc_[A-Za-z0-9]+$/.test(workspaceId)) {
      return sendError(
        res,
        400,
        'A workspace ID looks like wrkspc_… (from Claude Console > Settings > Workspaces).',
        'BAD_REQUEST'
      );
    }
    const cfg = setAiConnection(provider, {
      apiKey,
      model,
      ...(provider === 'openai_compat' ? { baseUrl } : {}),
      ...(provider === 'claude' ? { workspaceId } : {})
    });
    const connection = buildAiConnectionsSummary()[provider];
    res.json({
      success: true,
      connection,
      message: connectionSavedMessage(provider, apiKey, Boolean(cfg.apiKey))
    });
  });

  router.post('/ai/tool-models', validateBody(aiToolModelsSchema), (req, res) => {
    const { toolModels } = getValidatedBody<InferSchema<typeof aiToolModelsSchema>>(res, req);
    const blocked = Object.entries(toolModels ?? {}).find(([id, route]) =>
      breaksClaudeOnlyRule(isValidAiToolId(id) ? id : undefined, route)
    );
    if (blocked) {
      return sendError(
        res,
        400,
        "Proposal Studio, gap analysis and the Firm Vault features handle your firm's private documents, so they can only use Claude.",
        'BAD_REQUEST'
      );
    }
    setTextAiToolModels(toolModels ?? null);
    res.json({ success: true, toolModels: getTextAiToolModels(), message: 'Feature choices saved.' });
  });

  // Each profile's fit-check spend today with a warning over $1 a day; it only reports and never stops a check (P-4a).
  router.get('/ai/fit-spend', (_req, res) => {
    res.json(buildFitSpendReport());
  });

  router.get('/ai/usage', validateQuery(aiUsageQuerySchema), (_req, res) => {
    const { days } = getValidatedQuery<InferSchema<typeof aiUsageQuerySchema>>(res);
    const summary = getAiUsageSummary(days ?? 30);
    const windowConfig = getAiProcessingWindowConfig();
    res.json({
      ...summary,
      dailySpendCapUsd: getAiDailySpendCapUsd(),
      offPeakBatchOnly: isAiOffPeakBatchOnly(),
      autoPrepareOnTrack: isAutoPrepareOnTrackEnabled(),
      isOffPeakNow: isWithinDeepSeekOffPeakUtc(),
      processingWindowMode: windowConfig.mode,
      processingWindows: windowConfig.windows,
      isProcessingWindowOpen: isAiProcessingWindowOpen(windowConfig),
      nextProcessingWindowLabel: getNextAiWindowOpenLabel(windowConfig)
    });
  });

  router.post(
    '/ai/models',
    validateBody(listAiModelsSchema),
    asyncHandler(async (req, res) => {
      const { provider, baseUrl } = getValidatedBody<InferSchema<typeof listAiModelsSchema>>(res, req);
      const result = await listAiModels(provider ?? 'openai_compat', baseUrl);
      if (!result.ok) {
        return sendError(res, 400, result.error, 'BAD_REQUEST');
      }
      res.json({ success: true, baseUrl: result.baseUrl, models: result.models });
    })
  );

  router.post(
    '/ai/test',
    validateBody(testAiModelSchema),
    asyncHandler(async (req, res) => {
      const body = getValidatedBody<InferSchema<typeof testAiModelSchema>>(res, req);
      const result = await testAiConnection(body);
      res.json({ success: result.ok, ...result });
    })
  );

  router.post(
    '/ai/extract-file',
    validateBody(extractFileSchema),
    asyncHandler(async (req, res) => {
      const { base64Data, dataBase64, mimeType } = getValidatedBody<InferSchema<typeof extractFileSchema>>(res, req);
      const rawBase64 = base64Data || dataBase64!;
      if (!hasAnyVisionEngineConfigured()) {
        return sendError(
          res,
          400,
          'No AI connection can read scanned files yet. Connect Google Gemini, Anthropic Claude or a vision model in Settings & data > AI Tools.',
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
}
