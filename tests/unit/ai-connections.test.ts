import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import {
  db,
  getAiConnectionConfig,
  getAppSetting,
  getSavedTextAiToolModels,
  getTextAiToolModels,
  initDatabase,
  migrateLegacyTextAiSettings,
  resolveTextAiConfigForTool,
  setAppSetting
} from '../../src/server/db/index.js';
import { isSealedSecret } from '../../src/server/db/secretCipher.js';
import { testAiConnection } from '../../src/server/services/aiConnectionTest.js';
import { callAnthropicVisionExtraction } from '../../src/server/services/visionAiClient.js';
import { callTextAiCompletionDetailed } from '../../src/server/services/textAiClient.js';
import { resetTextAiCooldownForTests, setTextAiFetchForTests } from '../../src/server/services/textAiState.js';

const AI_KEYS = [
  'anthropic_api_key',
  'anthropic_model',
  'deepseek_api_key',
  'deepseek_base_url',
  'deepseek_model',
  'openai_compat_api_key',
  'openai_compat_base_url',
  'openai_compat_model',
  'gemini_api_key',
  'gemini_model',
  'text_ai_fallback_model',
  'text_ai_tool_models'
];

interface SeenCall {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function clearAiSettings() {
  db.prepare(`DELETE FROM app_settings WHERE key IN (${AI_KEYS.map(() => '?').join(',')})`).run(...AI_KEYS);
}

function rawSetting(key: string): string | null {
  return (
    (db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined)?.value ??
    null
  );
}

function respondWith(calls: SeenCall[], status: number, payload: unknown) {
  setTextAiFetchForTests(async (url, init) => {
    calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body ?? '{}')) });
    return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
  });
}

describe('AI connections: separate keys per provider', () => {
  const app = createApp();

  beforeEach(() => {
    initDatabase();
    resetTextAiCooldownForTests();
    setTextAiFetchForTests(null);
    clearAiSettings();
  });

  afterEach(() => {
    setTextAiFetchForTests(null);
    resetTextAiCooldownForTests();
    clearAiSettings();
  });

  describe('migration of the old shared Text AI engine', () => {
    it('keeps a deepseek.com engine as the DeepSeek connection and retires the shared base URL and fallback', () => {
      setAppSetting('deepseek_api_key', 'sk-deep-1');
      setAppSetting('deepseek_base_url', 'https://api.deepseek.com/v1');
      setAppSetting('text_ai_fallback_model', 'deepseek-flash');
      setAppSetting('text_ai_tool_models', JSON.stringify({ tender_summary: { provider: 'text_ai' } }));
      const sealedBefore = rawSetting('deepseek_api_key');

      expect(migrateLegacyTextAiSettings()).toBe('deepseek');
      expect(rawSetting('deepseek_api_key')).toBe(sealedBefore);
      expect(getAiConnectionConfig('deepseek')).toMatchObject({
        apiKey: 'sk-deep-1',
        baseUrl: 'https://api.deepseek.com/v1'
      });
      expect(rawSetting('deepseek_base_url')).toBeNull();
      expect(rawSetting('text_ai_fallback_model')).toBeNull();
      expect(getTextAiToolModels().tender_summary?.provider).toBe('deepseek');
      // Idempotent: nothing left to move.
      expect(migrateLegacyTextAiSettings()).toBeNull();
    });

    it('moves an OpenRouter / OpenCode / custom engine to the OpenAI-compatible connection without losing the key', () => {
      setAppSetting('deepseek_api_key', 'sk-or-key-1');
      setAppSetting('deepseek_base_url', 'https://openrouter.ai/api/v1/');
      setAppSetting('deepseek_model', 'deepseek/deepseek-v4-flash');
      setAppSetting(
        'text_ai_tool_models',
        JSON.stringify({ tender_summary: { provider: 'text_ai' }, tender_chat: { model: 'x/y' } })
      );

      expect(migrateLegacyTextAiSettings()).toBe('openai_compat');
      expect(isSealedSecret(rawSetting('openai_compat_api_key'))).toBe(true);
      expect(getAiConnectionConfig('openai_compat')).toMatchObject({
        apiKey: 'sk-or-key-1',
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'deepseek/deepseek-v4-flash'
      });
      expect(getAiConnectionConfig('deepseek').apiKey).toBeNull();
      expect(getTextAiToolModels()).toEqual({
        tender_summary: { provider: 'openai_compat' },
        tender_chat: { model: 'x/y' }
      });
      // Auto now reaches the moved key, exactly as before.
      expect(resolveTextAiConfigForTool('tender_chat')).toMatchObject({
        connection: 'openai_compat',
        apiKey: 'sk-or-key-1',
        model: 'x/y'
      });
    });

    it('moves an api.anthropic.com engine to the Claude connection and keeps its features on Claude', () => {
      setAppSetting('deepseek_api_key', 'sk-ant-legacy');
      setAppSetting('deepseek_base_url', 'https://api.anthropic.com/v1');
      setAppSetting('deepseek_model', 'claude-haiku-5-5');
      setAppSetting('text_ai_tool_models', JSON.stringify({ scraper_heal: { provider: 'gemini' } }));

      expect(migrateLegacyTextAiSettings()).toBe('claude');
      expect(getAiConnectionConfig('claude')).toMatchObject({ apiKey: 'sk-ant-legacy', model: 'claude-haiku-5-5' });
      expect(getAiConnectionConfig('deepseek').apiKey).toBeNull();
      const routes = getTextAiToolModels();
      expect(routes.proposal_studio?.provider).toBe('claude');
      expect(routes.vault_extract?.provider).toBe('claude');
      expect(routes.scraper_heal?.provider).toBe('gemini');
      expect(routes.vision_ocr).toBeUndefined();
      expect(resolveTextAiConfigForTool('proposal_studio')).toMatchObject({
        connection: 'claude',
        apiKey: 'sk-ant-legacy'
      });
    });

    it('moves an Anthropic engine to OpenAI-compatible when a Claude key already exists, keeping both keys', () => {
      setAppSetting('anthropic_api_key', 'sk-ant-own');
      setAppSetting('deepseek_api_key', 'sk-ant-legacy');
      setAppSetting('deepseek_base_url', 'https://api.anthropic.com/v1');

      expect(migrateLegacyTextAiSettings()).toBe('openai_compat');
      expect(getAiConnectionConfig('claude').apiKey).toBe('sk-ant-own');
      expect(getAiConnectionConfig('openai_compat')).toMatchObject({
        apiKey: 'sk-ant-legacy',
        baseUrl: 'https://api.anthropic.com/v1'
      });
    });

    it('runs on startup through initDatabase', () => {
      setAppSetting('deepseek_api_key', 'sk-oc-1');
      setAppSetting('deepseek_base_url', 'https://opencode.ai/zen/go/v1');
      initDatabase();
      expect(getAppSetting('openai_compat_api_key')).toBe('sk-oc-1');
      expect(getAppSetting('deepseek_base_url')).toBeNull();
    });
  });

  describe('connection endpoints', () => {
    it('saves the OpenAI-compatible connection only with a base URL, and Auto uses it when DeepSeek is not connected', async () => {
      const noUrl = await request(app)
        .post('/api/ai/connection')
        .send({ provider: 'openai_compat', apiKey: 'sk-or-2' });
      expect(noUrl.status).toBe(400);

      const ok = await request(app).post('/api/ai/connection').send({
        provider: 'openai_compat',
        apiKey: 'sk-or-2',
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'deepseek/deepseek-v4-flash'
      });
      expect(ok.status).toBe(200);
      expect(ok.body.connection).toMatchObject({ configured: true, baseUrl: 'https://openrouter.ai/api/v1' });
      expect(JSON.stringify(ok.body)).not.toContain('sk-or-2');
      expect(resolveTextAiConfigForTool('tender_summary').connection).toBe('openai_compat');

      const ssrf = await request(app)
        .post('/api/ai/connection')
        .send({ provider: 'openai_compat', baseUrl: 'http://127.0.0.1:9999/v1' });
      expect(ssrf.status).toBe(400);

      setAppSetting('deepseek_api_key', 'sk-deep-2');
      expect(resolveTextAiConfigForTool('tender_summary').connection).toBe('deepseek');
    });

    it('saves feature choices through /api/ai/tool-models and lists every connection in /api/storage', async () => {
      const saved = await request(app)
        .post('/api/ai/tool-models')
        .send({ toolModels: { tender_chat: { provider: 'openai_compat', model: 'm1' } } });
      expect(saved.status).toBe(200);
      expect(saved.body.toolModels).toEqual({ tender_chat: { provider: 'openai_compat', model: 'm1' } });

      const storage = await request(app).get('/api/storage');
      expect(Object.keys(storage.body.ai_connections).sort()).toEqual([
        'claude',
        'deepseek',
        'gemini',
        'openai_compat'
      ]);
      expect(storage.body.ai_connections.deepseek).toMatchObject({
        status: 'not_connected',
        baseUrl: 'https://api.deepseek.com/v1'
      });
      expect(storage.body.ai_tool_models).toEqual({ tender_chat: { provider: 'openai_compat', model: 'm1' } });
      for (const legacy of ['text_ai_configured', 'anthropic_configured', 'ai_configured']) {
        expect(storage.body).not.toHaveProperty(legacy);
      }

      const reset = await request(app).post('/api/ai/tool-models').send({ toolModels: null });
      expect(reset.body.toolModels).toEqual({});
    });

    it('refuses to point a firm-private feature at another AI, and accepts Claude or Auto (D-5b)', async () => {
      for (const route of [
        { provider: 'deepseek' },
        { provider: 'openai_compat', model: 'm1' },
        { provider: 'gemini' },
        { provider: 'claude', fallbackProvider: 'deepseek' }
      ]) {
        for (const toolId of ['proposal_studio', 'gap_analysis', 'vault_extract', 'vault_ocr']) {
          const res = await request(app)
            .post('/api/ai/tool-models')
            .send({ toolModels: { [toolId]: route } });
          expect(res.status, ` `).toBe(400);
        }
      }
      expect(getSavedTextAiToolModels()).toEqual({});
      const ok = await request(app)
        .post('/api/ai/tool-models')
        .send({ toolModels: { proposal_studio: { provider: 'claude' }, gap_analysis: { provider: 'auto' } } });
      expect(ok.status).toBe(200);
      await request(app).post('/api/ai/tool-models').send({ toolModels: null });
    });

    it('saves a preferred Gemini model', async () => {
      const res = await request(app)
        .post('/api/ai/connection')
        .send({ provider: 'gemini', apiKey: 'AIza-test-1', model: 'gemini-3.5-flash' });
      expect(res.body.connection).toMatchObject({ configured: true, model: 'gemini-3.5-flash' });
      expect(JSON.stringify(res.body)).not.toContain('AIza-test-1');
    });
  });

  describe('Anthropic requests for Claude 5-family models', () => {
    it('never sends temperature, gives the reply room to think, sets low effort, and reads text blocks only', async () => {
      setAppSetting('anthropic_api_key', 'sk-ant-k1');
      const calls: SeenCall[] = [];
      respondWith(calls, 200, {
        content: [
          { type: 'thinking', thinking: '' },
          { type: 'text', text: 'OK' }
        ],
        stop_reason: 'end_turn'
      });

      const res = await request(app).post('/api/ai/test').send({ provider: 'claude', model: 'claude-sonnet-5-5' });
      expect(res.body).toMatchObject({ ok: true, protocol: 'anthropic' });
      expect(calls[0].body).not.toHaveProperty('temperature');
      expect(calls[0].body).not.toHaveProperty('top_p');
      expect(calls[0].body).not.toHaveProperty('thinking');
      expect(calls[0].body.max_tokens).toBeGreaterThanOrEqual(1024);
      expect(calls[0].body.output_config).toEqual({ effort: 'low' });

      const text = await callTextAiCompletionDetailed(
        { userPrompt: 'Hi', temperature: 0.4, maxTokens: 16, privacyClass: 'public_tender' },
        {
          apiKey: 'sk-ant-k1',
          baseUrl: 'https://api.anthropic.com/v1',
          model: 'claude-haiku-5-5',
          protocol: 'anthropic'
        }
      );
      expect(text?.text).toBe('OK');
      expect(calls[1].body).not.toHaveProperty('temperature');
      expect(calls[1].body.max_tokens).toBe(1024);

      await callAnthropicVisionExtraction(
        { base64Data: 'aGVsbG8=', mimeType: 'image/png', userPrompt: 'Read', maxTokens: 32 },
        { apiKey: 'sk-ant-k1', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-opus-5-5' }
      );
      expect(calls[2].body).not.toHaveProperty('temperature');
      expect(calls[2].body.max_tokens).toBe(1024);
    });

    it('uses medium effort for Proposal Studio and none for older Claude models', async () => {
      setAppSetting('anthropic_api_key', 'sk-ant-k1');
      setAppSetting('text_ai_tool_models', JSON.stringify({ proposal_studio: { provider: 'claude' } }));
      const calls: SeenCall[] = [];
      respondWith(calls, 200, { content: [{ type: 'text', text: 'Draft' }] });
      await callTextAiCompletionDetailed({
        userPrompt: 'Draft',
        privacyClass: 'firm_private',
        toolId: 'proposal_studio'
      });
      expect(calls[0].body.output_config).toEqual({ effort: 'medium' });

      await callTextAiCompletionDetailed(
        { userPrompt: 'Hi', privacyClass: 'public_tender' },
        {
          apiKey: 'sk-ant-k1',
          baseUrl: 'https://api.anthropic.com/v1',
          model: 'claude-haiku-4-5',
          protocol: 'anthropic'
        }
      );
      expect(calls[1].body).not.toHaveProperty('output_config');
    });

    it("shows the provider's own error in the Test result, without the key", async () => {
      setAppSetting('anthropic_api_key', 'sk-ant-secret-abcdef');
      const calls: SeenCall[] = [];
      respondWith(calls, 400, {
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message: 'temperature: not supported for this model (key sk-ant-secret-abcdef)'
        }
      });
      const res = await testAiConnection({ provider: 'claude' });
      expect(res.ok).toBe(false);
      expect(res.message).toContain('HTTP 400');
      expect(res.message).toContain('temperature: not supported for this model');
      expect(res.message).not.toContain('sk-ant-secret-abcdef');

      respondWith(calls, 401, { error: { message: 'invalid x-api-key' } });
      const unauthorized = await request(app).post('/api/ai/test').send({ provider: 'claude' });
      expect(unauthorized.body).toMatchObject({ ok: false });
      expect(unauthorized.body.message).toContain('HTTP 401: invalid x-api-key');
    });

    it('says when a reply had no text instead of a generic failure', async () => {
      setAppSetting('anthropic_api_key', 'sk-ant-k1');
      respondWith([], 200, { content: [{ type: 'thinking', thinking: '' }], stop_reason: 'max_tokens' });
      const res = await testAiConnection({ provider: 'claude' });
      expect(res.ok).toBe(false);
      expect(res.message).toContain('stop reason: max_tokens');
    });
  });
});
