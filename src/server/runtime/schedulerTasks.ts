import { getPktDateKey } from '../../shared/pktDate.js';
import {
  updatePortalHealth,
  getScanningPortalIds,
  releaseExpiredLeases,
  reconcileStaleTenderDocFetchStatuses,
  pruneAlreadyCachedPendingJobs,
  backfillExistingTenderDocumentJobs,
  getEarlierDeadlineReviewTenders,
  setTenderDeadline,
  clearTenderReviewFlag
} from '../db/index.js';
import {
  getAppSetting,
  setAppSetting,
  getAlertsDigest,
  getDigestSettings,
  getDigestSmtpRuntimeConfig
} from '../db/repositories/systemRepo.js';
import { DigestSummary } from '../../shared/types.js';
import { formatClosingDate } from '../domain/dateParser.js';
import { findSubmissionDeadlines } from '../services/documentFieldExtractor.js';
import { migrateDossierFilenames, purgeSppraTemplateNoticeLinks } from '../services/dossierStore.js';
import type { NetworkMonitor } from '../services/networkMonitor.js';
import { sweepRepublishedDuplicates } from '../services/republishedDuplicates.js';
import { getPortalWatchEvents } from '../services/portalWatch.js';
import { runFitProfileTuneUp } from '../services/fitProfileTuner.js';
import { runTenderFitCheck, type FitChangeNotifier } from '../services/tenderFit.js';
import type { SmtpDeliveryConfig } from '../services/smtpDigest.js';
import { asErrorLike, reportIgnoredError } from '../../shared/errors.js';

/** The digest-delivery subset of the scheduler ports (structurally compatible with `SchedulerPorts`). */
export interface DigestDispatchPorts {
  sendDigestWebhook: (webhookUrl: string, payload: DigestSummary) => Promise<void>;
  sendDigestEmail: (config: SmtpDeliveryConfig, payload: DigestSummary) => Promise<void>;
}

/**
 * Re-runs local deadline parsing on flagged `deadline_moved_earlier` tenders whose stored
 * `extracted_text` already exists (for instance after a dateParser fix) and restores extended
 * deadlines while clearing stale review flags.
 */
export function recheckEarlierDeadlineReviewTenders(): number {
  let resolvedCount = 0;
  const rows = getEarlierDeadlineReviewTenders();
  for (const row of rows) {
    const deadlines = findSubmissionDeadlines(row.extracted_text);
    if (deadlines.length === 0) continue;
    const latestIso = deadlines[deadlines.length - 1];
    const latestMs = new Date(latestIso).getTime();
    const storedMs = row.closing_date ? new Date(row.closing_date).getTime() : NaN;
    if (Number.isFinite(latestMs) && (!Number.isFinite(storedMs) || latestMs > storedMs)) {
      const formatted = formatClosingDate(latestIso);
      const confidence = row.deadline_confidence || (deadlines.length === 1 ? 'high' : 'medium');
      setTenderDeadline(row.id, latestIso, formatted, row.deadline_source || 'corrigendum_doc', confidence);
      clearTenderReviewFlag(row.id);
      resolvedCount++;
    }
  }
  return resolvedCount;
}

/** 0. Reset any portals stuck in 'scanning' state from a previously interrupted process (Bug B3) */
export function resetStuckScanningPortals(): void {
  try {
    const stuckIds = getScanningPortalIds();
    for (const portalId of stuckIds) {
      updatePortalHealth(portalId, {
        status: 'error',
        last_error_message: 'Previous scan was interrupted'
      });
    }
  } catch (err) {
    console.warn('[Tender Tracker Scheduler] Failed to reset stuck scanning portals:', err);
  }
}

/**
 * The fit check, then the weekly line-of-work suggestion, which does nothing until its week is over
 * (MATCH-10). A failed fit check does not hold the suggestion back.
 */
export async function runFitTasks(scanState?: FitChangeNotifier): Promise<void> {
  try {
    await runTenderFitCheck({ scanState });
  } finally {
    await runFitProfileTuneUp();
  }
}

/** 0a. Merge tenders a portal re-published under the same reference; its own guard so a failure blocks no other step (DED-8). */
export function runRepublishedDuplicatesSweep(): void {
  try {
    const removed = sweepRepublishedDuplicates();
    if (removed > 0) console.log(`[Tender Tracker Scheduler] Merged ${removed} re-published duplicate tender(s).`);
  } catch (err) {
    reportIgnoredError('Scheduler', err);
  }
}
export const DOCUMENT_BACKFILL_SWEEP_KEY = 'migration_document_backfill_v1_2026_12';

/** 0b. Recover expired leases, migrate filenames, recheck earlier deadlines, prune cached pending jobs & queue backfill */
export function runDocumentQueueStartupHygiene(): void {
  runRepublishedDuplicatesSweep();
  try {
    const releasedLeases = releaseExpiredLeases();
    const templateLinks = purgeSppraTemplateNoticeLinks();
    if (templateLinks.tenders > 0) {
      console.log(
        `[Tender Tracker Scheduler] Removed SPPRA template links from ${templateLinks.tenders} tender(s): ${templateLinks.jobs} job(s), ${templateLinks.files} wrong file(s) moved to dossiers/.trash/sppra-template-links.`
      );
    }
    const { filesRenamed } = migrateDossierFilenames();
    const reviewedResolved = recheckEarlierDeadlineReviewTenders();
    const pruned = pruneAlreadyCachedPendingJobs();
    const resetToNone: string[] = [];
    const reconciledStatuses = reconcileStaleTenderDocFetchStatuses(resetToNone);
    // The full backfill ran once per install; later boots only re-queue the rows just reset (DA-10).
    const fullBackfillDone = getAppSetting(DOCUMENT_BACKFILL_SWEEP_KEY) === 'done';
    const backfilled = backfillExistingTenderDocumentJobs(undefined, fullBackfillDone ? resetToNone : undefined);
    if (!fullBackfillDone) setAppSetting(DOCUMENT_BACKFILL_SWEEP_KEY, 'done');
    if (
      releasedLeases > 0 ||
      filesRenamed > 0 ||
      reviewedResolved > 0 ||
      pruned > 0 ||
      reconciledStatuses > 0 ||
      backfilled > 0
    ) {
      console.log(
        `[Tender Tracker Scheduler] Document queue hygiene: released ${releasedLeases} expired lease(s), renamed ${filesRenamed} file(s), resolved ${reviewedResolved} corrigendum deadline(s), pruned ${pruned} already-cached job(s), reconciled ${reconciledStatuses} status(es), queued ${backfilled} backfill tender(s).`
      );
    }
  } catch (err) {
    console.warn('[Tender Tracker Scheduler] Document queue startup hygiene note:', err);
  }
}

/**
 * Dispatches opt-in daily digest notifications (webhook and/or SMTP email) once per
 * Pakistan calendar day (Asia/Karachi) when closingSoon <= withinHours or unread corrigenda exist.
 */
export async function dispatchDailyDigest(
  effectivePorts: DigestDispatchPorts,
  networkMonitor: NetworkMonitor,
  nowMs: number
): Promise<{ sent: boolean; reason: string }> {
  const settings = getDigestSettings();
  const smtpConfig = getDigestSmtpRuntimeConfig();
  if (!settings.enabled && !smtpConfig.enabled) {
    return { sent: false, reason: 'disabled' };
  }

  const webhookActive = settings.enabled && Boolean(settings.webhookUrl);
  const smtpActive = smtpConfig.enabled && Boolean(smtpConfig.host) && Boolean(smtpConfig.to);
  if (!webhookActive && !smtpActive) {
    return {
      sent: false,
      reason:
        settings.enabled && !settings.webhookUrl && !smtpConfig.enabled ? 'no_webhook_url' : 'no_channel_configured'
    };
  }

  const net = await networkMonitor.checkHealth();
  if (!networkMonitor.canRunLightTask(net)) {
    return { sent: false, reason: 'offline' };
  }
  const todayPkt = getPktDateKey(nowMs);
  if (settings.lastSentDatePkt === todayPkt) {
    return { sent: false, reason: 'already_sent_today' };
  }

  const summary = getAlertsDigest(settings.withinHours);
  summary.portalWatch = getPortalWatchEvents(nowMs - 86_400_000).map(e => ({
    portal_name: e.portal_name,
    line: e.line
  }));
  if (
    summary.closingSoonCount === 0 &&
    summary.unacknowledgedCorrigendaCount === 0 &&
    summary.portalWatch.length === 0
  ) {
    return { sent: false, reason: 'no_urgent_alerts' };
  }

  let dispatched = 0;
  const errors: Error[] = [];

  if (webhookActive) {
    try {
      await effectivePorts.sendDigestWebhook(settings.webhookUrl, summary);
      dispatched++;
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      errors.push(err instanceof Error ? err : new Error(String(err)));
    }
  }

  if (smtpActive) {
    try {
      await effectivePorts.sendDigestEmail(smtpConfig, summary);
      dispatched++;
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      errors.push(err instanceof Error ? err : new Error(String(err)));
    }
  }

  if (dispatched === 0 && errors.length > 0) {
    throw errors[0];
  }
  if (errors.length > 0) {
    console.warn('[Tender Tracker Scheduler] Partial digest delivery issue:', errors.map(e => e.message).join(' | '));
  }

  setAppSetting('last_digest_sent_at', todayPkt);
  return { sent: true, reason: 'dispatched' };
}
