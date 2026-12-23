/**
 * Storage of the AI tender fit check (docs/13 MATCH-10): which tenders and filtered-out listings still
 * need a score, saving verdicts, the Review list, the line-of-work text and the month's spend.
 */
import { db, safeJsonParse } from '../connection.js';
import {
  DEFAULT_FIT_PROFILE,
  FIT_PROFILE_MAX_CHARS,
  type FitDisagreementKind,
  type FitDisagreementSummary,
  type FitEngineState,
  type FitRunSummary
} from '../../../shared/tenderFit.js';
import { summarizeFitDisagreements, type EvaluatedFitDecision } from '../../domain/fitDisagreements.js';
import { isOperationalPassReason } from '../../../shared/triageTypes.js';
import { isAiProcessingWindowOpen, type AiProcessingWindowConfig } from '../../../shared/aiSchedule.js';
import { DEEPSEEK_V4_DEFAULT_MODEL, describeAiModel, type AiProviderId } from '../../../shared/aiTools.js';
import { getPktDateKey } from '../../../shared/pktDate.js';
import type { FitListing, FitVerdict } from '../../domain/tenderFit.js';
import { OPERATOR_ENGAGED_SQL } from '../../domain/tenderRemoval.js';
import type { CountRow } from '../rowTypes.js';
import { getAppSetting, getProfileSetting, setAppSetting, setProfileSetting } from './appSettingsRepo.js';
import { resolveTextAiConfigForTool } from './aiConfigRepo.js';
import { restoreFilteredTender } from './filteredRestoreRepo.js';

const FIT_PROFILE_SETTING = 'ai_fit_profile';
const FIT_LAST_RUN_SETTING = 'ai_fit_last_run';
const FIT_SUGGESTION_SETTING = 'ai_fit_profile_suggestion';

/** An undated filtered-out listing is only worth scoring while a portal still shows it. */
const UNDATED_LISTING_SEEN_DAYS = 14;

const OPEN_SQL = `(closing_date IS NULL OR julianday(closing_date) IS NULL OR julianday(closing_date) >= julianday('now'))`;

const AWAITING_TENDERS_SQL = `FROM tenders_ps AS tenders
  WHERE COALESCE(ingestion_status, 'ready') = 'ready' AND pipeline_status = 'New Opportunity'
    AND fit_checked_at IS NULL AND portal_id != 'manual' AND slimmed_at IS NULL AND ${OPEN_SQL}`;

/**
 * Listings the operator deleted are never scored, and so never brought back. Nor are M&R and
 * low-value listings (MATCH-12): the operator ruled them out, so no AI is spent on them.
 */
const AWAITING_LISTINGS_SQL = `FROM filtered_tenders f
  WHERE f.fit_checked_at IS NULL AND ${OPEN_SQL.replace(/closing_date/g, 'f.closing_date')}
    AND f.reason NOT IN ('repair_maintenance', 'under_value')
    AND (f.closing_date IS NOT NULL OR julianday('now') - julianday(f.last_seen_at) <= ${UNDATED_LISTING_SEEN_DAYS})
    AND NOT EXISTS (SELECT 1 FROM tenders_ps t WHERE t.id = f.id AND COALESCE(t.ingestion_status, 'ready') != 'awaiting_scope')
    AND NOT EXISTS (SELECT 1 FROM deleted_tenders d
                    WHERE (d.id = f.id OR d.canonical_id = f.canonical_id) AND d.reason = 'user')`;

export interface FitTenderCandidate extends FitListing {
  id: string;
  domain_tracks: string[];
  matched_keywords: string[];
}

export type FitListingCandidate = FitListing & { id: string };

export function getTendersAwaitingFit(limit: number): FitTenderCandidate[] {
  const rows = db
    .prepare(
      `SELECT id, title, organization, description, location, estimated_value, domain_tracks, matched_keywords,
              CASE WHEN json_extract(structured_summary, '$.source') != 'listing'
                   THEN json_extract(structured_summary, '$.scope')
                   ELSE NULL END AS summary_scope,
              substr(extracted_text, 1, 1500) AS extracted_text
       ${AWAITING_TENDERS_SQL} ORDER BY created_at DESC, id ASC LIMIT ?`
    )
    .all(limit) as (Omit<FitTenderCandidate, 'domain_tracks' | 'matched_keywords'> & {
    domain_tracks: string | null;
    matched_keywords: string | null;
  })[];
  return rows.map(r => ({
    ...r,
    domain_tracks: safeJsonParse<string[]>(r.domain_tracks, []),
    matched_keywords: safeJsonParse<string[]>(r.matched_keywords, [])
  }));
}

export function getListingsAwaitingFit(limit: number): FitListingCandidate[] {
  return db
    .prepare(
      `SELECT f.id, f.title, f.organization, f.description, f.location, f.estimated_value
       ${AWAITING_LISTINGS_SQL} ORDER BY f.had_wanted_word DESC, f.filtered_at DESC, f.id ASC LIMIT ?`
    )
    .all(limit) as FitListingCandidate[];
}

export function countAwaitingFit(): number {
  const count = (from: string) => (db.prepare(`SELECT COUNT(*) AS c ${from}`).get() as CountRow).c;
  return count(AWAITING_TENDERS_SQL) + count(AWAITING_LISTINGS_SQL);
}

const verdictValues = (v: FitVerdict) => [v.score, v.reason, v.sector, v.workType] as const;
const SET_VERDICT_SQL =
  'fit_score = ?, fit_reason = ?, fit_sector = ?, fit_work_type = ?, fit_checked_at = CURRENT_TIMESTAMP';

/**
 * Saves a tender's score and places it. The Review flag is left as it is for a tender the operator
 * has acted on, checked in the same statement so an action taken during the AI call still wins.
 * Returns true when the tender moved into Review.
 */
export function saveTenderFit(id: string, verdict: FitVerdict, review: boolean): boolean {
  const isInReview = () =>
    (
      db.prepare('SELECT fit_review FROM tenders_ps AS tenders WHERE id = ?').get(id) as
        { fit_review: number } | undefined
    )?.fit_review === 1;
  const wasInReview = isInReview();
  db.prepare(
    `UPDATE tenders_ps SET ${SET_VERDICT_SQL},
       fit_review = CASE WHEN ${OPERATOR_ENGAGED_SQL} THEN fit_review ELSE ? END
     WHERE id = ?`
  ).run(...verdictValues(verdict), review ? 1 : 0, id);
  return !wasInReview && isInReview();
}

export function saveListingFit(id: string, verdict: FitVerdict): void {
  db.prepare(`UPDATE filtered_tenders SET ${SET_VERDICT_SQL} WHERE id = ?`).run(...verdictValues(verdict), id);
}

/**
 * Clears `fit_checked_at` for an untouched Inbox/Review tender whose earlier fit reason said the
 * work scope was unknown or generic, so the next fit pass re-scores it with the new scope.
 */
export function invalidateGenericFitScore(tenderId: string): boolean {
  // A view update reports no changed rows, so the same condition is checked first.
  const where = `id = ?
         AND COALESCE(pipeline_status, 'New Opportunity') = 'New Opportunity'
         AND fit_checked_at IS NOT NULL
         AND (
           LOWER(COALESCE(fit_reason, '')) LIKE '%unknown%'
           OR LOWER(COALESCE(fit_reason, '')) LIKE '%generic%'
           OR LOWER(COALESCE(fit_reason, '')) LIKE '%no scope%'
           OR LOWER(COALESCE(fit_reason, '')) LIKE '%unclear%'
         )`;
  if (!db.prepare(`SELECT 1 FROM tenders_ps AS tenders WHERE ${where}`).get(tenderId)) return false;
  db.prepare(`UPDATE tenders_ps SET fit_checked_at = NULL WHERE ${where}`).run(tenderId);
  return true;
}

/**
 * Brings a filtered-out listing back because it fits: into the Inbox, or into Review. The keyword
 * rules do not remove it again (`fit_rescued`). Returns false when it is no longer on the list.
 */
export function rescueFilteredListing(id: string, verdict: FitVerdict, review: boolean): boolean {
  return db.transaction(() => {
    if (!restoreFilteredTender(id, { byOperator: false })) return false;
    db.prepare(`UPDATE tenders_ps SET ${SET_VERDICT_SQL}, fit_review = ?, fit_rescued = 1 WHERE id = ?`).run(
      ...verdictValues(verdict),
      review ? 1 : 0,
      id
    );
    return true;
  })();
}

/** "Move to Inbox" on a Review tender: it stays in the Inbox for good (`restored_at`). */
export function moveReviewTenderToInbox(id: string): boolean {
  const where = 'id = ? AND fit_review = 1';
  if (!db.prepare(`SELECT 1 FROM tenders_ps AS tenders WHERE ${where}`).get(id)) return false;
  db.prepare(`UPDATE tenders_ps SET fit_review = 0, restored_at = CURRENT_TIMESTAMP WHERE ${where}`).run(id);
  return true;
}

export function countReviewTenders(): number {
  return (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM tenders_ps AS tenders WHERE fit_review = 1 AND pipeline_status = 'New Opportunity'
         AND COALESCE(ingestion_status, 'ready') = 'ready' AND ${OPEN_SQL}`
      )
      .get() as CountRow
  ).c;
}

/** Marks one Inbox tender for a fresh score (an accepted addendum changed it); the old score shows until replaced. */
export function markTenderForFitRecheck(id: string): boolean {
  const where = `id = ? AND pipeline_status = 'New Opportunity'`;
  if (!db.prepare(`SELECT 1 FROM tenders_ps AS tenders WHERE ${where}`).get(id)) return false;
  db.prepare(`UPDATE tenders_ps SET fit_checked_at = NULL WHERE ${where}`).run(id);
  return true;
}

/** Marks every open tender and filtered-out listing for a fresh score; old scores show until replaced. */
export function resetFitChecks(): number {
  db.transaction(() => {
    db.prepare(`UPDATE tenders_ps SET fit_checked_at = NULL WHERE pipeline_status = 'New Opportunity'`).run();
    db.prepare('UPDATE filtered_tenders SET fit_checked_at = NULL').run();
  })();
  return countAwaitingFit();
}

/**
 * Titles the operator pursued and passed on, newest first. Pursued: tenders now in the Pipeline (a lost bid
 * was still our kind of work), then Track and Keep decisions. A title's latest decision wins; bulk
 * clean-ups and undone decisions say nothing.
 */
export function getFitExamples(limit = 30): { pursued: string[]; passed: string[] } {
  const pipeline = (
    db
      .prepare(
        `SELECT title FROM tenders_ps AS tenders
         WHERE pipeline_status IN ('Under Review', 'Planned', 'Preparing Bid', 'Submitted', 'Won', 'Lost', 'Cancelled')
           AND TRIM(COALESCE(title, '')) != ''
         GROUP BY title ORDER BY MAX(updated_at) DESC LIMIT ?`
      )
      .all(limit) as { title: string }[]
  ).map(r => r.title);
  const decided = db
    .prepare(
      `SELECT title, decision, pass_reason FROM (
         SELECT title, decision, pass_reason, decided_at, rowid AS seq,
                ROW_NUMBER() OVER (PARTITION BY title ORDER BY decided_at DESC, rowid DESC) AS latest
         FROM triage_decisions
         WHERE decision IN ('track', 'keep', 'pass') AND source != 'bulk' AND undone_at IS NULL
           AND TRIM(COALESCE(title, '')) != ''
       ) WHERE latest = 1 ORDER BY decided_at DESC, seq DESC`
    )
    .all() as { title: string; decision: string; pass_reason: string | null }[];
  const kept = decided.filter(d => d.decision !== 'pass').map(d => d.title);
  const pursued = [...new Set([...pipeline, ...kept])].slice(0, limit);
  const passed = decided
    .filter(d => d.decision === 'pass' && !isOperationalPassReason(d.pass_reason) && !pipeline.includes(d.title))
    .map(d => d.title);
  return { pursued, passed: passed.slice(0, limit) };
}

export function getFitProfile(): string {
  return getProfileSetting(FIT_PROFILE_SETTING)?.trim() || DEFAULT_FIT_PROFILE;
}

/** A blank text restores the default. */
export function setFitProfile(text: string): string {
  setProfileSetting(FIT_PROFILE_SETTING, text.trim().slice(0, FIT_PROFILE_MAX_CHARS) || null);
  return getFitProfile();
}

/** The weekly line-of-work suggestion; `text` is null once used, dismissed or when there was nothing to change. */
export interface FitSuggestionRecord {
  text: string | null;
  reasons: string[];
  /** When the AI was last asked, which also gates the next time. */
  created_at: string;
  based_on_decision_count: number;
}

export function getFitSuggestionRecord(): FitSuggestionRecord | null {
  return safeJsonParse<FitSuggestionRecord | null>(getProfileSetting(FIT_SUGGESTION_SETTING), null);
}

export function setFitSuggestionRecord(record: FitSuggestionRecord): void {
  setProfileSetting(FIT_SUGGESTION_SETTING, JSON.stringify(record));
}

export function getFitMonthSpendUsd(pktDate: string = getPktDateKey()): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(estimated_cost_usd), 0) AS spend FROM ai_usage_logs
       WHERE tool_id = 'tender_fit' AND pkt_date LIKE ?`
    )
    .get(`${pktDate.slice(0, 7)}%`) as { spend: number };
  return Number(row.spend.toFixed(6));
}

export function getFitLastRun(): FitRunSummary | null {
  return safeJsonParse<FitRunSummary | null>(getAppSetting(FIT_LAST_RUN_SETTING), null);
}

export function setFitLastRun(summary: FitRunSummary): void {
  setAppSetting(FIT_LAST_RUN_SETTING, JSON.stringify(summary));
}

export interface FitEngine {
  state: FitEngineState;
  /** Main connection and model; `mainReady` is false when it has no key (the backup then does the work). */
  connection: AiProviderId;
  model: string;
  mainReady: boolean;
  /** Backup connection with a key, or null. */
  backup: { connection: AiProviderId; model: string } | null;
}

/**
 * Whether the check can run, and with which AI. On DeepSeek it uses the cheap Flash model unless a
 * model is set for the feature, whatever model the connection itself uses.
 */
export function getFitEngine(): FitEngine {
  const cfg = resolveTextAiConfigForTool('tender_fit');
  const model = !cfg.hasExplicitModel && cfg.connection === 'deepseek' ? DEEPSEEK_V4_DEFAULT_MODEL : cfg.model;
  const fb = cfg.fallback;
  const backup = fb?.apiKey ? { connection: fb.connection, model: fb.candidateModels[0] ?? '' } : null;
  const state: FitEngineState = !cfg.enabled ? 'off' : cfg.hasTextRoute ? 'ok' : 'not_connected';
  return { state, connection: cfg.connection, model, mainReady: Boolean(cfg.apiKey), backup };
}

/** DeepSeek is billed at full price outside its off-peak hours, so calls that go to DeepSeek wait for them. */
export interface FitCallPlan {
  allowed: boolean;
  useMain: boolean;
  useBackup: boolean;
}

export function planFitCall(
  engine: FitEngine,
  offPeakNow: boolean,
  windowConfig?: AiProcessingWindowConfig,
  nowMs?: number
): FitCallPlan {
  if (windowConfig?.mode === 'custom') {
    if (!isAiProcessingWindowOpen(windowConfig, nowMs)) {
      return { allowed: false, useMain: false, useBackup: false };
    }
    return {
      allowed: engine.mainReady || Boolean(engine.backup),
      useMain: engine.mainReady,
      useBackup: Boolean(engine.backup)
    };
  }
  const allowDeepSeek = windowConfig?.mode === 'always' ? true : offPeakNow;
  const mainOk = engine.mainReady && (engine.connection !== 'deepseek' || allowDeepSeek);
  const backupOk = Boolean(engine.backup) && (engine.backup!.connection !== 'deepseek' || allowDeepSeek);
  return { allowed: mainOk || backupOk, useMain: mainOk, useBackup: backupOk };
}

/** "Claude Haiku (backup: DeepSeek Flash)": the AI the check uses, for the Settings card. */
export function describeFitEngine(engine: FitEngine): string {
  const main = describeAiModel(engine.connection, engine.model);
  return engine.backup ? `${main} (backup: ${describeAiModel(engine.backup.connection, engine.backup.model)})` : main;
}

interface FitDisagreementJoinRow {
  tender_id: string;
  title: string | null;
  organization: string | null;
  portal_name: string | null;
  decision: string;
  decided_at: string;
  fit_score: number;
  fit_reason: string | null;
  current_fit_score: number | null;
  fit_sector: string | null;
  fit_work_type: string | null;
  pass_reason: string | null;
}

/**
 * Joins `triage_decisions` with the tender and summarizes operator/AI disagreements. Uses the fit saved with
 * the decision, or the tender's current fit for older decisions; undone decisions are left out, and so are
 * bulk clean-ups when `excludeBulk` is set.
 */
export function listFitDisagreements(
  opts: { kind?: FitDisagreementKind; limit?: number; excludeBulk?: boolean } = {}
): FitDisagreementSummary {
  const rows = db
    .prepare(
      `SELECT td.tender_id,
              COALESCE(t.title, td.title, td.tender_id) AS title,
              COALESCE(t.organization, td.organization) AS organization,
              COALESCE(t.portal_name, td.portal_id) AS portal_name,
              td.decision,
              td.decided_at,
              COALESCE(td.fit_score, t.fit_score) AS fit_score,
              CASE WHEN td.fit_score IS NOT NULL THEN td.fit_reason ELSE t.fit_reason END AS fit_reason,
              t.fit_score AS current_fit_score,
              t.fit_sector,
              t.fit_work_type,
              td.pass_reason
       FROM triage_decisions td
       INNER JOIN tenders_ps t ON t.id = td.tender_id
       WHERE td.decision IN ('track', 'watch', 'keep', 'pass')
         AND td.undone_at IS NULL
         AND COALESCE(td.fit_score, t.fit_score) IS NOT NULL
         ${opts.excludeBulk ? "AND td.source != 'bulk'" : ''}
       ORDER BY td.decided_at DESC, td.rowid DESC`
    )
    .all() as FitDisagreementJoinRow[];

  const mapped: EvaluatedFitDecision[] = rows.map(r => ({
    tenderId: r.tender_id,
    title: r.title ?? r.tender_id,
    organization: r.organization,
    portalName: r.portal_name,
    decision: r.decision,
    decidedAt: r.decided_at,
    fitScore: r.fit_score,
    fitReason: r.fit_reason,
    currentFitScore: r.current_fit_score,
    fitSector: r.fit_sector,
    fitWorkType: r.fit_work_type,
    passReason: r.pass_reason ?? null
  }));

  return summarizeFitDisagreements(mapped, opts);
}
