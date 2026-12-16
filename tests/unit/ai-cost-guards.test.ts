import { describe, it, expect, afterEach, beforeAll } from 'vitest';
import { initDatabase } from '../../src/server/db/index.js';
import {
  DEFAULT_RATE_LIMIT_COOLDOWN_MS,
  MIN_RATE_LIMIT_COOLDOWN_MS,
  QUOTA_COOLDOWN_MS,
  isTextAiModelInCooldown,
  markTextAiModelCooldown,
  parseRetryAfterMs,
  rateLimitCooldownMs,
  resetTextAiCooldownForTests
} from '../../src/server/services/textAiState.js';
import {
  allGeminiModelsCoolingDown,
  generateWithFallback,
  geminiRateLimitCooldownMs,
  getGeminiCandidateModels,
  isGeminiModelCoolingDown,
  resetModelCooldownsForTests
} from '../../src/server/services/geminiClient.js';
import { VISION_MAX_PDF_PAGES, prepareVisionParts } from '../../src/server/services/visionPdfPages.js';
import { RECOMMENDED_TOOL_ROUTING, GEMINI_CANDIDATE_MODELS } from '../../src/shared/aiTools.js';
import { KEYWORD_ASSIST_MODELS } from '../../src/server/services/keywordAssistant.js';
import { TENDER_SUMMARY_SYSTEM_PROMPT } from '../../src/server/services/ocrPrompts.js';

describe('AI cost and routing guards (audit batch 4)', () => {
  // The $3 daily ceiling (D5-2) is on by default, so cost checks read today's spend from the database.
  beforeAll(() => initDatabase());
  afterEach(() => resetTextAiCooldownForTests());

  describe('AI-12: a 429 rests a model for the provider wait, not always 30 minutes', () => {
    it('reads retry-after as seconds or an HTTP date', () => {
      expect(parseRetryAfterMs('20')).toBe(20_000);
      expect(parseRetryAfterMs(new Date(Date.UTC(2026, 0, 1, 0, 1)).toUTCString(), Date.UTC(2026, 0, 1))).toBe(60_000);
      expect(parseRetryAfterMs(null)).toBeNull();
      expect(parseRetryAfterMs('soon')).toBeNull();
    });

    it('clamps the wait to 30 s - 30 min and keeps 30 min for an exhausted quota or balance', () => {
      expect(rateLimitCooldownMs(5_000)).toBe(MIN_RATE_LIMIT_COOLDOWN_MS);
      expect(rateLimitCooldownMs(90_000)).toBe(90_000);
      expect(rateLimitCooldownMs(5 * 3600_000)).toBe(QUOTA_COOLDOWN_MS);
      expect(rateLimitCooldownMs(null)).toBe(DEFAULT_RATE_LIMIT_COOLDOWN_MS);
      expect(rateLimitCooldownMs(5_000, 'Insufficient Balance')).toBe(QUOTA_COOLDOWN_MS);
      expect(markTextAiModelCooldown('claude-haiku-5-5', 429, { retryAfter: '3' })).toBe(MIN_RATE_LIMIT_COOLDOWN_MS);
      expect(markTextAiModelCooldown('claude-haiku-5-5', 503)).toBe(60_000);
    });

    it("uses Gemini's retryDelay for per-minute limits and 30 minutes for a daily quota", () => {
      expect(geminiRateLimitCooldownMs('429 RESOURCE_EXHAUSTED ... "retryDelay": "41s"')).toBe(41_000);
      expect(
        geminiRateLimitCooldownMs('RESOURCE_EXHAUSTED GenerateRequestsPerDayPerProjectPerModel "retryDelay": "41s"')
      ).toBe(QUOTA_COOLDOWN_MS);
      expect(geminiRateLimitCooldownMs('429 RESOURCE_EXHAUSTED')).toBe(QUOTA_COOLDOWN_MS);
    });
  });

  describe('AI-9: Gemini rests models in the shared cooldown store', () => {
    it('parks a model on a 429, keeps other engines apart, and resets', async () => {
      const [first] = getGeminiCandidateModels();
      const ai = {
        models: {
          generateContent: async ({ model }: { model: string }) => {
            if (model === first) {
              throw Object.assign(new Error('429 RESOURCE_EXHAUSTED "retryDelay": "41s"'), { status: 429 });
            }
            return { text: 'ok' };
          }
        }
      };
      await generateWithFallback(ai as never, { contents: 'hi' });
      expect(isGeminiModelCoolingDown(first)).toBe(true);
      expect(isTextAiModelInCooldown(first, 'gemini')).toBe(true);
      expect(isTextAiModelInCooldown(first)).toBe(false);
      expect(allGeminiModelsCoolingDown()).toBe(false);
      markTextAiModelCooldown(first, 503);
      resetModelCooldownsForTests();
      expect(isGeminiModelCoolingDown(first)).toBe(false);
      expect(isTextAiModelInCooldown(first)).toBe(true);
    });
  });

  describe('AI-10: Vision reads only the first pages of a long PDF', () => {
    const pdf = Buffer.from('%PDF-1.7 fake');
    const png = (n: number) => Buffer.from(`png-${n}`);
    const ports = (pages: number | null, fail = false) => ({
      countPages: async () => pages,
      rasterize: async (_buf: Buffer, max: number) => {
        if (fail) throw new Error('no canvas');
        return Array.from({ length: Math.min(max, pages ?? 0) }, (_, i) => png(i));
      }
    });

    it('sends a long PDF as its first pages and a short one whole', async () => {
      const long = await prepareVisionParts(pdf, 'application/pdf', ports(40));
      expect(long).toHaveLength(VISION_MAX_PDF_PAGES);
      expect(long.every(p => p.mimeType === 'image/png')).toBe(true);

      const short = await prepareVisionParts(pdf, 'application/pdf', ports(2));
      expect(short).toEqual([{ base64Data: pdf.toString('base64'), mimeType: 'application/pdf' }]);
    });

    it('keeps images, unreadable PDFs and failed renders as they are', async () => {
      const jpg = Buffer.from([0xff, 0xd8, 0xff]);
      expect(await prepareVisionParts(jpg, 'image/jpeg', ports(40))).toHaveLength(1);
      expect((await prepareVisionParts(pdf, 'application/pdf', ports(null)))[0].mimeType).toBe('application/pdf');
      expect((await prepareVisionParts(pdf, 'application/pdf', ports(40, true)))[0].mimeType).toBe('application/pdf');
    });
  });

  describe('AI-15 and AI-17: keyword help backup and the summary prompt', () => {
    it('backs keyword help up with DeepSeek Flash and uses only the shared Flash-Lite Gemini models', () => {
      expect(RECOMMENDED_TOOL_ROUTING.keyword_assist).toMatchObject({
        provider: 'claude',
        fallbackProvider: 'deepseek',
        fallbackModel: 'deepseek-flash'
      });
      expect(KEYWORD_ASSIST_MODELS.length).toBeGreaterThan(0);
      expect(KEYWORD_ASSIST_MODELS.every(m => (GEMINI_CANDIDATE_MODELS as readonly string[]).includes(m))).toBe(true);
      expect(KEYWORD_ASSIST_MODELS.every(m => m.includes('flash-lite'))).toBe(true);
    });

    it('keeps the fixed summary instructions in the system prompt, with no tender text in it', () => {
      expect(TENDER_SUMMARY_SYSTEM_PROMPT).toContain('"summaryScope"');
      expect(TENDER_SUMMARY_SYSTEM_PROMPT).not.toMatch(/\$\{|Raw Page/);
    });
  });
});
