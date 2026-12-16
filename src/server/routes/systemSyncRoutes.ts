/** OneDrive machine-to-machine snapshot sync routes (Phase 0B). */
import { Request, Response, Router } from 'express';
import { asyncHandler, getValidatedBody, sendError, validateBody, v, type InferSchema } from './routeUtils.js';
import { BackupRestoreError } from '../db/index.js';
import type { RuntimeContext } from '../runtime/context.js';
import {
  SyncPushConflictError,
  getOneDriveSyncStatus,
  pullOneDriveSnapshot,
  pushOneDriveSnapshot,
  updateOneDriveSyncSettings
} from '../services/onedriveSync.js';

const syncSettingsSchema = v.object({
  autoPushOnScan: v.boolean()
});

const syncPullSchema = v.object({
  force: v.optional(v.boolean())
});

export function registerSyncRoutes(router: Router, ctx: RuntimeContext): void {
  router.get('/sync/onedrive/status', (_req: Request, res: Response) => {
    res.json(getOneDriveSyncStatus());
  });

  router.put('/sync/onedrive/settings', validateBody(syncSettingsSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof syncSettingsSchema>>(res, req);
    res.json(updateOneDriveSyncSettings({ autoPushOnScan: body.autoPushOnScan }));
  });

  router.post('/sync/onedrive/push', validateBody(syncPullSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof syncPullSchema>>(res, req);
    try {
      res.json(pushOneDriveSnapshot({ force: body.force === true }));
    } catch (errCaught) {
      if (errCaught instanceof SyncPushConflictError) {
        return res.status(409).json({
          success: false,
          code: 'SYNC_REMOTE_NEWER',
          needsConfirmation: true,
          message: errCaught.message,
          manifest: errCaught.remote,
          status: getOneDriveSyncStatus()
        });
      }
      if (errCaught instanceof BackupRestoreError) {
        return sendError(res, 400, errCaught.message, 'BAD_REQUEST');
      }
      throw errCaught;
    }
  });

  router.post(
    '/sync/onedrive/pull',
    validateBody(syncPullSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const body = getValidatedBody<InferSchema<typeof syncPullSchema>>(res, req);
      try {
        const result = await pullOneDriveSnapshot({ force: body.force === true });
        if (result.needsConfirmation) {
          return res.status(409).json({
            success: false,
            code: 'CONFLICT',
            needsConfirmation: true,
            confirmReason: result.confirmReason,
            message:
              result.confirmReason === 'older_snapshot'
                ? 'This snapshot is older than the last snapshot this PC pushed. Confirm pull to replace local data with older work (a pre-sync safety copy will be saved first).'
                : 'This PC has local changes since the last sync. Confirm pull to replace local data (a pre-sync safety copy will be saved first, and local API keys stay intact).',
            manifest: result.manifest,
            status: result.status
          });
        }
        ctx.scanState.announceDataRestored();
        res.json(result);
      } catch (errCaught) {
        if (errCaught instanceof BackupRestoreError) {
          return sendError(res, 400, errCaught.message, 'BAD_REQUEST');
        }
        throw errCaught;
      }
    })
  );
}
