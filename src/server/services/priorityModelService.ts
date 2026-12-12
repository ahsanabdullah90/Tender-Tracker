import {
  getPriorityMlSettings,
  listTriageTrainingData,
  memoizeUntilWrite,
  setPriorityMlEnabled,
  setPriorityMlResetAt
} from '../db/index.js';
import { trainPriorityModel } from '../domain/priorityLearner.js';
import type { PriorityModelStatus } from '../../shared/priorityModel.js';

const cachedModel = memoizeUntilWrite<PriorityModelStatus>(() => {
  const settings = getPriorityMlSettings();
  const decisions = listTriageTrainingData(settings.resetAt);
  return trainPriorityModel(decisions, settings);
});

/**
 * Returns the current learned priority model, automatically retrained whenever SQLite changes
 * (e.g. after any Inbox Track/Pass/Watch decision or settings update).
 */
export function getLearnedPriorityModel(): PriorityModelStatus {
  return cachedModel();
}

export function updatePriorityModelSettings(opts: { enabled?: boolean; reset?: boolean }): PriorityModelStatus {
  if (typeof opts.enabled === 'boolean') {
    setPriorityMlEnabled(opts.enabled);
  }
  if (opts.reset) {
    setPriorityMlResetAt(new Date().toISOString());
  }
  return cachedModel();
}
