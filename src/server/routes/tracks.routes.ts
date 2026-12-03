import { Request, Response, Router } from 'express';
import { asyncHandler, getValidatedBody, sendError, v, validateBody, type InferSchema } from './routeUtils.js';
import { suggestKeywords } from '../services/keywordAssistant.js';
import {
  getAllDomainTracks,
  saveDomainTrack,
  deleteDomainTrack,
  getKpiStats,
  getUnacknowledgedCorrigenda,
  acknowledgeCorrigendum
} from '../db/index.js';

const createTrackSchema = v.object({
  id: v.optional(v.string({ trim: true })),
  name: v.nonEmptyString('Track name is required'),
  positive_keywords: v.optional(v.array(v.string({ trim: true }))),
  negative_keywords: v.optional(v.array(v.string({ trim: true }))),
  is_active: v.optional(v.number({ integer: true, min: 0, max: 1 }))
});

const keywordWord = v.string({ trim: true, maxLength: 120 });
const suggestKeywordsSchema = v.object({
  mode: v.oneOf(['words', 'ignore'] as const),
  name: v.string({ trim: true, minLength: 1, maxLength: 120, requiredMessage: 'Domain name is required' }),
  positive_keywords: v.optional(v.array(keywordWord, { maxLength: 500 })),
  negative_keywords: v.optional(v.array(keywordWord, { maxLength: 500 })),
  track_id: v.optional(v.string({ trim: true, maxLength: 80 }))
});

export function createTracksRouter(): Router {
  const router = Router();

  // AI keyword suggestions (Gemini Flash-Lite). Always 200 with a `status`; the operator approves each word.
  router.post(
    '/suggest',
    validateBody(suggestKeywordsSchema),
    asyncHandler(async (req, res) => {
      const body = getValidatedBody<InferSchema<typeof suggestKeywordsSchema>>(res, req);
      const result = await suggestKeywords({
        mode: body.mode,
        name: body.name,
        positive: (body.positive_keywords || []).filter(Boolean),
        negative: (body.negative_keywords || []).filter(Boolean),
        trackId: body.track_id || undefined
      });
      res.json({ success: true, ...result });
    })
  );

  router.get('/', (_req, res) => {
    const tracks = getAllDomainTracks();
    res.json(tracks);
  });

  router.post('/', validateBody(createTrackSchema), (req, res) => {
    const body = getValidatedBody<InferSchema<typeof createTrackSchema>>(res, req);
    const trackId = saveDomainTrack({
      id: body.id || undefined,
      name: body.name,
      positive_keywords: body.positive_keywords || [],
      negative_keywords: body.negative_keywords || [],
      is_active: body.is_active ?? 1
    });
    res.json({ success: true, id: trackId });
  });

  router.delete('/:id', (req, res) => {
    deleteDomainTrack(req.params.id);
    res.json({ success: true });
  });

  return router;
}

export const tracksRouter = createTracksRouter();

export const kpisRouter = Router();
kpisRouter.get('/', (_req, res) => {
  const stats = getKpiStats();
  res.json(stats);
});

export const corrigendaRouter = Router();
corrigendaRouter.get('/', (_req, res) => {
  const corrigenda = getUnacknowledgedCorrigenda();
  res.json(corrigenda);
});

const handleAckCorrigendum = (req: Request, res: Response) => {
  const ok = acknowledgeCorrigendum(req.params.id);
  if (!ok) {
    return sendError(res, 404, 'Corrigendum not found', 'NOT_FOUND');
  }
  res.json({ success: true });
};
corrigendaRouter.post('/:id/acknowledge', handleAckCorrigendum);
