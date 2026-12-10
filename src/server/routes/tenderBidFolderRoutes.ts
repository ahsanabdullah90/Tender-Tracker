/** OneDrive bid folder endpoints of the tenders router (settings, sync now, per-bid status, make, link, candidates, open). */
import { Router } from 'express';
import { asyncHandler, getValidatedBody, sendError, v, validateBody, type InferSchema } from './routeUtils.js';
import { tenderExists } from '../db/index.js';
import { asErrorLike } from '../../shared/errors.js';
import { BidFolderSync, defaultBidFolderSync, saveBidFolderSettings } from '../services/bidFolderSync.js';

const settingsSchema = v.object({
  enabled: v.optional(v.boolean()),
  root: v.optional(v.string({ trim: true }))
});

const linkSchema = v.object({
  path: v.nonEmptyString('path is required'),
  copyDocuments: v.optional(v.boolean()),
  replaceCurrent: v.optional(v.boolean())
});

/** Registers the bid-folder routes. Call before the router's `/:id` routes so `/bid-folders` is not read as an id. */
export function registerBidFolderRoutes(router: Router, sync: BidFolderSync = defaultBidFolderSync): void {
  router.get('/bid-folders', (_req, res) => {
    res.json(sync.summary());
  });

  router.put(
    '/bid-folders/settings',
    validateBody(settingsSchema),
    asyncHandler(async (req, res) => {
      saveBidFolderSettings(getValidatedBody<InferSchema<typeof settingsSchema>>(res, req));
      const summary = sync.summary();
      if (summary.settings.enabled) void sync.sweep();
      res.json(summary);
    })
  );

  router.post(
    '/bid-folders/sync',
    asyncHandler(async (_req, res) => {
      const result = await sync.sweep();
      res.json({ ...result, ...sync.summary() });
    })
  );

  router.get('/:id/bid-folder', (req, res) => {
    if (!tenderExists(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json(sync.getStatus(req.params.id));
  });

  router.post(
    '/:id/bid-folder',
    asyncHandler(async (req, res) => {
      if (!tenderExists(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
      res.json(await sync.makeFolder(req.params.id));
    })
  );

  router.post(
    '/:id/bid-folder/link',
    validateBody(linkSchema),
    asyncHandler(async (req, res) => {
      if (!tenderExists(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
      const { path, copyDocuments, replaceCurrent } = getValidatedBody<InferSchema<typeof linkSchema>>(res, req);
      try {
        res.json(await sync.linkExistingFolder(req.params.id, path, { copyDocuments, replaceCurrent }));
      } catch (errCaught) {
        return sendError(res, 400, asErrorLike(errCaught).message, 'VALIDATION_ERROR');
      }
    })
  );

  router.get('/:id/bid-folder/candidates', (req, res) => {
    if (!tenderExists(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json({ folders: sync.candidateFolders(req.params.id) });
  });

  router.post('/:id/bid-folder/open', (req, res) => {
    if (!tenderExists(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    if (!sync.openFolder(req.params.id)) return sendError(res, 404, 'This bid has no OneDrive folder', 'NOT_FOUND');
    res.json({ success: true });
  });
}
