import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  db,
  initDatabase,
  recordAiUsage,
  setAiDailySpendCapUsd,
  setAppSetting,
  setTextAiToolModels
} from '../../src/server/db/index.js';
import { tryStartAiTextCall } from '../../src/server/services/ingestBudget.js';
import { callTextAiCompletionDetailed } from '../../src/server/services/textAiClient.js';
import { resetTextAiCooldownForTests, setTextAiFetchForTests } from '../../src/server/services/textAiState.js';

/** F2-25: Claude has no daily spend cap; DeepSeek and Gemini keep the shared one. */
describe('Claude calls are not held back by the daily spend cap (F2-25)', () => {
  let claudeCalls = 0;
  let deepseekCalls = 0;
  const cleanup = () => {
    db.prepare('DELETE FROM ai_usage_logs').run();
    setAiDailySpendCapUsd(null);
    setTextAiFetchForTests(null);
    resetTextAiCooldownForTests();
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
    claudeCalls = 0;
    deepseekCalls = 0;
    setAppSetting('anthropic_api_key', 'sk-ant-test');
    setAppSetting('deepseek_api_key', 'sk-ds-test');
    setTextAiToolModels({ tender_chat: { provider: 'claude', model: 'claude-haiku-5-5' } });
    setTextAiFetchForTests(async url => {
      if (String(url).includes('anthropic')) {
        claudeCalls++;
        return new Response(JSON.stringify({ content: [{ type: 'text', text: 'claude answer' }] }), { status: 200 });
      }
      deepseekCalls++;
      return new Response(JSON.stringify({ choices: [{ message: { content: 'deepseek answer' } }] }), { status: 200 });
    });
    // Over the cap with DeepSeek spend (Claude spend would not count).
    setAiDailySpendCapUsd(0.01);
    recordAiUsage({ toolId: 'tender_fit', provider: 'openai', model: 'deepseek-v4-pro', completionTokens: 5_000_000 });
  });
  afterEach(cleanup);

  it('still answers on Claude after DeepSeek has used the cap', async () => {
    const reply = await callTextAiCompletionDetailed({
      userPrompt: 'hello',
      privacyClass: 'public_tender',
      toolId: 'tender_chat'
    });
    expect(reply?.text).toBe('claude answer');
    expect(claudeCalls).toBe(1);
  });

  it('leaves a DeepSeek model waiting, without calling it', async () => {
    const reply = await callTextAiCompletionDetailed({
      userPrompt: 'hello',
      privacyClass: 'public_tender',
      models: ['deepseek-flash'],
      noFallback: true
    });
    expect(reply).toBeNull();
    expect(deepseekCalls).toBe(0);
  });

  it('lets a tool on Claude start an AI text call, and holds back one on DeepSeek', () => {
    expect(tryStartAiTextCall('tender_chat')).toBe(true);
    setTextAiToolModels({ tender_chat: { provider: 'deepseek' } });
    expect(tryStartAiTextCall('tender_chat')).toBe(false);
  });
});
