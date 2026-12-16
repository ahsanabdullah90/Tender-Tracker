import { Request, Response, Router } from 'express';
import { getVaultImportJobState, startVaultImportJob, cancelVaultImportJob } from '../runtime/vaultImportJob.js';
import { recordBackgroundActivity } from '../runtime/backgroundTasksService.js';
import { previewVaultFolder, VaultImportError } from '../services/vaultBulkImport.js';
import { asyncHandler, getValidatedBody, sendError, v, validateBody, type InferSchema } from './routeUtils.js';

const importFolderSchema = v.object({
  folderPath: v.optional(v.string({ trim: true })),
  companyId: v.optional(v.string({ trim: true }))
});

function sendImportError(res: Response, err: unknown): boolean {
  if (!(err instanceof VaultImportError)) return false;
  if (err.status === 409) {
    res.status(409).json({ success: false, code: 'IMPORT_RUNNING', message: err.message });
  } else {
    sendError(res, err.status, err.message, err.status === 404 ? 'NOT_FOUND' : 'VALIDATION_ERROR');
  }
  return true;
}

/** Firm Vault folder import (F-8): check the folder first, run in the background, stop on request. */
export function registerVaultImportRoutes(router: Router): void {
  router.post('/import-folder/preview', validateBody(importFolderSchema), (req: Request, res: Response) => {
    const body = getValidatedBody<InferSchema<typeof importFolderSchema>>(res, req);
    try {
      res.json({ success: true, ...previewVaultFolder(body) });
    } catch (err) {
      if (!sendImportError(res, err)) throw err;
    }
  });

  router.post(
    '/import-folder',
    validateBody(importFolderSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const body = getValidatedBody<InferSchema<typeof importFolderSchema>>(res, req);
      try {
        const job = startVaultImportJob(body, outcome =>
          recordBackgroundActivity('vault_import', outcome.level, outcome.message)
        );
        recordBackgroundActivity('vault_import', 'info', `Firm Vault import started from ${job.folderPath}`);
        res.status(202).json({ success: true, job });
      } catch (err) {
        if (!sendImportError(res, err)) throw err;
      }
    })
  );

  router.get('/import-folder/status', (_req: Request, res: Response) => {
    res.json(getVaultImportJobState());
  });

  router.post('/import-folder/cancel', (_req: Request, res: Response) => {
    res.json({ success: true, cancelled: cancelVaultImportJob(), job: getVaultImportJobState() });
  });
}
