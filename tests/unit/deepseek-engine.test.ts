import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { initDatabase, setAppSetting } from '../../src/server/db/index.js';
import { callTextAiCompletion } from '../../src/server/services/textAiClient.js';
import {
  detectTextAiProtocol,
  setTextAiFetchForTests,
  resetTextAiCooldownForTests
} from '../../src/server/services/textAiState.js';
import { summarizeTenderTextWithAI } from '../../src/server/services/ocrService.js';
import { extractSingleOpportunityFromUrl } from '../../src/server/scrapers/singleOpportunityExtractor.js';

describe('WS3: Hybrid DeepSeek Engine & Sentinel Paste-Link Extractor', () => {
  beforeEach(() => {
    initDatabase();
    resetTextAiCooldownForTests();
    setAppSetting('deepseek_api_key', null);
    setAppSetting('deepseek_model', null);
  });

  afterEach(() => {
    setTextAiFetchForTests(null);
    resetTextAiCooldownForTests();
    for (const key of ['deepseek_api_key', 'anthropic_api_key', 'anthropic_model', 'text_ai_tool_models']) {
      setAppSetting(key, null);
    }
  });

  it('sends OpenAI-compatible json_object request to DeepSeek and returns content', async () => {
    setAppSetting('deepseek_api_key', 'sk-test-deepseek-123');
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      expect(body.model).toBe('deepseek-flash');
      expect(body.temperature).toBe(0.1);
      expect(body.response_format).toEqual({ type: 'json_object' });
      expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test-deepseek-123');

      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  referenceNo: 'RFP-2026-88',
                  organization: 'PEF Lahore',
                  title: 'Baseline Education Assessment',
                  closingDateISO: '2026-12-15T14:00:00+05:00',
                  closingDateFormatted: '15 Dec 2026, 02:00 PM',
                  estimatedValue: 'PKR 15,000,000',
                  summaryScope: '• Conduct province-wide baseline survey\n• PEC/NTN required',
                  isCorrigendum: false,
                  bidBrief: {
                    bidSecurityAmount: '2% CDR',
                    tenderFee: 'PKR 2,000',
                    requiredRegistrations: ['NTN', 'PRA'],
                    requiredExperience: '5 years in education M&E',
                    deliverablesSummary: ['Inception report', 'Field survey', 'Final report'],
                    bidMethod: 'QCBS'
                  }
                })
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    setTextAiFetchForTests(fetchMock);
    const out = await callTextAiCompletion({
      userPrompt: 'Extract tender info',
      jsonMode: true,
      privacyClass: 'public_tender'
    });
    expect(out).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const parsed = await summarizeTenderTextWithAI({
      title: 'Baseline Assessment',
      organization: 'PEF',
      rawText: 'Punjab Education Foundation invites proposals for Baseline Education Assessment by 15 Dec 2026.'
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.referenceNo).toBe('RFP-2026-88');
    expect(parsed?.bidBrief?.bidMethod).toBe('QCBS');
    expect(parsed?.bidBrief?.requiredRegistrations).toEqual(['NTN', 'PRA']);
  });

  it('enters cooldown on HTTP 429 rate-limit responses', async () => {
    setAppSetting('deepseek_api_key', 'sk-test-429');
    const fetchMock = vi.fn(async () => new Response('Rate limited', { status: 429 }));
    setTextAiFetchForTests(fetchMock);

    const first = await callTextAiCompletion({ userPrompt: 'test', privacyClass: 'public_tender' });
    const second = await callTextAiCompletion({ userPrompt: 'test', privacyClass: 'public_tender' });
    expect(first).toBeNull();
    expect(second).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects private/loopback URLs via SSRF guard in extractSingleOpportunityFromUrl', async () => {
    const res1 = await extractSingleOpportunityFromUrl('http://127.0.0.1:8080/internal');
    expect(res1.ok).toBe(false);
    if (!res1.ok) expect(res1.status).toBe(400);

    const res2 = await extractSingleOpportunityFromUrl('http://169.254.169.254/latest/meta-data/');
    expect(res2.ok).toBe(false);
    if (!res2.ok) expect(res2.status).toBe(400);
  });

  it('rejects 404 Not-Found pages in extractSingleOpportunityFromUrl', async () => {
    const res = await extractSingleOpportunityFromUrl('https://example.org/missing-tender', {
      fetchHtml: async () => ({
        html: '<html><head><title>404 Not Found</title></head><body><h1>404 Error</h1><p>This page does not exist or the tender has been removed.</p></body></html>'
      })
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(422);
      expect(res.error).toMatch(/404|not found/i);
    }
  });

  it('extracts structured opportunity, deadline, attachments, and DeepSeek summary from external URL', async () => {
    setAppSetting('deepseek_api_key', 'sk-test-url');
    setTextAiFetchForTests(
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    referenceNo: 'NGO-ITB-2026-09',
                    organization: 'Relief International Pakistan',
                    title: 'Supply of Solar Kits for Schools in Swat',
                    closingDateISO: '2026-12-20T15:00:00+05:00',
                    closingDateFormatted: '20 Dec 2026, 03:00 PM',
                    estimatedValue: 'PKR 8,500,000',
                    summaryScope: '• Supply & install 120 solar kits\n• Valid NTN & PEC C6 required',
                    isCorrigendum: false
                  })
                }
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    );

    const res = await extractSingleOpportunityFromUrl('https://relief.example.org/tenders/solar-kits', {
      fetchHtml: async url => ({
        finalUrl: url,
        html: `
          <html>
            <head><title>Solar Kits ITB - Relief International</title></head>
            <body>
              <nav>Home | About | Contact</nav>
              <main>
                <h1>Supply of Solar Kits for Schools in Swat</h1>
                <p>Ref: NGO-ITB-2026-09. Bids must be submitted by 20-12-2026 at 3:00 PM.</p>
                <a href="/docs/tor-solar-kits.pdf">Download ToR PDF</a>
              </main>
              <footer>Copyright 2026</footer>
            </body>
          </html>
        `
      })
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.extracted.title).toBe('Supply of Solar Kits for Schools in Swat');
      expect(res.extracted.organization).toBe('Relief International Pakistan');
      expect(res.extracted.referenceNo).toBe('NGO-ITB-2026-09');
      expect(res.extracted.closingDate).toBe('2026-12-20T10:00:00.000Z');
      expect(res.extracted.attachmentUrls).toEqual(['https://relief.example.org/docs/tor-solar-kits.pdf']);
      expect(res.extracted.aiUsed).toBe(true);
    }
  });

  it('detects and dispatches native Anthropic Claude /v1/messages requests with x-api-key and system field', async () => {
    expect(detectTextAiProtocol('https://api.anthropic.com/v1', 'claude-sonnet-4-20250514')).toBe('anthropic');
    expect(detectTextAiProtocol('https://openrouter.ai/api/v1', 'anthropic/claude-sonnet-4')).toBe('openai');
    expect(detectTextAiProtocol('https://api.deepseek.com/v1', 'deepseek-chat')).toBe('openai');

    setAppSetting('anthropic_api_key', 'sk-ant-api03-test');
    setAppSetting('anthropic_model', 'claude-sonnet-4-20250514');
    setAppSetting('text_ai_tool_models', JSON.stringify({ proposal_studio: { provider: 'claude' } }));

    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('https://api.anthropic.com/v1/messages');
      const headers = init.headers as Record<string, string>;
      expect(headers['x-api-key']).toBe('sk-ant-api03-test');
      expect(headers['anthropic-version']).toBe('2023-06-01');
      expect(headers.Authorization).toBeUndefined();

      const body = JSON.parse(String(init.body));
      expect(body.model).toBe('claude-sonnet-4-20250514');
      expect(body.system).toBe('Be concise.');
      expect(body.max_tokens).toBe(1024);
      expect(body.messages).toEqual([{ role: 'user', content: 'Draft methodology\n\nRespond ONLY with valid JSON.' }]);

      return new Response(
        JSON.stringify({
          id: 'msg_123',
          type: 'message',
          role: 'assistant',
          content: [{ type: 'text', text: '{"section":"Methodology"}' }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    setTextAiFetchForTests(fetchMock);

    const out = await callTextAiCompletion({
      systemPrompt: 'Be concise.',
      userPrompt: 'Draft methodology',
      jsonMode: true,
      maxTokens: 1024,
      privacyClass: 'firm_private',
      toolId: 'proposal_studio'
    });

    expect(out).toBe('{"section":"Methodology"}');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
