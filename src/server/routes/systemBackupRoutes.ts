/** Backup listing, download, on-demand backup and one-click bundle restore endpoints of the system router. */
import { Request, Response, Router } from 'express';
import path from 'path';
import fs from 'fs';
import {
  asyncHandler,
  decodeBase64Payload,
  getValidatedBody,
  sendError,
  validateBody,
  type InferSchema
} from './routeUtils.js';
import {
  BACKUPS_DIR,
  BackupRestoreError,
  backupNow,
  initDatabase,
  listBackups,
  restoreBackupBundle
} from '../db/index.js';
import { RESTORE_UPLOAD_MAX_BYTES, restoreUploadSchema } from './systemSchemas.js';
import type { RuntimeContext } from '../runtime/context.js';
import { defaultBidFolderSync } from '../services/bidFolderSync.js';

export function registerBackupRoutes(router: Router, ctx: RuntimeContext): void {
  // 3. Backups & Storage
  router.get('/backups', (_req, res) => res.json(listBackups()));

  router.get('/backups/:filename/download', (req: Request, res: Response) => {
    const { filename } = req.params;
    if (!filename || filename.includes('..') || /[\\/:]/.test(filename) || !/\.(?:db|zip)$/i.test(filename)) {
      return sendError(res, 400, 'Invalid backup filename', 'BAD_REQUEST');
    }
    const backupsRoot = path.resolve(BACKUPS_DIR);
    const targetPath = path.resolve(backupsRoot, filename);
    if (!targetPath.startsWith(backupsRoot + path.sep)) {
      return sendError(res, 400, 'Invalid backup path', 'BAD_REQUEST');
    }
    try {
      if (!fs.statSync(targetPath).isFile()) {
        return sendError(res, 404, 'Backup file not found', 'NOT_FOUND');
      }
    } catch {
      return sendError(res, 404, 'Backup file not found', 'NOT_FOUND');
    }
    res.download(targetPath, path.basename(targetPath));
  });

  router.post(
    '/backups',
    asyncHandler(async (_req, res) => {
      const backup = await backupNow();
      if (!backup) return sendError(res, 500, 'Backup failed', 'INTERNAL_ERROR');
      res.json(backup);
    })
  );

  // 3-bis. One-click restore from a verified *_bundle.zip (Upgrade 4.1)
  const runRestore = async (res: Response, name: string, bundlePath?: string) => {
    try {
      const result = await restoreBackupBundle(name, {
        ...(bundlePath ? { bundlePath } : {}),
        postRestore: () => {
          initDatabase();
        }
      });
      // The restored bids may be older than the OneDrive folders: the next folder sweep changes nothing.
      defaultBidFolderSync.skipNextSweep();
      // Other open tabs (and the desktop window) still show the old data: tell them to reload.
      ctx.scanState.announceDataRestored();
      res.json({ success: true, ...result });
    } catch (errCaught) {
      if (errCaught instanceof BackupRestoreError) {
        return sendError(res, 400, errCaught.message, 'BAD_REQUEST');
      }
      throw errCaught;
    }
  };

  router.post(
    '/backups/:filename/restore',
    asyncHandler(async (req: Request, res: Response) => {
      const { filename } = req.params;
      if (!filename || filename.includes('..') || /[\\/:\0]/.test(filename) || !/\.zip$/i.test(filename)) {
        return sendError(res, 400, 'Restore needs a .zip backup bundle name', 'BAD_REQUEST');
      }
      const backupsRoot = path.resolve(BACKUPS_DIR);
      const targetPath = path.resolve(backupsRoot, filename);
      if (!targetPath.startsWith(backupsRoot + path.sep)) {
        return sendError(res, 400, 'Invalid backup path', 'BAD_REQUEST');
      }
      let isFile = false;
      try {
        isFile = fs.statSync(targetPath).isFile();
      } catch {
        /* missing file → 404 below */
      }
      if (!isFile) return sendError(res, 404, 'Backup file not found', 'NOT_FOUND');
      await runRestore(res, filename);
    })
  );

  router.post(
    '/backups/restore-upload',
    validateBody(restoreUploadSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const { base64Data } = getValidatedBody<InferSchema<typeof restoreUploadSchema>>(res, req);
      const buffer = decodeBase64Payload(base64Data);
      if (buffer.length === 0) return sendError(res, 400, 'Uploaded bundle is empty', 'BAD_REQUEST');
      if (buffer.length > RESTORE_UPLOAD_MAX_BYTES) {
        return sendError(res, 400, 'Uploaded bundle is too large; copy it into data/backups instead', 'BAD_REQUEST');
      }
      const uploadName = `tender_tracker_upload_${Date.now()}_bundle.zip`;
      const uploadPath = path.resolve(BACKUPS_DIR, uploadName);
      fs.writeFileSync(uploadPath, buffer);
      await runRestore(res, uploadName, uploadPath);
    })
  );
}
