import { Request, Response, Router } from 'express';
import { asyncHandler, getValidatedBody, sendError, v, validateBody, type InferSchema } from './routeUtils.js';
import { suggestKeywords } from '../services/keywordAssistant.js';
import { isModelEmbeddingAvailable } from '../domain/embeddingService.js';
import { backfillModelEmbeddings } from '../services/embeddingBackfill.js';
import { reportIgnoredError } from '../../shared/errors.js';
import {
  getAllDomainTracks,
  applyKeywordChanges,
  reScoreTendersAgainstTracksAsync,
  getKpiStats,
  getUnacknowledgedCorrigenda,
  acknowledgeCorrigendum
} from '../db/index.js';
import {
  keywordGroupFields,
  registerTrackChangeRoutes,
  respondWithKeywordChange,
  toGroupInput
} from './trackChangeRoutes.js';

const createTrackSchema = v.object(keywordGroupFields);

const keywordWord = v.string({ trim: true, maxLength: 120 });
const suggestKeywordsSchema = v.object({
  mode: v.oneOf(['words', 'ignore', 'missed', 'starter'] as const),
  name: v.optional(v.string({ trim: true, maxLength: 120 })),
  description: v.optional(v.string({ trim: true, maxLength: 400 })),
  positive_keywords: v.optional(v.array(keywordWord, { maxLength: 500 })),
  negative_keywords: v.optional(v.array(keywordWord, { maxLength: 500 })),
  track_id: v.optional(v.string({ trim: true, maxLength: 80 }))
});

/** After a keyword change: refresh the groups' model embeddings and re-score if any changed. */
function refreshTrackEmbeddings(): void {
  if (!isModelEmbeddingAvailable()) return;
  void backfillModelEmbeddings(0)
    .then(r => {
      if (r.tracksUpdated > 0) return reScoreTendersAgainstTracksAsync();
    })
    .catch(err => reportIgnoredError('TracksRoute', err));
}

export function createTracksRouter(): Router {
  const router = Router();
  registerTrackChangeRoutes(router, refreshTrackEmbeddings);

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

  router.post('/', validateBody(createTrackSchema), (req, res, next) => {
    const body = getValidatedBody<InferSchema<typeof createTrackSchema>>(res, req);
    void respondWithKeywordChange(
      res,
      async () => {
        const result = await applyKeywordChanges([{ type: 'save', track: toGroupInput(body) }]);
        return { ...result, id: result.ids[0] };
      },
      refreshTrackEmbeddings,
      next
    );
  });

  router.delete('/:id', (req, res, next) => {
    void respondWithKeywordChange(
      res,
      () => applyKeywordChanges([{ type: 'delete', id: req.params.id }]),
      () => undefined,
      next
    );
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
