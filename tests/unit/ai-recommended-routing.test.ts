import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  db,
  describeFitEngine,
  getFitEngine,
  getSavedTextAiToolModels,
  getTextAiToolModels,
  hasTextAiKeyForTool,
  initDatabase,
  isAiToolCallAllowedNow,
  isAiToolFallbackAllowedNow,
  planFitCall,
  resolveTextAiConfigForTool,
  setAppSetting,
  setTextAiToolModels
} from '../../src/server/db/index.js';
import { callTextAiCompletionDetailed } from '../../src/server/services/textAiClient.js';
import { resetTextAiCooldownForTests, setTextAiFetchForTests } from '../../src/server/services/textAiState.js';
import { migrateSavedRoutingToHaikuFirst } from '../../src/server/db/schemaChatMigrations.js';
import {
  AI_TOOL_DEFINITIONS,
  CLAUDE_HAIKU_MODEL,
  DEEPSEEK_V4_DEFAULT_MODEL,
  PREVIOUS_RECOMMENDED_ROUTING,
  RECOMMENDED_TOOL_ROUTING,
  describeAiModel
} from '../../src/shared/aiTools.js';

const CLAUDE_KEY = 'sk-ant-routing-key';
const DEEPSEEK_KEY = 'sk-deepseek-routing-key';
const AI_KEYS = ['anthropic_api_key', 'deepseek_api_key', 'gemini_api_key', 'text_ai_tool_models'];
const ENV_KEYS = ['ANTHROPIC_API_KEY', 'DEEPSEEK_API_KEY', 'GEMINI_API_KEY'] as const;

/** Records each request's host; Claude answers with `claudeStatus`, DeepSeek always succeeds. */
function fakeFetch(hosts: string[], claudeStatus = 200) {
  setTextAiFetchForTests(async url => {
    const anthropic = url.includes('anthropic.com');
    hosts.push(anthropic ? 'claude' : 'deepseek');
    if (anthropic && claudeStatus !== 200) return new Response('{}', { status: claudeStatus });
    const payload = anthropic
      ? { content: [{ type: 'text', text: '{"ok":true}' }] }
      : { choices: [{ message: { content: '{"ok":true}' } }] };
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
}

describe('Recommended AI routing and backups across connections', () => {
  const savedEnv: Record<string, string | undefined> = {};
  const clear = () =>
    db.prepare(`DELETE FROM app_settings WHERE key IN (${AI_KEYS.map(() => '?').join(',')})`).run(...AI_KEYS);

  beforeEach(() => {
    initDatabase();
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    resetTextAiCooldownForTests();
    clear();
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    setTextAiFetchForTests(null);
    resetTextAiCooldownForTests();
    clear();
  });

  it('fills in only features with no saved choice, and only once their main AI has a key', () => {
    setAppSetting('deepseek_api_key', DEEPSEEK_KEY);
    setTextAiToolModels({ scraper_heal: { provider: 'auto' }, tender_summary: { provider: 'deepseek' } });
    // Claude has no key yet: every recommended text routing is Claude-led, so unsaved features stay on Auto.
    expect(getTextAiToolModels().proposal_studio).toBeUndefined();
    expect(getTextAiToolModels().auto_brief).toBeUndefined();

    setAppSetting('anthropic_api_key', CLAUDE_KEY);
    const effective = getTextAiToolModels();
    expect(effective.proposal_studio).toEqual(RECOMMENDED_TOOL_ROUTING.proposal_studio);
    expect(effective.tender_fit).toEqual(RECOMMENDED_TOOL_ROUTING.tender_fit);
    expect(effective.auto_brief).toEqual(RECOMMENDED_TOOL_ROUTING.auto_brief);
    expect(effective.tender_chat).toEqual(RECOMMENDED_TOOL_ROUTING.tender_chat);
    // Saved choices, an explicit Auto included, are never replaced, and nothing new is written.
    expect(effective.scraper_heal).toEqual({ provider: 'auto' });
    expect(effective.tender_summary).toEqual({ provider: 'deepseek' });
    expect(getSavedTextAiToolModels()).toEqual({
      scraper_heal: { provider: 'auto' },
      tender_summary: { provider: 'deepseek' }
    });
  });

  it('falls back from Claude to DeepSeek when Claude fails, and uses DeepSeek alone without a Claude key', async () => {
    setAppSetting('deepseek_api_key', DEEPSEEK_KEY);
    setTextAiToolModels({ tender_summary: RECOMMENDED_TOOL_ROUTING.tender_summary! });
    expect(hasTextAiKeyForTool('tender_summary')).toBe(true);

    const noKey: string[] = [];
    fakeFetch(noKey);
    const viaBackup = await callTextAiCompletionDetailed({
      userPrompt: 'Summarize',
      privacyClass: 'public_tender',
      toolId: 'tender_summary'
    });
    expect(noKey).toEqual(['deepseek']);
    expect(viaBackup?.model).toBe('deepseek-flash');

    setAppSetting('anthropic_api_key', CLAUDE_KEY);
    const failing: string[] = [];
    fakeFetch(failing, 503);
    const res = await callTextAiCompletionDetailed({
      userPrompt: 'Summarize',
      privacyClass: 'public_tender',
      toolId: 'tender_summary'
    });
    expect(failing).toEqual(['claude', 'claude', 'deepseek']);
    expect(res?.protocol).toBe('openai');
  });

  it('never lets a firm-private feature fall back outside Claude', async () => {
    setAppSetting('deepseek_api_key', DEEPSEEK_KEY);
    setAppSetting('anthropic_api_key', CLAUDE_KEY);
    setTextAiToolModels({
      proposal_studio: { provider: 'claude', fallbackProvider: 'deepseek', fallbackModel: 'deepseek-flash' },
      vault_extract: { provider: 'deepseek', fallbackProvider: 'claude' }
    });
    expect(resolveTextAiConfigForTool('proposal_studio').fallback).toBeNull();
    expect(resolveTextAiConfigForTool('vault_extract').fallback?.connection).toBe('claude');

    const hosts: string[] = [];
    fakeFetch(hosts, 503);
    const res = await callTextAiCompletionDetailed({
      userPrompt: 'Draft',
      privacyClass: 'firm_private',
      toolId: 'proposal_studio'
    });
    expect(res).toBeNull();
    expect(hosts.every(h => h === 'claude')).toBe(true);
  });

  it('lets the fit check run on Claude any time and keeps its DeepSeek backup for off-peak hours', () => {
    setAppSetting('deepseek_api_key', DEEPSEEK_KEY);
    setAppSetting('anthropic_api_key', CLAUDE_KEY);
    const engine = getFitEngine();
    expect(engine).toMatchObject({ state: 'ok', connection: 'claude', model: 'claude-haiku-5-5', mainReady: true });
    expect(describeFitEngine(engine)).toBe('Claude Haiku (backup: DeepSeek Flash)');
    expect(planFitCall(engine, false)).toEqual({ allowed: true, useMain: true, useBackup: false });
    expect(planFitCall(engine, true)).toEqual({ allowed: true, useMain: true, useBackup: true });

    setTextAiToolModels({ tender_fit: { provider: 'deepseek' } });
    const onDeepSeek = getFitEngine();
    expect(planFitCall(onDeepSeek, false).allowed).toBe(false);
    expect(planFitCall(onDeepSeek, true)).toEqual({ allowed: true, useMain: true, useBackup: false });
    expect(describeAiModel('deepseek', 'deepseek-v4-pro')).toBe('DeepSeek Pro');
  });

  it('puts Claude Haiku first with a DeepSeek Flash backup wherever DeepSeek Flash used to lead', () => {
    const textFeatures = AI_TOOL_DEFINITIONS.filter(t => t.privacyClass === 'public_tender' && !t.isVision);
    for (const tool of textFeatures) {
      expect(RECOMMENDED_TOOL_ROUTING[tool.id], tool.id).toEqual({
        provider: 'claude',
        model: CLAUDE_HAIKU_MODEL,
        fallbackProvider: 'deepseek',
        fallbackModel: DEEPSEEK_V4_DEFAULT_MODEL
      });
    }
    // Firm-private features never get a DeepSeek backup.
    for (const tool of AI_TOOL_DEFINITIONS.filter(t => t.privacyClass === 'firm_private')) {
      expect(RECOMMENDED_TOOL_ROUTING[tool.id]?.fallbackProvider ?? 'claude', tool.id).toBe('claude');
    }
  });

  it('moves a saved old DeepSeek-first default to Haiku-first, and keeps hand-made choices', () => {
    setTextAiToolModels({
      auto_brief: PREVIOUS_RECOMMENDED_ROUTING.auto_brief!,
      scraper_heal: { provider: 'deepseek', model: 'deepseek-v4-pro' }
    });
    expect(migrateSavedRoutingToHaikuFirst(db)).toBe(1);
    expect(getSavedTextAiToolModels()).toEqual({
      auto_brief: RECOMMENDED_TOOL_ROUTING.auto_brief,
      scraper_heal: { provider: 'deepseek', model: 'deepseek-v4-pro' }
    });
    expect(migrateSavedRoutingToHaikuFirst(db)).toBe(0);
  });

  it('keeps an Auto-Brief DeepSeek backup inside off-peak hours while Claude runs any hour', () => {
    setAppSetting('deepseek_api_key', DEEPSEEK_KEY);
    setAppSetting('anthropic_api_key', CLAUDE_KEY);
    const peak = Date.UTC(2026, 11, 10, 6, 0); // 11:00 PKT
    const offPeak = Date.UTC(2026, 11, 10, 20, 0);
    expect(isAiToolCallAllowedNow('auto_brief', peak)).toBe(true);
    expect(isAiToolFallbackAllowedNow('auto_brief', peak)).toBe(false);
    expect(isAiToolFallbackAllowedNow('auto_brief', offPeak)).toBe(true);
  });
});
