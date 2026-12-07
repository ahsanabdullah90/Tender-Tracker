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
  getAiDailySpendCapUsd,
  getAiProcessingWindowConfig,
  getAiUsageSummary,
  getAnthropicConfig,
  getDeepSeekConfig,
  getGeminiApiKey,
  getTextAiFallbackModel,
  getTextAiToolModels,
  isAiOffPeakBatchOnly,
  isAutoPrepareOnTrackEnabled,
  isWithinDeepSeekOffPeakUtc,
  resolveTextAiConfigForTool,
  setAnthropicConfig,
  setAppSetting,
  setTextAiFallbackModel,
  setTextAiToolModels
} from '../db/index.js';
import { getNextAiWindowOpenLabel, isAiProcessingWindowOpen } from '../../shared/aiSchedule.js';
import { CANDIDATE_MODELS, extractTenderFromImage } from '../services/ocrService.js';
import {
  hasAnyVisionEngineConfigured,
  isAnthropicVisionAvailable,
  isAnthropicVisionConfigured,
  isOpenAiVisionAvailable,
  isOpenAiVisionConfigured,
  listTextAiModels,
  testAiModel
} from '../services/textAiClient.js';
import {
  aiConfigSchema,
  aiUsageQuerySchema,
  anthropicConfigSchema,
  extractFileSchema,
  listAiModelsSchema,
  testAiModelSchema,
  textAiConfigSchema
} from './systemSchemas.js';

export function registerAiRoutes(router: Router): void {
  router.get('/ai/status', (_req, res) => {
    const key = getGeminiApiKey();
    const maskedKey = maskApiKey(key);
    const deepSeek = getDeepSeekConfig();
    const visionCfg = resolveTextAiConfigForTool('vision_ocr');
    const claude = getAnthropicConfig();
    res.json({
      configured: Boolean(key),
      maskedKey,
      model: 'Gemini Flash (Multi-Model Failover)',
      candidateModels: CANDIDATE_MODELS,
      textEngine: {
        configured: Boolean(deepSeek.apiKey),
        maskedKey: maskApiKey(deepSeek.apiKey),
        baseUrl: deepSeek.baseUrl,
        model: deepSeek.model,
        fallbackModel: getTextAiFallbackModel(),
        toolModels: getTextAiToolModels()
      },
      anthropic: {
        configured: Boolean(claude.apiKey),
        maskedKey: maskApiKey(claude.apiKey),
        model: claude.model,
        keySource: claude.keySource
      },
      vision: {
        geminiConfigured: Boolean(key),
        claudeConfigured: isAnthropicVisionConfigured(),
        claudeAvailable: isAnthropicVisionAvailable(),
        openaiConfigured: isOpenAiVisionConfigured(),
        openaiAvailable: isOpenAiVisionAvailable(),
        activeModel: visionCfg.model
      }
    });
  });

  router.post('/ai/text-config', validateBody(textAiConfigSchema), (req, res) => {
    const { apiKey, baseUrl, model, fallbackModel, toolModels } = getValidatedBody<
      InferSchema<typeof textAiConfigSchema>
    >(res, req);
    if (apiKey !== undefined) {
      setAppSetting('deepseek_api_key', typeof apiKey === 'string' ? apiKey : null);
    }
    if (baseUrl !== undefined) {
      setAppSetting('deepseek_base_url', baseUrl);
    }
    if (model !== undefined) {
      setAppSetting('deepseek_model', model);
    }
    if (fallbackModel !== undefined) {
      setTextAiFallbackModel(fallbackModel ?? null);
    }
    if (toolModels !== undefined) {
      setTextAiToolModels(toolModels ?? null);
    }
    const cfg = getDeepSeekConfig();
    res.json({
      success: true,
      configured: Boolean(cfg.apiKey),
      maskedKey: maskApiKey(cfg.apiKey),
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      fallbackModel: getTextAiFallbackModel(),
      toolModels: getTextAiToolModels(),
      message: cfg.apiKey ? `Text AI Engine (${cfg.model}) saved.` : 'Text AI Engine API key cleared.'
    });
  });

  router.post('/ai/anthropic-config', validateBody(anthropicConfigSchema), (req, res) => {
    const { apiKey, model } = getValidatedBody<InferSchema<typeof anthropicConfigSchema>>(res, req);
    const cfg = setAnthropicConfig({ apiKey, model });
    res.json({
      success: true,
      configured: Boolean(cfg.apiKey),
      maskedKey: maskApiKey(cfg.apiKey),
      model: cfg.model,
      keySource: cfg.keySource,
      message:
        apiKey === undefined
          ? `Claude model set to ${cfg.model}.`
          : apiKey
            ? `Anthropic Claude key saved (${cfg.model}).`
            : cfg.keySource === 'text_ai'
              ? 'Anthropic Claude key removed; Claude still uses the Text AI engine key.'
              : cfg.keySource === 'env'
                ? 'Anthropic Claude key removed; Claude still uses ANTHROPIC_API_KEY from .env.'
                : 'Anthropic Claude key removed.'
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
      const { baseUrl } = getValidatedBody<InferSchema<typeof listAiModelsSchema>>(res, req);
      const result = await listTextAiModels(baseUrl);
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
      const result = await testAiModel(body);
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
          'Google AI Studio API key is not configured (nor a Vision-capable Text AI engine). Add one in Settings & data > AI & quotas.',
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
