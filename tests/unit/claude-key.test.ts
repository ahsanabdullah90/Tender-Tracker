import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import {
  db,
  getAnthropicConfig,
  getDeepSeekApiKey,
  hasTextAiKeyForTool,
  initDatabase,
  resolveTextAiConfigForTool,
  setAppSetting,
  setTextAiToolModels
} from '../../src/server/db/index.js';
import { isSealedSecret } from '../../src/server/db/secretCipher.js';
import { hasTextAiEngine } from '../../src/server/services/ocrService.js';
import {
  callAnthropicVisionExtraction,
  callTextAiCompletionDetailed,
  isAnthropicVisionConfigured,
  resetTextAiCooldownForTests,
  setTextAiFetchForTests,
  testAiModel
} from '../../src/server/services/textAiClient.js';

const CLAUDE_KEY = 'sk-ant-dedicated-key-9876';
const DEEPSEEK_KEY = 'sk-deepseek-key-1234';
const AI_KEYS = [
  'anthropic_api_key',
  'anthropic_model',
  'deepseek_api_key',
  'deepseek_base_url',
  'deepseek_model',
  'text_ai_fallback_model',
  'text_ai_tool_models',
  'gemini_api_key',
  'ingest_vision_calls_per_day'
];

interface SeenCall {
  url: string;
  headers: Record<string, string>;
  body: { model?: string };
}

function captureFetch(calls: SeenCall[]) {
  setTextAiFetchForTests(async (url, init) => {
    calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    const anthropic = url.includes('anthropic.com');
    const payload = anthropic
      ? { content: [{ type: 'text', text: '{"ok":true}' }] }
      : { choices: [{ message: { content: '{"ok":true}' } }] };
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
}

describe('Dedicated Anthropic Claude key (anthropic_api_key)', () => {
  const app = createApp();
  const originalEnv = process.env.ANTHROPIC_API_KEY;

  const clear = () => {
    db.prepare(`DELETE FROM app_settings WHERE key IN (${AI_KEYS.map(() => '?').join(',')})`).run(...AI_KEYS);
  };

  beforeEach(() => {
    initDatabase();
    delete process.env.ANTHROPIC_API_KEY;
    resetTextAiCooldownForTests();
    setTextAiFetchForTests(null);
    clear();
  });

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = originalEnv;
    setTextAiFetchForTests(null);
    resetTextAiCooldownForTests();
    clear();
  });

  it('seals the key at rest, masks it in every response, and defaults the model to claude-sonnet-5-5', async () => {
    const save = await request(app).post('/api/ai/anthropic-config').send({ apiKey: CLAUDE_KEY });
    expect(save.status).toBe(200);
    expect(save.body).toMatchObject({ configured: true, model: 'claude-sonnet-5-5', keySource: 'own' });
    expect(JSON.stringify(save.body)).not.toContain(CLAUDE_KEY);

    const raw = db.prepare("SELECT value FROM app_settings WHERE key = 'anthropic_api_key'").get() as { value: string };
    expect(isSealedSecret(raw.value)).toBe(true);
    expect(raw.value).not.toContain(CLAUDE_KEY);

    const storage = await request(app).get('/api/storage');
    expect(storage.body).toMatchObject({ anthropic_configured: true, anthropic_model: 'claude-sonnet-5-5' });
    expect(storage.body.anthropic_masked_key).toBeTruthy();
    const status = await request(app).get('/api/ai/status');
    expect(status.body.anthropic).toMatchObject({ configured: true, model: 'claude-sonnet-5-5', keySource: 'own' });
    expect(JSON.stringify(storage.body) + JSON.stringify(status.body)).not.toContain(CLAUDE_KEY);

    const model = await request(app).post('/api/ai/anthropic-config').send({ model: 'claude-haiku-5-5' });
    expect(model.body).toMatchObject({ configured: true, model: 'claude-haiku-5-5' });

    const removed = await request(app).post('/api/ai/anthropic-config').send({ apiKey: '' });
    expect(removed.body).toMatchObject({ configured: false, keySource: null });

    const bad = await request(app).post('/api/ai/anthropic-config').send({ model: 42 });
    expect(bad.status).toBe(400);
  });

  it('keeps the DeepSeek key and the Claude key apart, and ANTHROPIC_API_KEY never reaches DeepSeek', () => {
    setAppSetting('deepseek_api_key', DEEPSEEK_KEY);
    setAppSetting('anthropic_api_key', CLAUDE_KEY);
    expect(getDeepSeekApiKey()).toBe(DEEPSEEK_KEY);
    expect(getAnthropicConfig()).toMatchObject({ apiKey: CLAUDE_KEY, keySource: 'own' });

    setAppSetting('deepseek_api_key', null);
    setAppSetting('anthropic_api_key', null);
    process.env.ANTHROPIC_API_KEY = 'sk-ant-from-env';
    expect(getDeepSeekApiKey()).toBeNull();
    expect(getAnthropicConfig()).toMatchObject({ apiKey: 'sk-ant-from-env', keySource: 'env' });
  });

  it('keeps existing Anthropic Text AI setups working: the engine key doubles as the Claude key', () => {
    setAppSetting('deepseek_api_key', CLAUDE_KEY);
    setAppSetting('deepseek_base_url', 'https://api.anthropic.com/v1');
    setAppSetting('deepseek_model', 'claude-sonnet-5-5');
    expect(getAnthropicConfig()).toMatchObject({ apiKey: CLAUDE_KEY, keySource: 'text_ai' });
    expect(isAnthropicVisionConfigured()).toBe(true);

    process.env.ANTHROPIC_API_KEY = 'sk-ant-env-only';
    setAppSetting('deepseek_api_key', null);
    expect(getDeepSeekApiKey()).toBe('sk-ant-env-only');
  });

  it('routes a Claude-engine tool to api.anthropic.com with the Claude key while others stay on DeepSeek', async () => {
    setAppSetting('deepseek_api_key', DEEPSEEK_KEY);
    setAppSetting('anthropic_api_key', CLAUDE_KEY);
    setAppSetting('text_ai_fallback_model', 'deepseek-flash');
    setTextAiToolModels({
      proposal_studio: { provider: 'claude' },
      gap_analysis: { provider: 'claude', model: 'claude-opus-5-5' }
    });

    const proposalCfg = resolveTextAiConfigForTool('proposal_studio');
    expect(proposalCfg).toMatchObject({ apiKey: CLAUDE_KEY, protocol: 'anthropic', model: 'claude-sonnet-5-5' });
    expect(proposalCfg.candidateModels).toEqual(['claude-sonnet-5-5']);
    expect(resolveTextAiConfigForTool('gap_analysis').candidateModels).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-5-5'
    ]);

    const calls: SeenCall[] = [];
    captureFetch(calls);
    const claudeRes = await callTextAiCompletionDetailed({
      userPrompt: 'Draft',
      privacyClass: 'firm_private',
      toolId: 'proposal_studio'
    });
    const deepRes = await callTextAiCompletionDetailed({
      userPrompt: 'Summarize',
      privacyClass: 'public_tender',
      toolId: 'tender_summary'
    });

    expect(claudeRes?.protocol).toBe('anthropic');
    expect(calls[0].url).toBe('https://api.anthropic.com/v1/messages');
    expect(calls[0].headers['x-api-key']).toBe(CLAUDE_KEY);
    expect(calls[0].body.model).toBe('claude-sonnet-5-5');
    expect(deepRes?.protocol).toBe('openai');
    expect(calls[1].url).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(calls[1].headers.Authorization).toBe(`Bearer ${DEEPSEEK_KEY}`);
  });

  it('reports a Claude-routed tool as keyless until a Claude key exists', () => {
    setAppSetting('deepseek_api_key', DEEPSEEK_KEY);
    setTextAiToolModels({ vault_extract: { provider: 'claude' } });
    expect(hasTextAiKeyForTool('vault_extract')).toBe(false);
    expect(hasTextAiKeyForTool('tender_summary')).toBe(true);
    setAppSetting('anthropic_api_key', CLAUDE_KEY);
    expect(hasTextAiKeyForTool('vault_extract')).toBe(true);
  });

  it('never sends the DeepSeek key in Anthropic format to api.deepseek.com', async () => {
    setAppSetting('deepseek_api_key', DEEPSEEK_KEY);
    setTextAiToolModels({ proposal_studio: { protocol: 'anthropic' } });
    expect(resolveTextAiConfigForTool('proposal_studio').protocol).toBe('auto');

    const calls: SeenCall[] = [];
    captureFetch(calls);
    await callTextAiCompletionDetailed({
      userPrompt: 'Draft',
      privacyClass: 'firm_private',
      toolId: 'proposal_studio'
    });
    expect(calls[0].url).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(calls[0].headers['x-api-key']).toBeUndefined();
  });

  it('uses the dedicated Claude key for Vision fallback while the Text AI engine is DeepSeek', async () => {
    setAppSetting('deepseek_api_key', DEEPSEEK_KEY);
    expect(isAnthropicVisionConfigured()).toBe(false);
    setAppSetting('anthropic_api_key', CLAUDE_KEY);
    setAppSetting('ingest_vision_calls_per_day', '100');
    expect(isAnthropicVisionConfigured()).toBe(true);
    // Firm-private Vault scans go to Claude only when that tool's Engine is set to Claude.
    expect(isAnthropicVisionConfigured('vault_ocr')).toBe(false);

    const calls: SeenCall[] = [];
    captureFetch(calls);
    const out = await callAnthropicVisionExtraction({
      base64Data: Buffer.from('fake-png').toString('base64'),
      mimeType: 'image/png',
      userPrompt: 'Read it'
    });
    expect(out).toBe('{"ok":true}');
    expect(calls[0].url).toBe('https://api.anthropic.com/v1/messages');
    expect(calls[0].headers['x-api-key']).toBe(CLAUDE_KEY);
    expect(calls[0].body.model).toBe('claude-sonnet-5-5');

    setTextAiToolModels({ vision_ocr: { provider: 'gemini' } });
    expect(isAnthropicVisionConfigured()).toBe(false);
    setTextAiToolModels({ vision_ocr: { provider: 'text_ai', model: 'deepseek-flash' } });
    expect(isAnthropicVisionConfigured()).toBe(false);
    setTextAiToolModels({ vault_ocr: { provider: 'claude' } });
    expect(isAnthropicVisionConfigured('vault_ocr')).toBe(true);
  });

  it('drops a DeepSeek model left on a tool when its Engine is switched to Claude', () => {
    setAppSetting('anthropic_api_key', CLAUDE_KEY);
    setTextAiToolModels({
      proposal_studio: { provider: 'claude', model: 'deepseek-v4-pro', fallbackModel: 'deepseek-flash' }
    });
    const cfg = resolveTextAiConfigForTool('proposal_studio');
    expect(cfg.model).toBe('claude-sonnet-5-5');
    expect(cfg.candidateModels).toEqual(['claude-sonnet-5-5']);
    expect(cfg.hasExplicitModel).toBe(false);
  });

  it("keeps the Anthropic format on DeepSeek's own /anthropic endpoint", () => {
    setAppSetting('deepseek_api_key', DEEPSEEK_KEY);
    setAppSetting('deepseek_base_url', 'https://api.deepseek.com/anthropic');
    setTextAiToolModels({ proposal_studio: { protocol: 'anthropic' } });
    expect(resolveTextAiConfigForTool('proposal_studio').protocol).toBe('anthropic');
  });

  it('spends the AI text budget only when the tool can reach an engine', () => {
    setAppSetting('anthropic_api_key', CLAUDE_KEY);
    expect(hasTextAiEngine('tender_summary')).toBe(false);
    setTextAiToolModels({ tender_summary: { provider: 'claude' } });
    expect(hasTextAiEngine('tender_summary')).toBe(true);
    setAppSetting('gemini_api_key', 'AIza-test');
    setTextAiToolModels({ tender_summary: { provider: 'text_ai' } });
    expect(hasTextAiEngine('tender_summary')).toBe(false);
    setTextAiToolModels({});
    expect(hasTextAiEngine('tender_summary')).toBe(true);
  });

  it('picks up an env-only Anthropic Text AI setup as the Claude key and explains Remove key', async () => {
    const saved = { url: process.env.DEEPSEEK_BASE_URL, key: process.env.DEEPSEEK_API_KEY };
    try {
      process.env.DEEPSEEK_BASE_URL = 'https://api.anthropic.com/v1';
      process.env.DEEPSEEK_API_KEY = CLAUDE_KEY;
      expect(getAnthropicConfig()).toMatchObject({ apiKey: CLAUDE_KEY, keySource: 'text_ai' });
      setAppSetting('anthropic_api_key', 'sk-ant-own');
      const removed = await request(app).post('/api/ai/anthropic-config').send({ apiKey: '' });
      expect(removed.body).toMatchObject({ configured: true, keySource: 'text_ai' });
      expect(removed.body.message).toContain('still uses the Text AI engine key');
    } finally {
      for (const [name, value] of [
        ['DEEPSEEK_BASE_URL', saved.url],
        ['DEEPSEEK_API_KEY', saved.key]
      ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it('tests the Claude engine with its own key from /api/ai/test', async () => {
    setAppSetting('deepseek_api_key', DEEPSEEK_KEY);
    const noKey = await testAiModel({ provider: 'claude' });
    expect(noKey).toMatchObject({ ok: false, message: 'Save a Claude API key first.' });

    setAppSetting('anthropic_api_key', CLAUDE_KEY);
    const calls: SeenCall[] = [];
    captureFetch(calls);
    const res = await request(app).post('/api/ai/test').send({ provider: 'claude', model: 'claude-haiku-5-5' });
    expect(res.body).toMatchObject({ ok: true, protocol: 'anthropic', model: 'claude-haiku-5-5' });
    expect(calls[0].url).toBe('https://api.anthropic.com/v1/messages');
    expect(calls[0].headers['x-api-key']).toBe(CLAUDE_KEY);
  });
});
