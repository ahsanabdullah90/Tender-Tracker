import { Request, Response, Router } from 'express';
import { asyncHandler, getValidatedBody, sendError, v, validateBody, type InferSchema } from './routeUtils.js';
import { suggestKeywords } from '../services/keywordAssistant.js';
import { isModelEmbeddingAvailable } from '../domain/embeddingService.js';
import { backfillModelEmbeddings } from '../services/embeddingBackfill.js';
import { reportIgnoredError } from '../../shared/errors.js';
import {
  getAllDomainTracks,
  saveDomainTrack,
  deleteDomainTrack,
  reScoreTendersAgainstTracks,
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
  mode: v.oneOf(['words', 'ignore', 'missed', 'starter'] as const),
  name: v.optional(v.string({ trim: true, maxLength: 120 })),
  description: v.optional(v.string({ trim: true, maxLength: 400 })),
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
      if (body.mode === 'starter') {
        if (!body.description || body.description.length < 5) {
          return sendError(
            res,
            400,
            'Describe the tenders you want in a short sentence (at least 5 characters).',
            'VALIDATION_ERROR'
          );
        }
      } else if (!body.name || body.name.length < 1) {
        return sendError(res, 400, 'Domain name is required', 'VALIDATION_ERROR');
      }
      const result = await suggestKeywords({
        mode: body.mode,
        name: body.name || '',
        description: body.description || undefined,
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
    const trimmedName = body.name.trim();
    const conflict = getAllDomainTracks().find(
      t => t.id !== (body.id || undefined) && t.name.trim().toLowerCase() === trimmedName.toLowerCase()
    );
    if (conflict) {
      return sendError(res, 409, `A domain named "${conflict.name}" already exists.`, 'VALIDATION_ERROR');
    }
    const trackId = saveDomainTrack({
      id: body.id || undefined,
      name: trimmedName,
      positive_keywords: body.positive_keywords || [],
      negative_keywords: body.negative_keywords || [],
      is_active: body.is_active ?? 1
    });
    if (isModelEmbeddingAvailable()) {
      void backfillModelEmbeddings(0)
        .then(r => {
          if (r.tracksUpdated > 0) reScoreTendersAgainstTracks();
        })
        .catch(err => reportIgnoredError('TracksRoute', err));
    }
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
