import { Router } from 'express';
import {
  CANCELLABLE_BACKGROUND_TASK_IDS,
  RUNNABLE_BACKGROUND_TASK_IDS,
  type CancellableBackgroundTaskId,
  type RunnableBackgroundTaskId
} from '../../shared/backgroundTasks.js';
import {
  cancelBackgroundTask,
  getBackgroundTasksSnapshot,
  triggerBackgroundTask
} from '../runtime/backgroundTasksService.js';
import type { RuntimeContext } from '../runtime/context.js';
import { asyncHandler, sendError } from './routeUtils.js';

const RUNNABLE_SET = new Set<string>(RUNNABLE_BACKGROUND_TASK_IDS);

const CANCELLABLE_SET = new Set<string>(CANCELLABLE_BACKGROUND_TASK_IDS);

function isCancellableTaskId(value: string): value is CancellableBackgroundTaskId {
  return CANCELLABLE_SET.has(value);
}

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

  router.post('/system/tasks/:taskId/cancel', (req, res) => {
    const taskId = String(req.params.taskId || '');
    if (!isCancellableTaskId(taskId)) {
      return sendError(res, 400, `Background task cannot be cancelled: ${taskId}`, 'VALIDATION_ERROR');
    }
    res.json({ success: true, ...cancelBackgroundTask(taskId, ctx) });
  });
}
