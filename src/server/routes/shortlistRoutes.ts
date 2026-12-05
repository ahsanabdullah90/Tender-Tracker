import { Router } from 'express';
import { getGroqConfig, setAppSetting } from '../db/index.js';
import { getShortlistStatus, runInboxShortlist } from '../services/shortlistService.js';
import { asyncHandler, getValidatedBody, maskApiKey, v, validateBody, type InferSchema } from './routeUtils.js';

const runShortlistSchema = v.object({
  mode: v.optional(v.oneOf(['auto', 'local', 'ai'] as const)),
  limit: v.optional(v.number({ integer: true, min: 1, max: 100 })),
  onlyUnscored: v.optional(v.boolean())
});

const groqConfigSchema = v.object({
  apiKey: v.optional(v.nullish(v.string())),
  model: v.optional(v.nonEmptyString('Groq model cannot be empty'))
});

/** Inbox shortlisting & Groq free-tier configuration endpoints. */
export function registerShortlistRoutes(router: Router): void {
  router.get('/shortlist/status', (_req, res) => {
    res.json(getShortlistStatus());
  });

  router.post(
    '/shortlist/run',
    validateBody(runShortlistSchema),
    asyncHandler(async (req, res) => {
      const body = getValidatedBody<InferSchema<typeof runShortlistSchema>>(res, req);
      const report = await runInboxShortlist({
        mode: body.mode ?? 'auto',
        limit: body.limit ?? 60,
        onlyUnscored: body.onlyUnscored ?? false
      });
      res.json({ success: true, report, status: getShortlistStatus() });
    })
  );

  router.post('/ai/groq-config', validateBody(groqConfigSchema), (req, res) => {
    const { apiKey, model } = getValidatedBody<InferSchema<typeof groqConfigSchema>>(res, req);
    if (apiKey !== undefined) {
      setAppSetting('groq_api_key', typeof apiKey === 'string' ? apiKey : null);
    }
    if (model !== undefined) {
      setAppSetting('groq_model', model);
    }
    const cfg = getGroqConfig();
    res.json({
      success: true,
      configured: Boolean(cfg.apiKey),
      maskedKey: maskApiKey(cfg.apiKey),
      model: cfg.model,
      message: cfg.apiKey ? `Groq (${cfg.model}) saved.` : 'Groq API key cleared.'
    });
  });
}
