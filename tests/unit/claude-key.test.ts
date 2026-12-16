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
import { testAiConnection } from '../../src/server/services/aiConnectionTest.js';
import {
  callAnthropicVisionExtraction,
  isAnthropicVisionConfigured
} from '../../src/server/services/visionAiClient.js';
import { callTextAiCompletionDetailed } from '../../src/server/services/textAiClient.js';
import { resetTextAiCooldownForTests, setTextAiFetchForTests } from '../../src/server/services/textAiState.js';

const CLAUDE_KEY = 'sk-ant-dedicated-key-9876';
const DEEPSEEK_KEY = 'sk-deepseek-key-1234';
const AI_KEYS = [
  'anthropic_api_key',
  'anthropic_model',
  'anthropic_workspace_id',
  'deepseek_api_key',
  'deepseek_model',
  'text_ai_tool_models',
  'gemini_api_key',
  'ingest_vision_calls_per_day'
];

interface SeenCall {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown> & { model?: string };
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

describe('Anthropic Claude connection (anthropic_api_key)', () => {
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
    const save = await request(app).post('/api/ai/connection').send({ provider: 'claude', apiKey: CLAUDE_KEY });
    expect(save.status).toBe(200);
    expect(save.body.connection).toMatchObject({
      provider: 'claude',
      configured: true,
      model: 'claude-sonnet-5-5',
      keySource: 'own',
      status: 'connected'
    });
    expect(JSON.stringify(save.body)).not.toContain(CLAUDE_KEY);

    const raw = db.prepare("SELECT value FROM app_settings WHERE key = 'anthropic_api_key'").get() as { value: string };
    expect(isSealedSecret(raw.value)).toBe(true);
    expect(raw.value).not.toContain(CLAUDE_KEY);

    const storage = await request(app).get('/api/storage');
    expect(storage.body.ai_connections.claude).toMatchObject({ configured: true, model: 'claude-sonnet-5-5' });
    expect(storage.body.ai_connections.claude.maskedKey).toBeTruthy();
    const status = await request(app).get('/api/ai/status');
    expect(status.body.connections.claude).toMatchObject({ configured: true, keySource: 'own' });
    expect(JSON.stringify(storage.body) + JSON.stringify(status.body)).not.toContain(CLAUDE_KEY);

    const model = await request(app).post('/api/ai/connection').send({ provider: 'claude', model: 'claude-haiku-5-5' });
    expect(model.body.connection).toMatchObject({ configured: true, model: 'claude-haiku-5-5' });

    const removed = await request(app).post('/api/ai/connection').send({ provider: 'claude', apiKey: '' });
    expect(removed.body.connection).toMatchObject({ configured: false, keySource: null, status: 'not_connected' });

    const bad = await request(app).post('/api/ai/connection').send({ provider: 'claude', model: 42 });
    expect(bad.status).toBe(400);
    const unknown = await request(app).post('/api/ai/connection').send({ provider: 'text_ai', apiKey: 'x' });
    expect(unknown.status).toBe(400);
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

  it('never sends DEEPSEEK_API_KEY to DeepSeek when the retired DEEPSEEK_BASE_URL points elsewhere', () => {
    const saved = { url: process.env.DEEPSEEK_BASE_URL, key: process.env.DEEPSEEK_API_KEY };
    try {
      process.env.DEEPSEEK_API_KEY = CLAUDE_KEY;
      process.env.DEEPSEEK_BASE_URL = 'https://api.anthropic.com/v1';
      expect(getDeepSeekApiKey()).toBeNull();
      process.env.DEEPSEEK_BASE_URL = 'https://api.deepseek.com/v1';
      expect(getDeepSeekApiKey()).toBe(CLAUDE_KEY);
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

  it('routes a Claude-engine tool to api.anthropic.com with the Claude key while others stay on DeepSeek', async () => {
    setAppSetting('deepseek_api_key', DEEPSEEK_KEY);
    setAppSetting('anthropic_api_key', CLAUDE_KEY);
    setTextAiToolModels({
      proposal_studio: { provider: 'claude' },
      gap_analysis: { provider: 'claude', model: 'claude-opus-5-5' },
      tender_summary: { provider: 'auto' }
    });

    const proposalCfg = resolveTextAiConfigForTool('proposal_studio');
    expect(proposalCfg).toMatchObject({
      apiKey: CLAUDE_KEY,
      protocol: 'anthropic',
      model: 'claude-sonnet-5-5',
      connection: 'claude'
    });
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

  it('saves the Anthropic workspace ID and sends it only to anthropic.com', async () => {
    const bad = await request(app).post('/api/ai/connection').send({ provider: 'claude', workspaceId: 'nope' });
    expect(bad.status).toBe(400);
    const save = await request(app)
      .post('/api/ai/connection')
      .send({ provider: 'claude', apiKey: CLAUDE_KEY, workspaceId: 'wrkspc_01Test' });
    expect(save.status).toBe(200);
    expect(save.body.connection).toMatchObject({ provider: 'claude', workspaceId: 'wrkspc_01Test' });

    const calls: SeenCall[] = [];
    captureFetch(calls);
    const probe = await testAiConnection({ provider: 'claude', model: 'claude-haiku-5-5' });
    expect(probe.ok).toBe(true);
    expect(calls[0].headers['anthropic-workspace-id']).toBe('wrkspc_01Test');

    await callTextAiCompletionDetailed(
      { userPrompt: 'Hi', privacyClass: 'public_tender' },
      { apiKey: 'sk-gateway', baseUrl: 'https://gateway.example.com/v1', model: 'claude-x', protocol: 'anthropic' }
    );
    expect(calls[1].headers['anthropic-workspace-id']).toBeUndefined();

    const cleared = await request(app).post('/api/ai/connection').send({ provider: 'claude', workspaceId: '' });
    expect(cleared.body.connection.workspaceId).toBe('');
  });

  it('reports a Claude-routed tool as keyless until a Claude key exists', () => {
    setAppSetting('deepseek_api_key', DEEPSEEK_KEY);
    setTextAiToolModels({ vault_extract: { provider: 'claude' } });
    expect(hasTextAiKeyForTool('vault_extract')).toBe(false);
    expect(hasTextAiKeyForTool('tender_summary')).toBe(true);
    setAppSetting('anthropic_api_key', CLAUDE_KEY);
    expect(hasTextAiKeyForTool('vault_extract')).toBe(true);
  });

  it('keeps firm-private features on Auto on Claude, never DeepSeek (D5-1)', () => {
    setAppSetting('anthropic_api_key', CLAUDE_KEY);
    const firmPrivate = ['proposal_studio', 'gap_analysis', 'vault_extract', 'vault_ocr'] as const;
    // Unsaved, they take the recommended Claude routing; set to Auto by hand, Auto still means Claude.
    for (const toolId of firmPrivate) expect(resolveTextAiConfigForTool(toolId).connection).toBe('claude');
    setTextAiToolModels(Object.fromEntries(firmPrivate.map(id => [id, { provider: 'auto' as const }])));
    for (const toolId of firmPrivate) {
      const cfg = resolveTextAiConfigForTool(toolId);
      expect(cfg.connection).toBe('claude');
      expect(cfg.apiKey).toBe(CLAUDE_KEY);
    }
    expect(isAnthropicVisionConfigured('vault_ocr')).toBe(true);
    // With only a DeepSeek key they stay off instead of falling to DeepSeek.
    setAppSetting('anthropic_api_key', null);
    setAppSetting('deepseek_api_key', DEEPSEEK_KEY);
    for (const toolId of firmPrivate) expect(resolveTextAiConfigForTool(toolId).hasTextRoute).toBe(false);
    expect(isAnthropicVisionConfigured('vault_ocr')).toBe(false);
  });

  it('never sends the DeepSeek key in Anthropic format to api.deepseek.com', async () => {
    setAppSetting('deepseek_api_key', DEEPSEEK_KEY);
    setTextAiToolModels({ proposal_studio: { provider: 'deepseek', protocol: 'anthropic' } });
    expect(resolveTextAiConfigForTool('proposal_studio').protocol).toBe('openai');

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

  it('uses the Claude connection for Vision fallback while Auto text goes to DeepSeek', async () => {
    setAppSetting('deepseek_api_key', DEEPSEEK_KEY);
    expect(isAnthropicVisionConfigured()).toBe(false);
    setAppSetting('anthropic_api_key', CLAUDE_KEY);
    setAppSetting('ingest_vision_calls_per_day', '100');
    expect(isAnthropicVisionConfigured()).toBe(true);
    // Firm-private Vault scans on Auto read through Claude (never DeepSeek) once a Claude key exists.
    setTextAiToolModels({ vault_ocr: { provider: 'auto' } });
    expect(isAnthropicVisionConfigured('vault_ocr')).toBe(true);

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
    expect(calls[0].body).not.toHaveProperty('temperature');

    setTextAiToolModels({ vision_ocr: { provider: 'gemini' } });
    expect(isAnthropicVisionConfigured()).toBe(false);
    setTextAiToolModels({ vision_ocr: { provider: 'deepseek', model: 'deepseek-flash' } });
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

  it('spends the AI text budget only when the tool can reach an engine', () => {
    setAppSetting('anthropic_api_key', CLAUDE_KEY);
    setTextAiToolModels({ tender_summary: { provider: 'auto' } });
    expect(hasTextAiEngine('tender_summary')).toBe(false);
    setTextAiToolModels({ tender_summary: { provider: 'claude' } });
    expect(hasTextAiEngine('tender_summary')).toBe(true);
    setAppSetting('gemini_api_key', 'AIza-test');
    setTextAiToolModels({ tender_summary: { provider: 'deepseek' } });
    expect(hasTextAiEngine('tender_summary')).toBe(false);
    setTextAiToolModels({ tender_summary: { provider: 'auto' } });
    expect(hasTextAiEngine('tender_summary')).toBe(true);
  });

  it('reads a saved "Text AI engine only" choice as DeepSeek', () => {
    setAppSetting('text_ai_tool_models', JSON.stringify({ tender_summary: { provider: 'text_ai' } }));
    expect(resolveTextAiConfigForTool('tender_summary')).toMatchObject({
      provider: 'deepseek',
      connection: 'deepseek'
    });
  });

  it('tests the Claude connection with its own key from /api/ai/test', async () => {
    setAppSetting('deepseek_api_key', DEEPSEEK_KEY);
    const noKey = await testAiConnection({ provider: 'claude' });
    expect(noKey).toMatchObject({ ok: false, message: 'Save an API key first.' });

    setAppSetting('anthropic_api_key', CLAUDE_KEY);
    const calls: SeenCall[] = [];
    captureFetch(calls);
    const res = await request(app).post('/api/ai/test').send({ provider: 'claude', model: 'claude-haiku-5-5' });
    expect(res.body).toMatchObject({ ok: true, protocol: 'anthropic', model: 'claude-haiku-5-5' });
    expect(calls[0].url).toBe('https://api.anthropic.com/v1/messages');
    expect(calls[0].headers['x-api-key']).toBe(CLAUDE_KEY);
  });
});
