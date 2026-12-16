import type { BackgroundTaskSnapshot } from '../../shared/backgroundTasks.js';
import { getEligibilityQueueCounts, hasTextAiKeyForTool, isAiToolEnabled } from '../db/index.js';
import { getEligibilityRuntimeState } from './eligibilityWorker.js';

/** Tasks-screen card for the automated RFP eligibility and JV gate (Phase 1B). */
export function buildEligibilityTask(title: string, networkOffline: boolean): BackgroundTaskSnapshot {
  const counts = getEligibilityQueueCounts();
  const runtime = getEligibilityRuntimeState();
  const aiReady = isAiToolEnabled('eligibility_check') && hasTextAiKeyForTool('eligibility_check');
  const total = counts.checked + counts.waiting;
  const state = runtime.running
    ? 'running'
    : !aiReady
      ? 'disabled'
      : runtime.lastError
        ? 'error'
        : counts.waiting > 0
          ? 'queued'
          : 'idle';
  return {
    id: 'eligibility_check',
    title,
    subtitle: 'Reads the knockout clauses of high-fit tenders and checks them against your Firm Vault',
    state,
    stateLabel: runtime.running ? 'Checking' : !aiReady ? 'AI off' : counts.waiting > 0 ? 'Queued' : 'Up to date',
    summary: runtime.running
      ? 'Reading RFP eligibility clauses…'
      : !aiReady
        ? 'Connect an AI for RFP reading in Settings & data > AI Tools'
        : `${counts.checked} of ${total} high-fit tenders checked (${counts.eligible} eligible, ${counts.knockout} knockout gap)`,
    cadence: 'Every 2 min (batch of 5)',
    lastRunAt: runtime.lastRunAt,
    error: runtime.lastError,
    progress:
      total > 0
        ? {
            mode: 'determinate',
            current: counts.checked,
            total,
            unit: 'tenders',
            label: `${counts.checked} of ${total} high-fit tenders checked`
          }
        : null,
    metrics: [
      { label: 'Checked', value: String(counts.checked), tone: 'good' },
      { label: 'Eligible', value: String(counts.eligible), tone: counts.eligible > 0 ? 'good' : 'default' },
      { label: 'Knockout gap', value: String(counts.knockout), tone: counts.knockout > 0 ? 'warn' : 'default' },
      { label: 'Waiting', value: String(counts.waiting), tone: counts.waiting > 0 ? 'warn' : 'default' }
    ],
    canRunNow: aiReady && !runtime.running && !networkOffline && counts.waiting > 0,
    runBlockedReason: !aiReady
      ? 'No text AI engine connected for RFP reading'
      : networkOffline
        ? 'Network is offline'
        : runtime.running
          ? 'Eligibility check already running'
          : counts.waiting === 0
            ? 'No high-fit tender is waiting for a check'
            : null
  };
}
