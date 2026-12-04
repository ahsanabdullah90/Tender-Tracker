/** OneDrive bid folder endpoints of the tenders router (settings, sync now, per-bid status, make, link, open). */
import { Router } from 'express';
import { asyncHandler, getValidatedBody, sendError, v, validateBody, type InferSchema } from './routeUtils.js';
import { getTenderById } from '../db/index.js';
import { asErrorLike } from '../../shared/errors.js';
import { BidFolderSync, defaultBidFolderSync, saveBidFolderSettings } from '../services/bidFolderSync.js';

const settingsSchema = v.object({
  enabled: v.optional(v.boolean()),
  root: v.optional(v.string({ trim: true })),
  inboxSubfolder: v.optional(v.string({ trim: true }))
});

const linkSchema = v.object({
  path: v.nonEmptyString('path is required'),
  copyDocuments: v.optional(v.boolean())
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
      const body = getValidatedBody<InferSchema<typeof settingsSchema>>(res, req);
      if (body.inboxSubfolder !== undefined && /[\\/:*?"<>|]|^\.\.?$/.test(body.inboxSubfolder)) {
        return sendError(res, 400, 'inboxSubfolder must be a single folder name', 'VALIDATION_ERROR');
      }
      saveBidFolderSettings(body);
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
    if (!getTenderById(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    res.json(sync.getStatus(req.params.id));
  });

  router.post(
    '/:id/bid-folder',
    asyncHandler(async (req, res) => {
      if (!getTenderById(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
      res.json(await sync.makeFolder(req.params.id));
    })
  );

  router.post(
    '/:id/bid-folder/link',
    validateBody(linkSchema),
    asyncHandler(async (req, res) => {
      if (!getTenderById(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
      const { path, copyDocuments } = getValidatedBody<InferSchema<typeof linkSchema>>(res, req);
      try {
        res.json(await sync.linkExistingFolder(req.params.id, path, { copyDocuments }));
      } catch (errCaught) {
        return sendError(res, 400, asErrorLike(errCaught).message, 'VALIDATION_ERROR');
      }
    })
  );

  router.post('/:id/bid-folder/open', (req, res) => {
    if (!getTenderById(req.params.id)) return sendError(res, 404, 'Tender not found', 'NOT_FOUND');
    if (!sync.openFolder(req.params.id)) return sendError(res, 404, 'This bid has no OneDrive folder', 'NOT_FOUND');
    res.json({ success: true });
  });
}
