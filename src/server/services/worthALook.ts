/**
 * The daily "worth a look" check over the Filtered out list (docs/13 MATCH-10). Once a day it
 * scores the new filtered-out titles by how close they are to the keyword groups (the local
 * similarity score), then makes one Gemini Flash-Lite call with the titles only to mark the ones
 * that fit the business. Without a key, or when the call fails, the similarity score decides.
 * Each title is checked once; nothing is ever removed or brought back automatically.
 */
import { getPktDateKey } from '../../shared/pktDate.js';
import { asErrorLike } from '../../shared/errors.js';
import {
  getAppSetting,
  getGeminiApiKey,
  getMatchTracks,
  getUncheckedFilteredTitles,
  saveWorthALookResults,
  setAppSetting,
  type WorthCandidate
} from '../db/index.js';
import { comparePreparedSemanticVectors, prepareSemanticVector } from '../domain/embeddingService.js';
import { prepareActiveTracks } from '../domain/trackMatcher.js';
import { generateWithFallback, getAiClient } from './geminiClient.js';
import { isKeywordAssistEnabled, tryConsumeDailyAiText } from './ingestBudget.js';
import { KEYWORD_ASSIST_MODELS } from './keywordAssistant.js';

/** Titles checked per day (one Gemini call), inside the free tier. */
export const WORTH_A_LOOK_DAILY_LIMIT = 300;
/** Similarity at or above which a title is flagged when Gemini is not used. */
export const WORTH_A_LOOK_SIMILARITY = 0.45;
/** App setting holding the PKT date of the last run, so the check runs once a day. */
export const WORTH_A_LOOK_LAST_RUN_SETTING = 'worth_a_look_last_run';

export interface WorthALookReport {
  checked: number;
  flagged: number;
  usedAi: boolean;
  skipped?: 'already_ran_today' | 'nothing_to_check';
}

const WORTH_RESPONSE_SCHEMA = {
  type: 'object',
  properties: { fits: { type: 'array', items: { type: 'integer' } } },
  required: ['fits']
};

/** Asks Gemini which numbered titles fit the business; null when the call is unavailable or fails. */
async function askGemini(candidates: WorthCandidate[], groups: string[]): Promise<Set<number> | null> {
  const apiKey = getGeminiApiKey();
  if (!apiKey || !isKeywordAssistEnabled() || !tryConsumeDailyAiText()) return null;
  const prompt = [
    `A firm bids on Pakistani public tenders in these areas: ${groups.join('; ')}.`,
    'Below are tender titles its keyword filter left out. Return the numbers of the titles the firm would',
    'probably want to bid on. Leave out goods purchases, vehicles and works unrelated to these areas.',
    '',
    ...candidates.map((c, i) => `${i + 1}. ${c.title}${c.organization ? ` (${c.organization})` : ''}`)
  ].join('\n');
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
    const parsed = JSON.parse(raw || '') as { fits?: unknown };
    if (!Array.isArray(parsed.fits)) return null;
    return new Set(parsed.fits.filter((n): n is number => Number.isInteger(n)).map(n => n - 1));
  } catch (errCaught) {
    console.warn('[WorthALook] Gemini check failed; using the similarity score:', asErrorLike(errCaught)?.message);
    return null;
  }
}

/** Runs the check at most once per PKT day (unless `force`). */
export async function runWorthALookCheck(options: { force?: boolean } = {}): Promise<WorthALookReport> {
  const today = getPktDateKey();
  if (!options.force && getAppSetting(WORTH_A_LOOK_LAST_RUN_SETTING) === today) {
    return { checked: 0, flagged: 0, usedAi: false, skipped: 'already_ran_today' };
  }
  setAppSetting(WORTH_A_LOOK_LAST_RUN_SETTING, today);
  const candidates = getUncheckedFilteredTitles(WORTH_A_LOOK_DAILY_LIMIT);
  if (candidates.length === 0) return { checked: 0, flagged: 0, usedAi: false, skipped: 'nothing_to_check' };

  const tracks = prepareActiveTracks(getMatchTracks()).filter(t => (t.positive_keywords || []).length > 0);
  const similarity = candidates.map(c => {
    const vec = prepareSemanticVector(`${c.title} ${c.organization || ''}`.trim(), null);
    return tracks.reduce(
      (best, t) => Math.max(best, comparePreparedSemanticVectors(vec, t.preparedSemantic ?? null)),
      0
    );
  });
  const fits = await askGemini(
    candidates,
    tracks.map(t => t.name)
  );
  const results = candidates.map((c, i) => ({
    id: c.id,
    similarity: similarity[i],
    worth: fits ? fits.has(i) : similarity[i] >= WORTH_A_LOOK_SIMILARITY
  }));
  saveWorthALookResults(results);
  return { checked: results.length, flagged: results.filter(r => r.worth).length, usedAi: fits !== null };
}
