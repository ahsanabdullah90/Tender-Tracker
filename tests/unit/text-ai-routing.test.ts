import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server.js';
import {
  db,
  getSavedTextAiToolModels,
  getTextAiToolModels,
  initDatabase,
  resolveTextAiConfigForTool,
  setAppSetting,
  setTextAiToolModels
} from '../../src/server/db/index.js';
import {
  callTextAiCompletionDetailed,
  isTextAiModelInCooldown,
  resetTextAiCooldownForTests,
  setTextAiFetchForTests
} from '../../src/server/services/textAiClient.js';
import { listAiModels, testAiConnection } from '../../src/server/services/aiConnectionTest.js';
import { RECOMMENDED_TOOL_ROUTING } from '../../src/shared/aiTools.js';

describe('Per-tool Text AI routing, failover, cooldowns & endpoints', () => {
  const app = createApp();

  const clearAiSettings = () => {
    db.prepare(
      "DELETE FROM app_settings WHERE key IN ('deepseek_api_key', 'deepseek_model', 'openai_compat_api_key', 'openai_compat_base_url', 'openai_compat_model', 'text_ai_tool_models', 'gemini_api_key')"
    ).run();
  };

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
    vi.restoreAllMocks();
  });

  it('sanitizes toolModels in aiConfigRepo and builds per-feature candidate models', () => {
    setAppSetting('deepseek_api_key', 'sk-test-routing');
    setAppSetting('deepseek_model', 'deepseek-flash');

    const saved = setTextAiToolModels({
      proposal_studio: { model: ' deepseek-v4-pro ', fallbackModel: 'deepseek-flash' },
      gap_analysis: { model: 'deepseek-v4-pro', provider: 'auto', protocol: 'anthropic' },
      // @ts-expect-error testing runtime sanitization of unknown keys
      unknown_tool: { model: 'ignored' }
    });

    expect(saved).toEqual({
      proposal_studio: { model: 'deepseek-v4-pro', fallbackModel: 'deepseek-flash' },
      gap_analysis: { model: 'deepseek-v4-pro', provider: 'auto', protocol: 'anthropic' }
    });
    expect(getSavedTextAiToolModels()).toEqual(saved);
    // Unsaved features whose recommended AI is connected (DeepSeek here) take the recommended routing.
    expect(getTextAiToolModels()).toEqual({
      ...saved,
      auto_brief: RECOMMENDED_TOOL_ROUTING.auto_brief,
      scraper_heal: RECOMMENDED_TOOL_ROUTING.scraper_heal
    });

    const proposalCfg = resolveTextAiConfigForTool('proposal_studio');
    expect(proposalCfg.model).toBe('deepseek-v4-pro');
    expect(proposalCfg.candidateModels).toEqual(['deepseek-v4-pro', 'deepseek-flash']);
    expect(proposalCfg.hasExplicitModel).toBe(true);

    const summaryCfg = resolveTextAiConfigForTool('tender_summary');
    expect(summaryCfg.model).toBe('deepseek-flash');
    expect(summaryCfg.candidateModels).toEqual(['deepseek-flash']);
    expect(summaryCfg.hasExplicitModel).toBe(false);
  });

  it('isolates cooldowns per model and fails over from primary to fallback model', async () => {
    setAppSetting('deepseek_api_key', 'sk-test-failover');
    setAppSetting('deepseek_model', 'deepseek-flash');
    setTextAiToolModels({
      proposal_studio: { model: 'deepseek-v4-pro', fallbackModel: 'deepseek-flash' }
    });

    const calledModels: string[] = [];
    setTextAiFetchForTests(async (_url, init) => {
      const body = JSON.parse(String(init.body)) as { model: string };
      calledModels.push(body.model);
      if (body.model === 'deepseek-v4-pro') {
        return new Response('rate limited', { status: 429 });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Drafted via fallback' } }],
          usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 60, completion_tokens: 20 }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const res = await callTextAiCompletionDetailed({
      userPrompt: 'Draft proposal section',
      privacyClass: 'firm_private',
      toolId: 'proposal_studio'
    });

    expect(calledModels).toEqual(['deepseek-v4-pro', 'deepseek-flash']);
    expect(res).toEqual({
      text: 'Drafted via fallback',
      model: 'deepseek-flash',
      protocol: 'openai',
      usage: { promptTokens: 100, cacheHitTokens: 60, completionTokens: 20 }
    });
    expect(isTextAiModelInCooldown('deepseek-v4-pro')).toBe(true);
    expect(isTextAiModelInCooldown('deepseek-flash')).toBe(false);

    // Next call to proposal_studio skips cooled-down deepseek-v4-pro directly
    const second = await callTextAiCompletionDetailed({
      userPrompt: 'Draft again',
      privacyClass: 'firm_private',
      toolId: 'proposal_studio'
    });
    expect(second?.model).toBe('deepseek-flash');
    expect(calledModels).toEqual(['deepseek-v4-pro', 'deepseek-flash', 'deepseek-flash']);
  });

  it('supports explicit Anthropic protocol override on mixed gateways like OpenCode Go', async () => {
    setAppSetting('openai_compat_api_key', 'sk-opencode-go');
    setAppSetting('openai_compat_base_url', 'https://opencode.ai/zen/go/v1');
    setAppSetting('openai_compat_model', 'deepseek-v4.1-flash');
    setTextAiToolModels({
      proposal_studio: { provider: 'openai_compat', model: 'qwen-coder-anthropic', protocol: 'anthropic' }
    });

    let seenUrl = '';
    let seenHeaders: Record<string, string> = {};
    setTextAiFetchForTests(async (url, init) => {
      seenUrl = url;
      seenHeaders = init.headers as Record<string, string>;
      return new Response(JSON.stringify({ content: [{ type: 'text', text: 'Anthropic format OK' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    const res = await callTextAiCompletionDetailed({
      systemPrompt: 'System rules',
      userPrompt: 'Hello',
      privacyClass: 'firm_private',
      toolId: 'proposal_studio'
    });

    expect(seenUrl).toBe('https://opencode.ai/zen/go/v1/messages');
    expect(seenHeaders['x-api-key']).toBe('sk-opencode-go');
    expect(res?.text).toBe('Anthropic format OK');
    expect(res?.protocol).toBe('anthropic');
  });

  it('lists gateway models safely and rejects SSRF URLs in listAiModels', async () => {
    const noKey = await listAiModels('openai_compat');
    expect(noKey.ok).toBe(false);

    setAppSetting('openai_compat_api_key', 'sk-models-key');
    setAppSetting('openai_compat_base_url', 'https://openrouter.ai/api/v1');
    const ssrf = await listAiModels('openai_compat', 'http://127.0.0.1:9999/v1');
    expect(ssrf.ok).toBe(false);

    setTextAiFetchForTests(async url => {
      expect(url).toBe('https://opencode.ai/zen/go/v1/models');
      return new Response(
        JSON.stringify({ data: [{ id: 'kimi-k3' }, { id: 'deepseek-v4.1-flash' }, { id: 'kimi-k3' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const listed = await listAiModels('openai_compat', 'https://opencode.ai/zen/go/v1');
    expect(listed).toEqual({
      ok: true,
      baseUrl: 'https://opencode.ai/zen/go/v1',
      models: ['deepseek-v4.1-flash', 'kimi-k3']
    });
  });

  it('probes text and vision models via testAiConnection and exposes /api/ai/* + /api/storage routes', async () => {
    setTextAiFetchForTests(async (_url, init) => {
      const body = JSON.parse(String(init.body)) as { messages?: Array<{ content: unknown }> };
      const isVision = Array.isArray(body.messages?.[0]?.content);
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: isVision ? '{"ok":true}' : 'OK' } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const saveRes = await request(app)
      .post('/api/ai/connection')
      .send({ provider: 'deepseek', apiKey: 'sk-route-test-1234', model: 'deepseek-flash' });
    expect(saveRes.status).toBe(200);
    expect(saveRes.body.connection).toMatchObject({ configured: true, model: 'deepseek-flash', status: 'connected' });

    const routesRes = await request(app)
      .post('/api/ai/tool-models')
      .send({
        toolModels: {
          proposal_studio: { model: 'deepseek-v4-pro', fallbackModel: 'deepseek-flash' },
          vision_ocr: { model: 'deepseek-flash', provider: 'deepseek' }
        }
      });
    expect(routesRes.status).toBe(200);
    expect(routesRes.body.toolModels.proposal_studio.model).toBe('deepseek-v4-pro');

    const badToolRes = await request(app)
      .post('/api/ai/tool-models')
      .send({ toolModels: { bogus_tool: { model: 'x' } } });
    expect(badToolRes.status).toBe(400);

    const statusRes = await request(app).get('/api/ai/status');
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.toolModels.proposal_studio.model).toBe('deepseek-v4-pro');
    expect(statusRes.body.openai_vision.configured).toBe(true);

    const storageRes = await request(app).get('/api/storage');
    expect(storageRes.status).toBe(200);
    expect(storageRes.body.ai_connections.deepseek.model).toBe('deepseek-flash');
    expect(storageRes.body.ai_tool_models.proposal_studio.model).toBe('deepseek-v4-pro');
    expect(storageRes.body.openai_vision.configured).toBe(true);

    const probeText = await request(app)
      .post('/api/ai/test')
      .send({ provider: 'deepseek', model: 'deepseek-v4-pro', mode: 'text' });
    expect(probeText.status).toBe(200);
    expect(probeText.body.ok).toBe(true);

    const probeVision = await request(app)
      .post('/api/ai/test')
      .send({ provider: 'deepseek', model: 'deepseek-flash', mode: 'vision' });
    expect(probeVision.status).toBe(200);
    expect(probeVision.body.ok).toBe(true);

    const directProbe = await testAiConnection({ provider: 'deepseek', model: 'deepseek-flash', mode: 'vision' });
    expect(directProbe.ok).toBe(true);
  });
});
