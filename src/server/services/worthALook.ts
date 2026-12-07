/**
 * The daily "worth a look" check over the Filtered out list (docs/13 MATCH-10). Once a day it
 * scores the new filtered-out titles by how close they are to the keyword groups (the local
 * similarity score), then makes one Gemini Flash-Lite call with the closest titles only to mark
 * the ones that fit the business. Without a key, or over the AI budget, the similarity score decides.
 * Each title is checked once; nothing is ever removed or brought back automatically.
 */
import { isAiProcessingWindowOpen } from '../../shared/aiSchedule.js';
import { getPktDateKey } from '../../shared/pktDate.js';
import { asErrorLike } from '../../shared/errors.js';
import { isNonGeminiProvider } from '../../shared/aiTools.js';
import {
  getAiProcessingWindowConfig,
  getAppSetting,
  getGeminiApiKey,
  getMatchTracks,
  getUncheckedFilteredTitles,
  resolveTextAiConfigForTool,
  saveWorthALookResults,
  setAppSetting,
  type WorthCandidate
} from '../db/index.js';
import { comparePreparedSemanticVectors, prepareSemanticVector } from '../domain/embeddingService.js';
import { prepareActiveTracks } from '../domain/trackMatcher.js';
import { generateWithFallback, getAiClient } from './geminiClient.js';
import { isKeywordAssistEnabled, tryConsumeDailyAiText } from './ingestBudget.js';
import { KEYWORD_ASSIST_MODELS } from './keywordAssistant.js';
import { callTextAiCompletion } from './textAiClient.js';

/** Titles checked per day (one Gemini call), inside the free tier. */
export const WORTH_A_LOOK_DAILY_LIMIT = 300;
/** Unchecked titles scored locally per run, to pick the closest ones for Gemini. */
export const WORTH_A_LOOK_SCAN_LIMIT = 3000;
/** Similarity at or above which a title is flagged when Gemini is not used. */
export const WORTH_A_LOOK_SIMILARITY = 0.45;
/** App setting holding the PKT date of the last run, so the check runs once a day. */
export const WORTH_A_LOOK_LAST_RUN_SETTING = 'worth_a_look_last_run';

export interface WorthALookReport {
  checked: number;
  flagged: number;
  usedAi: boolean;
  skipped?: 'already_ran_today' | 'nothing_to_check' | 'waiting_for_offpeak';
}

const WORTH_RESPONSE_SCHEMA = {
  type: 'object',
  properties: { fits: { type: 'array', items: { type: 'integer' } } },
  required: ['fits']
};

/**
 * Asks the assigned Text AI (or Gemini Flash-Lite fallback) which numbered titles fit the business.
 * Sends titles and group names only. Returns 'unavailable' without a key, when switched off or
 * over budget, and 'failed' when the call fails.
 */
async function askWorthAi(
  candidates: WorthCandidate[],
  groups: string[]
): Promise<Set<number> | 'unavailable' | 'failed'> {
  const walCfg = resolveTextAiConfigForTool('worth_a_look');
  if (!walCfg.enabled) return 'unavailable';
  const hasTextAi = Boolean(walCfg.apiKey) && walCfg.provider !== 'gemini';
  const apiKey = isNonGeminiProvider(walCfg.provider) ? null : getGeminiApiKey();
  if ((!hasTextAi && !apiKey) || !isKeywordAssistEnabled() || !tryConsumeDailyAiText()) return 'unavailable';
  const prompt = [
    `A firm bids on Pakistani public tenders in these areas: ${groups.join('; ')}.`,
    'Below are tender titles its keyword filter left out. Return the numbers of the titles the firm would',
    'probably want to bid on. Leave out goods purchases, vehicles and works unrelated to these areas.',
    '',
    ...candidates.map((c, i) => `${i + 1}. ${c.title}`)
  ].join('\n');

  const parseFits = (raw: string | null): Set<number> | null => {
    if (!raw) return null;
    try {
      const cleaned = raw
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
      const parsed = JSON.parse(cleaned) as { fits?: unknown };
      if (!Array.isArray(parsed.fits)) return null;
      return new Set(parsed.fits.filter((n): n is number => Number.isInteger(n)).map(n => n - 1));
    } catch {
      return null;
    }
  };

  if (hasTextAi) {
    const raw = await callTextAiCompletion({
      systemPrompt: 'Return strictly valid JSON: {"fits": [1, 2, ...]}. Do not include markdown fences.',
      userPrompt: prompt,
      jsonMode: true,
      temperature: 0,
      maxTokens: 1024,
      privacyClass: 'public_tender',
      toolId: 'worth_a_look'
    });
    const parsed = parseFits(raw);
    if (parsed) return parsed;
  }

  if (!apiKey) return 'failed';
  try {
    const raw = await generateWithFallback(
      getAiClient(apiKey),
      {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        config: {
          responseMimeType: 'application/json',
          responseSchema: WORTH_RESPONSE_SCHEMA,
          temperature: 0,
          maxOutputTokens: 1024
        }
      },
      KEYWORD_ASSIST_MODELS
    );
    return parseFits(raw) ?? 'failed';
  } catch (errCaught) {
    console.warn('[WorthALook] Gemini check failed; retrying tomorrow:', asErrorLike(errCaught)?.message);
    return 'failed';
  }
}

/**
 * Runs the check at most once per PKT day (unless `force`). All unchecked titles get a similarity
 * score; the closest `WORTH_A_LOOK_DAILY_LIMIT` go to Gemini. Titles below the similarity bar that
 * did not make the cut are settled as not worth a look; the rest wait for the next day. A failed
 * Gemini call settles nothing, so those titles still get an AI look the next day.
 */
export async function runWorthALookCheck(options: { force?: boolean; nowMs?: number } = {}): Promise<WorthALookReport> {
  const today = getPktDateKey(options.nowMs);
  if (!options.force && getAppSetting(WORTH_A_LOOK_LAST_RUN_SETTING) === today) {
    return { checked: 0, flagged: 0, usedAi: false, skipped: 'already_ran_today' };
  }
  if (!options.force && !isAiProcessingWindowOpen(getAiProcessingWindowConfig(), options.nowMs)) {
    return { checked: 0, flagged: 0, usedAi: false, skipped: 'waiting_for_offpeak' };
  }
  const candidates = getUncheckedFilteredTitles(WORTH_A_LOOK_SCAN_LIMIT);
  if (candidates.length === 0) return { checked: 0, flagged: 0, usedAi: false, skipped: 'nothing_to_check' };
  setAppSetting(WORTH_A_LOOK_LAST_RUN_SETTING, today);

  const tracks = prepareActiveTracks(getMatchTracks()).filter(t => (t.positive_keywords || []).length > 0);
  const scored = candidates
    .map(c => {
      const vec = prepareSemanticVector(c.title, null);
      const similarity = tracks.reduce(
        (best, t) => Math.max(best, comparePreparedSemanticVectors(vec, t.preparedSemantic ?? null)),
        0
      );
      return { id: c.id, title: c.title, similarity };
    })
    .sort((a, b) => b.similarity - a.similarity);
  const batch = scored.slice(0, WORTH_A_LOOK_DAILY_LIMIT);
  const fits = await askWorthAi(
    batch,
    tracks.map(t => t.name)
  );
  const byScore = (r: { similarity: number }) => r.similarity >= WORTH_A_LOOK_SIMILARITY;
  const results =
    fits === 'unavailable'
      ? scored.map(r => ({ id: r.id, similarity: r.similarity, worth: byScore(r) }))
      : [
          ...(fits === 'failed'
            ? []
            : batch.map((r, i) => ({ id: r.id, similarity: r.similarity, worth: fits.has(i) }))),
          // Low scorers outside the AI batch are settled now; close ones wait for a later batch.
          ...scored
            .slice(batch.length)
            .filter(r => !byScore(r))
            .map(r => ({ ...r, worth: false }))
        ];
  saveWorthALookResults(results.map(({ id, similarity, worth }) => ({ id, similarity, worth })));
  return {
    checked: results.length,
    flagged: results.filter(r => r.worth).length,
    usedAi: fits instanceof Set
  };
}
