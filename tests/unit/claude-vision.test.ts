import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { GoogleGenAI } from '@google/genai';
import { initDatabase, setAppSetting } from '../../src/server/db/index.js';
import {
  callAnthropicVisionExtraction,
  isAnthropicVisionAvailable,
  isAnthropicVisionConfigured,
  normalizeAnthropicVisionMimeType
} from '../../src/server/services/visionAiClient.js';
import {
  isTextAiInCooldown,
  resetTextAiCooldownForTests,
  setTextAiFetchForTests
} from '../../src/server/services/textAiState.js';
import { extractTenderFromImage } from '../../src/server/services/ocrService.js';
import { generateWithFallback, resetModelCooldownsForTests } from '../../src/server/services/geminiClient.js';
import { extractFromDocument } from '../../src/server/services/documentExtractor.js';
import { getDailyVisionUsage } from '../../src/server/services/ingestBudget.js';
import { configureLocalOcrPorts, resetLocalOcrPorts } from '../../src/server/services/localOcrService.js';

const ANTHROPIC_KEY = 'sk-ant-test-vision-key-123';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);

const CLAUDE_TENDER = {
  referenceNo: 'NIT-KPK-2026-41',
  organization: 'C&W Department Peshawar',
  title: 'Rehabilitation of District Hospital Roads',
  closingDateISO: '2026-12-29T11:00:00+05:00',
  closingDateFormatted: '29 Dec 2026, 11:00 AM',
  estimatedValue: 'PKR 48,000,000',
  summaryScope: '• Road rehabilitation works\n• PEC C4 required',
  isCorrigendum: false,
  bidBrief: {
    bidSecurityAmount: '2% CDR',
    tenderFee: 'PKR 3,000',
    requiredRegistrations: ['PEC C4', 'KPRA'],
    requiredExperience: '3 similar road works',
    deliverablesSummary: ['Earthworks', 'Asphalt'],
    bidMethod: 'Single Stage - One Envelope'
  }
};

function claudeReply(payload: unknown, status = 200): Response {
  return status === 200
    ? new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(payload) }] }), { status })
    : new Response(JSON.stringify({ error: { type: 'rate_limit_error' } }), { status });
}

function configureClaude() {
  setAppSetting('anthropic_api_key', ANTHROPIC_KEY);
  setAppSetting('anthropic_model', 'claude-sonnet-4-20250514');
}

/** Forces every Gemini candidate model into the 30-minute quota cooldown without network calls. */
async function coolDownAllGeminiModels() {
  const quotaError = Object.assign(new Error('429 RESOURCE_EXHAUSTED'), { status: 429 });
  const fakeAi = {
    models: {
      generateContent: async () => {
        throw quotaError;
      }
    }
  } as unknown as GoogleGenAI;
  await generateWithFallback(fakeAi, { contents: 'ping' });
}

describe('Upgrade 5.3: Anthropic Claude Vision OCR fallback', () => {
  beforeEach(() => {
    initDatabase();
    resetTextAiCooldownForTests();
    resetModelCooldownsForTests();
    setAppSetting('gemini_api_key', null);
    setAppSetting('deepseek_api_key', null);
    setAppSetting('anthropic_api_key', null);
    setAppSetting('anthropic_model', null);
    setAppSetting('deepseek_model', null);
    setAppSetting('ingest_vision_calls_per_day', '100');
  });

  afterEach(() => {
    setTextAiFetchForTests(null);
    resetTextAiCooldownForTests();
    resetModelCooldownsForTests();
    setAppSetting('deepseek_api_key', null);
    setAppSetting('anthropic_api_key', null);
    setAppSetting('anthropic_model', null);
    setAppSetting('deepseek_model', null);
    setAppSetting('gemini_api_key', null);
    setAppSetting('ingest_vision_calls_per_day', null);
    vi.restoreAllMocks();
  });

  it('formats image and PDF document blocks for /v1/messages with Anthropic headers', async () => {
    configureClaude();
    const calls: Array<{ url: string; init: RequestInit }> = [];
    setTextAiFetchForTests(async (url, init) => {
      calls.push({ url, init });
      return claudeReply(CLAUDE_TENDER);
    });

    const img = await callAnthropicVisionExtraction({
      base64Data: PNG.toString('base64'),
      mimeType: 'image/png',
      systemPrompt: 'You read tenders.',
      userPrompt: 'Extract the tender.'
    });
    expect(JSON.parse(img!)).toMatchObject({ referenceNo: 'NIT-KPK-2026-41' });

    await callAnthropicVisionExtraction({ base64Data: 'JVBERi0x', mimeType: 'application/pdf', userPrompt: 'Read' });
    await callAnthropicVisionExtraction({
      base64Data: JPEG.toString('base64'),
      mimeType: 'image/jpg',
      userPrompt: 'X'
    });

    expect(calls).toHaveLength(3);
    expect(calls[0].url).toBe('https://api.anthropic.com/v1/messages');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe(ANTHROPIC_KEY);
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(headers.Authorization).toBeUndefined();

    const imgBody = JSON.parse(String(calls[0].init.body));
    expect(imgBody.model).toBe('claude-sonnet-4-20250514');
    expect(imgBody.system).toBe('You read tenders.');
    expect(imgBody.messages[0].content[0]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') }
    });
    expect(imgBody.messages[0].content[1].type).toBe('text');
    expect(imgBody.messages[0].content[1].text).toContain('Respond ONLY with valid JSON.');

    const pdfBody = JSON.parse(String(calls[1].init.body));
    expect(pdfBody.messages[0].content[0]).toEqual({
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0x' }
    });
    expect(JSON.parse(String(calls[2].init.body)).messages[0].content[0].source.media_type).toBe('image/jpeg');
  });

  it('rejects unsupported media types and non-Anthropic engines without a request', async () => {
    const fetchMock = vi.fn(async () => claudeReply(CLAUDE_TENDER));
    setTextAiFetchForTests(fetchMock);

    expect(normalizeAnthropicVisionMimeType('image/tiff')).toBeNull();
    expect(normalizeAnthropicVisionMimeType('image/JPG')).toBe('image/jpeg');

    setAppSetting('deepseek_api_key', 'sk-deepseek');
    expect(isAnthropicVisionConfigured()).toBe(false);
    expect(await callAnthropicVisionExtraction({ base64Data: 'AA==', mimeType: 'image/png', userPrompt: 'x' })).toBe(
      null
    );

    configureClaude();
    expect(isAnthropicVisionConfigured()).toBe(true);
    expect(await callAnthropicVisionExtraction({ base64Data: 'AA==', mimeType: 'image/gif', userPrompt: 'x' })).toBe(
      null
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('extracts a JSON BidBrief through extractFromDocument when Gemini is unconfigured, spending one Vision unit', async () => {
    configureClaude();
    const fetchMock = vi.fn(async () => claudeReply(CLAUDE_TENDER));
    setTextAiFetchForTests(fetchMock);
    const warn = vi.spyOn(console, 'warn');
    const before = getDailyVisionUsage().used;

    const res = await extractFromDocument(JPEG, 'image/jpeg', 'nit-clipping.jpg');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.extractionMethod).toBe('claude_vision');
    expect(res.referenceNo).toBe('NIT-KPK-2026-41');
    expect(res.closingDateISO).toBe(new Date('2026-12-29T11:00:00+05:00').toISOString());
    expect(res.bidBrief).toMatchObject({ bidSecurityAmount: '2% CDR', requiredRegistrations: ['PEC C4', 'KPRA'] });
    // The caller's Vision unit covers the Claude call: no double spend
    expect(getDailyVisionUsage().used).toBe(before + 1);
    expect(warn.mock.calls.flat().join(' ')).not.toContain(ANTHROPIC_KEY);
  });

  it('routes to Claude when every Gemini model is cooling down after 429/503', async () => {
    configureClaude();
    setAppSetting('gemini_api_key', 'AIza-test-gemini');
    await coolDownAllGeminiModels();
    const fetchMock = vi.fn(async () => claudeReply(CLAUDE_TENDER));
    setTextAiFetchForTests(fetchMock);

    const res = await extractTenderFromImage(PNG, 'image/png');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res?.visionEngine).toBe('claude');
    expect(res?.organization).toBe('C&W Department Peshawar');
  });

  it('enforces the daily Vision budget for on-demand Claude calls', async () => {
    configureClaude();
    const fetchMock = vi.fn(async () => claudeReply(CLAUDE_TENDER));
    setTextAiFetchForTests(fetchMock);

    const before = getDailyVisionUsage().used;
    expect(await extractTenderFromImage(PNG, 'image/png')).not.toBeNull();
    expect(getDailyVisionUsage().used).toBe(before + 1);

    setAppSetting('ingest_vision_calls_per_day', String(before + 1));
    expect(await extractTenderFromImage(PNG, 'image/png')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([429, 500])('falls back to local_ocr and cools down on HTTP %i', async status => {
    configureClaude();
    const fetchMock = vi.fn(async () => claudeReply(null, status));
    setTextAiFetchForTests(fetchMock);
    const ocrText = [
      'GOVERNMENT OF SINDH WORKS DEPARTMENT',
      'Tender No. SWD-ROADS-2026-12',
      'Last date for submission of bids: 30-12-2026 at 11:00 AM',
      'Rehabilitation of link roads in Thatta district including drainage, shoulders and road furniture.',
      'Bidders must hold PEC C5 or above with valid registration with SRB and FBR as active taxpayers.'
    ].join('\n');
    const restore = configureLocalOcrPorts({ recognizeImage: vi.fn().mockResolvedValue(ocrText) });
    try {
      const res = await extractFromDocument(JPEG, 'image/jpeg', 'scan.jpg', { allowAiCrossCheck: false });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(res.extractionMethod).toBe('local_ocr');
      expect(res.referenceNo).toBe('SWD-ROADS-2026-12');
      expect(isTextAiInCooldown('claude-sonnet-4-20250514')).toBe(true);
      expect(isAnthropicVisionAvailable()).toBe(false);

      // While cooling down, the next scan never calls Claude
      await extractFromDocument(JPEG, 'image/jpeg', 'scan-2.jpg', { allowAiCrossCheck: false });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      restore();
      resetLocalOcrPorts();
    }
  });

  it('aborts in-flight Claude Vision calls on timeout and skips local OCR fallback (SCR-3)', async () => {
    configureClaude();
    const ac = new AbortController();
    const fetchMock = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          });
          ac.abort();
        })
    );
    setTextAiFetchForTests(fetchMock);
    const localOcrSpy = vi.fn().mockResolvedValue('fallback text');
    const restore = configureLocalOcrPorts({ recognizeImage: localOcrSpy });
    try {
      const res = await extractFromDocument(JPEG, 'image/jpeg', 'scan-abort.jpg', { signal: ac.signal });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(localOcrSpy).not.toHaveBeenCalled();
      expect(res.needsVision).toBe(true);
      expect(res.extractionMethod).toBe('none');
    } finally {
      restore();
      resetLocalOcrPorts();
    }
  });
});
