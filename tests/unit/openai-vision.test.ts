import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  db,
  initDatabase,
  setAiProcessingWindowConfig,
  setAppSetting,
  setTextAiToolModels
} from '../../src/server/db/index.js';
import { saveDomainTrack } from '../../src/server/db/repositories/tracksRepo.js';
import { extractFromDocument } from '../../src/server/services/documentExtractor.js';
import { suggestKeywords } from '../../src/server/services/keywordAssistant.js';
import { extractTenderFromImage } from '../../src/server/services/ocrService.js';
import { generateWithFallback, resetModelCooldownsForTests } from '../../src/server/services/geminiClient.js';
import type { GoogleGenAI } from '@google/genai';
import {
  callOpenAiVisionExtraction,
  isOpenAiVisionAvailable,
  isOpenAiVisionConfigured
} from '../../src/server/services/visionAiClient.js';
import { resetTextAiCooldownForTests, setTextAiFetchForTests } from '../../src/server/services/textAiState.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const TENDER_REPLY = {
  referenceNo: 'DS-VIS-2026-01',
  organization: 'NHA Islamabad',
  title: 'Supply and Installation of Solar Streetlights',
  closingDateISO: '2026-12-28T11:00:00+05:00',
  closingDateFormatted: '28 Dec 2026, 11:00 AM',
  estimatedValue: 'PKR 12,000,000',
  summaryScope: '• Supply of 80 solar poles\n• Valid PEC C5 & NTN required',
  isCorrigendum: false
};

describe('OpenAI-compatible Vision OCR (DeepSeek Flash / MiMo) & DeepSeek public-tender tools', () => {
  const cleanup = () => {
    db.prepare('DELETE FROM tenders').run();
    db.prepare('DELETE FROM filtered_tenders').run();
    db.prepare('DELETE FROM domain_tracks').run();
    db.prepare(
      `DELETE FROM app_settings WHERE key LIKE 'ai_keyword%' OR key IN ('deepseek_api_key', 'deepseek_model', 'openai_compat_api_key', 'openai_compat_base_url', 'openai_compat_model', 'text_ai_tool_models', 'gemini_api_key', 'ingest_vision_calls_per_day', 'ai_processing_window_mode', 'ai_processing_windows', 'ai_offpeak_batch_only')`
    ).run();
  };

  beforeEach(() => {
    initDatabase();
    cleanup();
    setAiProcessingWindowConfig({ mode: 'always', windows: [] });
    resetTextAiCooldownForTests();
    resetModelCooldownsForTests();
    setTextAiFetchForTests(null);
  });

  afterEach(() => {
    setTextAiFetchForTests(null);
    resetTextAiCooldownForTests();
    resetModelCooldownsForTests();
    cleanup();
    vi.restoreAllMocks();
  });

  it('sends image_url base64 payloads for notice images using deepseek-flash', async () => {
    setAppSetting('deepseek_api_key', 'sk-ds-vision-test');
    setAppSetting('deepseek_model', 'deepseek-flash');
    expect(isOpenAiVisionConfigured()).toBe(true);
    expect(isOpenAiVisionAvailable()).toBe(true);

    let capturedBody: Record<string, unknown> | null = null;
    setTextAiFetchForTests(async (_url, init) => {
      capturedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(TENDER_REPLY) } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    const viaDoc = await extractFromDocument(PNG, 'image/png', 'notice.png');
    expect(viaDoc.extractionMethod).toBe('openai_vision');
    expect(viaDoc.referenceNo).toBe('DS-VIS-2026-01');
    expect(capturedBody).not.toBeNull();
    expect((capturedBody as unknown as { model: string }).model).toBe('deepseek-flash');

    const content = (
      capturedBody as unknown as { messages: Array<{ content: Array<{ type: string; image_url?: { url: string } }> }> }
    ).messages[0].content;
    expect(content[1].type).toBe('image_url');
    expect(content[1].image_url?.url.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('rasterizes scanned PDFs into PNG image_url blocks for OpenAI-compatible Vision', async () => {
    setAppSetting('deepseek_api_key', 'sk-ds-pdf-vision');
    setAppSetting('deepseek_model', 'deepseek-flash');

    const rasterizePdf = vi.fn(async () => [PNG, PNG]);
    let imageBlockCount = 0;
    setTextAiFetchForTests(async (_url, init) => {
      const body = JSON.parse(String(init.body)) as {
        messages: Array<{ content: Array<{ type: string }> }>;
      };
      imageBlockCount = body.messages[0].content.filter(c => c.type === 'image_url').length;
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(TENDER_REPLY) } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    const out = await callOpenAiVisionExtraction({
      buffer: Buffer.from('%PDF-1.4 dummy'),
      mimeType: 'application/pdf',
      userPrompt: 'Extract fields',
      rasterizePdf
    });

    expect(rasterizePdf).toHaveBeenCalledTimes(1);
    expect(imageBlockCount).toBe(2);
    expect(out?.model).toBe('deepseek-flash');
  });

  it('handles HTTP 400 gateway modality rejection cleanly in extractTenderFromImage without poisoning other models', async () => {
    setAppSetting('openai_compat_api_key', 'sk-opencode-vision');
    setAppSetting('openai_compat_base_url', 'https://opencode.ai/zen/go/v1');
    setAppSetting('openai_compat_model', 'deepseek-v4.1-flash');
    setTextAiToolModels({
      vision_ocr: { model: 'mimo-v2.6-flash', fallbackModel: 'deepseek-v4.1-flash', provider: 'openai_compat' }
    });

    const modelsTried: string[] = [];
    setTextAiFetchForTests(async (_url, init) => {
      const body = JSON.parse(String(init.body)) as { model: string };
      modelsTried.push(body.model);
      if (body.model === 'mimo-v2.6-flash') {
        return new Response('image_url unsupported', { status: 400 });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(TENDER_REPLY) } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    const res = await extractTenderFromImage(PNG, 'image/png');
    expect(modelsTried).toEqual(['mimo-v2.6-flash', 'deepseek-v4.1-flash']);
    expect(res?.visionEngine).toBe('openai');
    expect(res?.referenceNo).toBe('DS-VIS-2026-01');
  });

  it('runs AI Keyword Suggestions using DeepSeek without a Gemini key', async () => {
    setAppSetting('deepseek_api_key', 'sk-ds-only');
    setAppSetting('deepseek_model', 'deepseek-flash');
    saveDomainTrack({ name: 'Solar', positive_keywords: ['solar'], negative_keywords: [] }, { rescore: false });

    setTextAiFetchForTests(
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              { message: { content: JSON.stringify({ suggestions: [{ word: 'photovoltaic', reason: 'PV' }] }) } }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    );

    const kw = await suggestKeywords({ mode: 'words', name: 'Solar', positive: ['solar'], negative: [] });
    expect(kw.status).toBe('ok');
    expect(kw.model).toBe('deepseek-flash');
    expect(kw.suggestions.map(s => s.word)).toEqual(['photovoltaic']);
  });

  it('aborts in-flight OpenAI Vision and Gemini calls without recording cooldowns (SCR-3)', async () => {
    setAppSetting('deepseek_api_key', 'sk-ds-vision-abort');
    setAppSetting('deepseek_model', 'deepseek-flash');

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
    const openAiRes = await callOpenAiVisionExtraction({
      buffer: PNG,
      mimeType: 'image/png',
      userPrompt: 'Extract tender',
      signal: ac.signal
    });
    expect(openAiRes).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(isOpenAiVisionAvailable()).toBe(true);

    const acGemini = new AbortController();
    let seenSignal: AbortSignal | undefined;
    const fakeAi = {
      models: {
        generateContent: async (req: { config?: { abortSignal?: AbortSignal } }) => {
          seenSignal = req.config?.abortSignal;
          acGemini.abort();
          throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
        }
      }
    } as unknown as GoogleGenAI;
    const gemRes = await generateWithFallback(fakeAi, { contents: 'ping' }, ['gemini-flash-lite-latest'], undefined, {
      signal: acGemini.signal
    });
    expect(gemRes).toBeNull();
    expect(seenSignal).toBe(acGemini.signal);
  });
});
