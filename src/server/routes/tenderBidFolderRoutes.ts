/** OneDrive bid folder endpoints of the tenders router (settings, sync now, per-bid status, make, link, candidates, open). */
import { Router } from 'express';
import { asyncHandler, getValidatedBody, sendError, v, validateBody, type InferSchema } from './routeUtils.js';
import { tenderExists } from '../db/index.js';
import { asErrorLike } from '../../shared/errors.js';
import * as bidFolderFs from '../services/bidFolderFs.js';
import { getBidFolderSettings, oneDriveRoot } from '../services/bidFolderSettings.js';
import { BidFolderSync, defaultBidFolderSync, saveBidFolderSettings } from '../services/bidFolderSync.js';
import { getOneDriveSyncStatus } from '../services/onedriveSync.js';

const settingsSchema = v.object({
  enabled: v.optional(v.boolean()),
  root: v.optional(v.string({ trim: true })),
  /** Turn the folders on although another PC's last OneDrive snapshot says they run there (F-9). */
  confirmOtherPc: v.optional(v.boolean())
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
      const { confirmOtherPc, ...update } = getValidatedBody<InferSchema<typeof settingsSchema>>(res, req);
      // F-9: bid folder sync is two-way, so it runs on one PC only; ask before a second PC turns it on
      const otherPc = update.enabled === true && !confirmOtherPc ? getOneDriveSyncStatus().bidFoldersOnOtherPc : null;
      if (otherPc) {
        return res.status(409).json({
          success: false,
          code: 'BID_FOLDERS_ON_OTHER_PC',
          message: `OneDrive bid folders already run on ${otherPc} (its last OneDrive snapshot says so). Two PCs moving the same folders can undo each other. Turn them off there first, or confirm to run them here.`,
          hostname: otherPc
        });
      }
      saveBidFolderSettings(update);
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

  router.post(
    '/bid-folders/browse',
    asyncHandler(async (_req, res) => {
      const { root } = getBidFolderSettings();
      const initialPath = root && bidFolderFs.isDirectory(root) ? root : oneDriveRoot() || undefined;
      res.json(await bidFolderFs.pickFolderInDialog({ title: 'Select Opportunities folder', initialPath }));
    })
  );

  router.post('/bid-folders/open-root', (_req, res) => {
    const { root } = getBidFolderSettings();
    if (!root || !bidFolderFs.isDirectory(root)) {
      return sendError(res, 404, 'Opportunities folder not found on disk.', 'NOT_FOUND');
    }
    bidFolderFs.openInExplorer(root);
    res.json({ success: true, path: root });
  });

  router.post('/bid-folders/create-stage-folders', (_req, res) => {
    const { root } = getBidFolderSettings();
    if (!root || !bidFolderFs.isDirectory(root)) {
      return sendError(res, 404, 'Opportunities folder not found on disk.', 'NOT_FOUND');
    }
    const created = bidFolderFs.createMissingStageFolders(root);
    res.json({ created, ...sync.summary() });
  });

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
