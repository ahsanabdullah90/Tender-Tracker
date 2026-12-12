import { Router } from 'express';
import { RUNNABLE_BACKGROUND_TASK_IDS, type RunnableBackgroundTaskId } from '../../shared/backgroundTasks.js';
import { getBackgroundTasksSnapshot, triggerBackgroundTask } from '../runtime/backgroundTasksService.js';
import type { RuntimeContext } from '../runtime/context.js';
import { asyncHandler, sendError } from './routeUtils.js';

const RUNNABLE_SET = new Set<string>(RUNNABLE_BACKGROUND_TASK_IDS);

function isRunnableTaskId(value: string): value is RunnableBackgroundTaskId {
  return RUNNABLE_SET.has(value);
}

/** Registers background tasks dashboard snapshot and manual trigger endpoints. */
export function registerBackgroundTasksRoutes(router: Router, ctx: RuntimeContext): void {
  router.get('/system/tasks', (_req, res) => {
    res.json(getBackgroundTasksSnapshot(ctx));
  });

  router.post(
    '/system/tasks/:taskId/run',
    asyncHandler(async (req, res) => {
      const taskId = String(req.params.taskId || '');
      if (!isRunnableTaskId(taskId)) {
        return sendError(res, 400, `Unknown or non-runnable background task: ${taskId}`, 'VALIDATION_ERROR');
      }
      const result = await triggerBackgroundTask(taskId, ctx);
      res.json({ success: true, ...result });
    })
  );
}
