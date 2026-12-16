import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db, initDatabase, setAppSetting, setTextAiToolModels } from '../../src/server/db/index.js';
import { extractVaultScanText } from '../../src/server/services/ragService.js';
import { resetTextAiCooldownForTests, setTextAiFetchForTests } from '../../src/server/services/textAiState.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-5';
const OK = (text: string) =>
  new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ text }) }] }), { status: 200 });

/**
 * F2-13: firm scans are read by Claude only (D-5b). The old test for the "backup path" used DeepSeek as the
 * first reader; this one keeps the same promise with Claude as both: when the first Claude model cannot read a
 * scan, the saved Claude backup model does, and nothing is ever sent to DeepSeek.
 */
describe('Firm Vault scan reading: Claude backup path (F2-13)', () => {
  const clear = () => {
    db.prepare(
      `DELETE FROM app_settings WHERE key LIKE 'ai_%' OR key LIKE 'ingest_%' OR key IN ('deepseek_api_key','deepseek_model','anthropic_api_key','anthropic_model','text_ai_tool_models','local_ocr_enabled')`
    ).run();
  };
  let models: string[];
  let urls: string[];

  const record = (handler: (model: string) => Response) =>
    setTextAiFetchForTests(async (url, init) => {
      urls.push(String(url));
      const model = (JSON.parse(String(init.body)) as { model: string }).model;
      models.push(model);
      return handler(model);
    });

  beforeEach(() => {
    initDatabase();
    clear();
    resetTextAiCooldownForTests();
    models = [];
    urls = [];
    setAppSetting('anthropic_api_key', 'sk-ant-vault-backup');
    setAppSetting('anthropic_model', HAIKU);
    setAppSetting('deepseek_api_key', 'sk-ds-vault-backup');
    setAppSetting('local_ocr_enabled', 'false');
    setTextAiToolModels({
      vault_ocr: { provider: 'claude', model: HAIKU, fallbackProvider: 'claude', fallbackModel: SONNET }
    });
  });

  afterEach(() => {
    setTextAiFetchForTests(null);
    resetTextAiCooldownForTests();
    clear();
  });

  it('reads the scan with the Claude backup model when the first model is rejected', async () => {
    record(model => (model === HAIKU ? new Response('{"error":"rejected"}', { status: 400 }) : OK('NTN 1234567-8')));
    const text = await extractVaultScanText(PNG, 'image/png');
    expect(text).toBe('NTN 1234567-8');
    expect(models).toEqual([HAIKU, SONNET]);
  });

  it('tries the Claude backup model when the first reply has no text', async () => {
    record(model =>
      model === HAIKU ? new Response(JSON.stringify({ content: [] }), { status: 200 }) : OK('PEC C-3 valid to 2027')
    );
    expect(await extractVaultScanText(PNG, 'image/png')).toBe('PEC C-3 valid to 2027');
    expect(models).toEqual([HAIKU, SONNET]);
  });

  it('never sends the scan to DeepSeek, even when both Claude models fail', async () => {
    record(() => new Response('{"error":"down"}', { status: 400 }));
    expect(await extractVaultScanText(PNG, 'image/png')).toBe('');
    expect(models).toEqual([HAIKU, SONNET]);
    expect(urls.some(u => u.includes('deepseek'))).toBe(false);
  });
});
