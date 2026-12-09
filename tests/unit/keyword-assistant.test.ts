import { beforeEach, describe, expect, it, vi } from 'vitest';

const generateWithFallback = vi.fn();
vi.mock('../../src/server/services/geminiClient.js', () => ({
  CANDIDATE_MODELS: ['gemini-flash-lite-latest', 'gemini-3.1-flash-lite', 'gemini-3.5-flash'],
  getAiClient: vi.fn(() => ({})),
  generateWithFallback: (...args: unknown[]) => generateWithFallback(...args),
  allGeminiModelsCoolingDown: vi.fn(() => false),
  resetModelCooldownsForTests: vi.fn()
}));

import { db, initDatabase, setAppSetting } from '../../src/server/db/index.js';
import { keywordRoot } from '../../src/shared/keywordUtils.js';
import {
  KEYWORD_ASSIST_CACHE_PREFIX,
  KEYWORD_ASSIST_MODELS,
  buildKeywordCacheKey,
  normalizeSuggestedWord,
  parseKeywordSuggestions,
  parseStarterSuggestion,
  pruneKeywordCache,
  suggestKeywords
} from '../../src/server/services/keywordAssistant.js';
import { getDailyKeywordUsage, updateIngestBudgetSettings } from '../../src/server/services/ingestBudget.js';

function insertTender(
  id: string,
  title: string,
  tracks: string[],
  status = 'New Opportunity',
  matchedKeywords: string[] = [],
  ingestionStatus = 'ready'
) {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, portal_id, portal_name, title, organization, direct_url,
       domain_tracks, matched_keywords, pipeline_status, ingestion_status)
     VALUES (?, ?, 'epms_ppra', 'Federal PPRA', ?, 'WAPDA', 'https://example.com/t', ?, ?, ?, ?)`
  ).run(id, id, title, JSON.stringify(tracks), JSON.stringify(matchedKeywords), status, ingestionStatus);
}

const reply = (suggestions: { word: string; reason: string }[]) => JSON.stringify({ suggestions });

describe('keywordAssistant (AI keyword suggestions)', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM tenders').run();
    db.prepare(
      "DELETE FROM app_settings WHERE key LIKE 'ai_keyword%' OR key LIKE 'ingest_ai_text_calls%' OR key IN ('gemini_api_key', 'deepseek_api_key', 'text_ai_tool_models', 'text_ai_fallback_model')"
    ).run();
    setAppSetting('gemini_api_key', 'AIzaTestKeyForKeywordAssist');
    generateWithFallback.mockReset();
  });

  it('normalises and parses model output, dropping junk', () => {
    expect(normalizeSuggestedWord('  "Net  metering". ')).toBe('Net metering');
    expect(normalizeSuggestedWord('x')).toBeNull();
    expect(normalizeSuggestedWord('a b c d e f')).toBeNull();
    expect(normalizeSuggestedWord('---')).toBeNull();
    expect(
      parseKeywordSuggestions('```json\n{"suggestions":[{"word":"PV","reason":"acronym"},{"word":7}]}\n```')
    ).toEqual([{ word: 'PV', reason: 'acronym' }]);
    expect(parseKeywordSuggestions('not json')).toEqual([]);
    expect(parseKeywordSuggestions(null)).toEqual([]);
  });

  it('returns no_key and disabled without calling Gemini', async () => {
    setAppSetting('gemini_api_key', null);
    const noKey = await suggestKeywords({ mode: 'words', name: 'Solar', positive: ['solar'], negative: [] });
    expect(noKey.status).toBe('no_key');

    setAppSetting('gemini_api_key', 'AIzaTestKeyForKeywordAssist');
    updateIngestBudgetSettings({ keywordAssistEnabled: false });
    const off = await suggestKeywords({ mode: 'words', name: 'Solar', positive: ['solar'], negative: [] });
    expect(off.status).toBe('disabled');
    expect(generateWithFallback).not.toHaveBeenCalled();
  });

  it('suggests new words with local match counts, uses only Flash-Lite models, and caches the reply', async () => {
    insertTender('t1', 'Installation of photovoltaic system at BHU', ['Solar']);
    insertTender('t2', 'Supply of PV modules and inverters', ['Solar']);
    insertTender('t3', 'Construction of road', ['Roads']);
    generateWithFallback.mockResolvedValue(
      reply([
        { word: 'photovoltaic', reason: 'synonym' },
        { word: 'Solar', reason: 'already there' },
        { word: 'solars', reason: 'plural repeat' },
        { word: 'net metering', reason: 'common phrase' },
        { word: 'PV', reason: 'acronym' }
      ])
    );

    const first = await suggestKeywords({ mode: 'words', name: 'Solar', positive: ['solar'], negative: [] });
    expect(first.status).toBe('ok');
    expect(first.cached).toBe(false);
    expect(first.suggestions.map(s => [s.word, s.matches])).toEqual([
      ['photovoltaic', 1],
      ['PV', 1],
      ['net metering', 0]
    ]);
    expect(first.usage).toEqual({ used: 1, limit: 30 });
    expect(generateWithFallback).toHaveBeenCalledTimes(1);
    const [, params, models] = generateWithFallback.mock.calls[0];
    expect(models).toEqual(KEYWORD_ASSIST_MODELS);
    const prompt = params.contents[0].parts[0].text as string;
    expect(prompt).toContain('Supply of PV modules and inverters');
    expect(prompt).not.toContain('Construction of road');
    expect(prompt).not.toMatch(/urdu/i);

    const second = await suggestKeywords({ mode: 'words', name: 'Solar', positive: ['solar'], negative: [] });
    expect(second.status).toBe('ok');
    expect(second.cached).toBe(true);
    expect(generateWithFallback).toHaveBeenCalledTimes(1);
    expect(getDailyKeywordUsage().used).toBe(1);
  });

  it('stops at the daily cap', async () => {
    updateIngestBudgetSettings({ keywordCallsPerDay: 1 });
    generateWithFallback.mockResolvedValue(reply([{ word: 'inverter', reason: 'equipment' }]));
    expect((await suggestKeywords({ mode: 'words', name: 'Solar', positive: ['a1'], negative: [] })).status).toBe('ok');
    const capped = await suggestKeywords({ mode: 'words', name: 'Solar', positive: ['a2'], negative: [] });
    expect(capped.status).toBe('limit_reached');
    expect(generateWithFallback).toHaveBeenCalledTimes(1);
  });

  it('reports unavailable when Gemini returns nothing, without caching', async () => {
    generateWithFallback.mockResolvedValue(null);
    const res = await suggestKeywords({ mode: 'words', name: 'Solar', positive: ['solar'], negative: [] });
    expect(res.status).toBe('unavailable');
    generateWithFallback.mockResolvedValue(reply([{ word: 'inverter', reason: 'equipment' }]));
    const retry = await suggestKeywords({ mode: 'words', name: 'Solar', positive: ['solar'], negative: [] });
    expect(retry.cached).toBe(false);
    expect(retry.suggestions[0].word).toBe('inverter');
  });

  it('suggests ignore words from Passed tenders and warns when one would hide other tenders', async () => {
    const noPassed = await suggestKeywords({ mode: 'ignore', name: 'IT', positive: ['computer'], negative: [] });
    expect(noPassed.status).toBe('no_passed');
    expect(generateWithFallback).not.toHaveBeenCalled();

    insertTender('p1', 'Printing of computer stationery', ['IT'], 'Passed');
    insertTender('p2', 'Printing and binding of computer forms', ['IT'], 'Passed');
    insertTender('k1', 'Supply of computer printing equipment', ['IT']);
    insertTender('k2', 'Procurement of desktop computers', ['IT']);
    generateWithFallback.mockResolvedValue(
      reply([
        { word: 'stationery', reason: 'office supplies' },
        { word: 'printing', reason: 'print jobs' }
      ])
    );

    const res = await suggestKeywords({ mode: 'ignore', name: 'IT', positive: ['computer'], negative: [] });
    expect(res.status).toBe('ok');
    expect(res.suggestions).toEqual([
      { word: 'stationery', reason: 'office supplies', matches: 1, keptHidden: 0 },
      { word: 'printing', reason: 'print jobs', matches: 2, keptHidden: 1 }
    ]);
    const prompt = generateWithFallback.mock.calls[0][1].contents[0].parts[0].text as string;
    expect(prompt).toContain('PASSED');
    expect(prompt).toContain('Procurement of desktop computers');
  });

  it('keys the cache on the word lists and prunes expired entries', () => {
    const titles = { sample: ['a'], passed: [], kept: [] };
    const a = buildKeywordCacheKey({ mode: 'words', name: 'Solar', positive: ['PV', 'solar'], negative: [] }, titles);
    const b = buildKeywordCacheKey({ mode: 'words', name: 'solar', positive: ['solar', 'pv'], negative: [] }, titles);
    const c = buildKeywordCacheKey({ mode: 'words', name: 'Solar', positive: ['solar'], negative: [] }, titles);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a.startsWith(KEYWORD_ASSIST_CACHE_PREFIX)).toBe(true);

    setAppSetting(`${KEYWORD_ASSIST_CACHE_PREFIX}old`, JSON.stringify({ createdAt: 1, model: null, suggestions: [] }));
    setAppSetting(
      `${KEYWORD_ASSIST_CACHE_PREFIX}new`,
      JSON.stringify({ createdAt: Date.now(), model: null, suggestions: [] })
    );
    expect(pruneKeywordCache()).toBe(1);
    const left = db.prepare("SELECT key FROM app_settings WHERE key LIKE 'ai_keyword_cache:%'").all();
    expect(left).toEqual([{ key: `${KEYWORD_ASSIST_CACHE_PREFIX}new` }]);
  });

  it('catches missed tenders matched only semantically and excludes Passed/exact-keyword tenders', async () => {
    const none = await suggestKeywords({ mode: 'missed', name: 'Solar', positive: ['solar'], negative: [] });
    expect(none.status).toBe('no_missed');
    expect(generateWithFallback).not.toHaveBeenCalled();

    insertTender('m1', 'Supply of photovoltaic panels and battery bank', ['Solar'], 'New Opportunity', [
      '✨ Semantic (66%)'
    ]);
    insertTender('m2', 'Installation of solar inverter for BHU', ['Solar'], 'New Opportunity', ['solar']);
    insertTender('m3', 'Procurement of off-grid hybrid inverter system', ['Solar', 'Energy'], 'Under Review', [
      'energy'
    ]);
    insertTender('m4', 'Passed photovoltaic streetlight tender', ['Solar'], 'Passed', ['✨ Semantic (64%)']);

    generateWithFallback.mockResolvedValue(
      reply([
        { word: 'photovoltaic', reason: 'captures PV notices' },
        { word: 'hybrid inverter', reason: 'catches hybrid systems' },
        { word: 'solar', reason: 'already listed' }
      ])
    );

    const res = await suggestKeywords({ mode: 'missed', name: 'Solar', positive: ['solar'], negative: [] });
    expect(res.status).toBe('ok');
    expect(res.cached).toBe(false);
    expect(res.suggestions).toEqual([
      { word: 'photovoltaic', reason: 'captures PV notices', matches: 1 },
      { word: 'hybrid inverter', reason: 'catches hybrid systems', matches: 1 }
    ]);

    const [, params, models] = generateWithFallback.mock.calls[0];
    expect(models).toEqual(KEYWORD_ASSIST_MODELS);
    const prompt = params.contents[0].parts[0].text as string;
    expect(prompt).toContain('Supply of photovoltaic panels and battery bank');
    expect(prompt).toContain('Procurement of off-grid hybrid inverter system');
    expect(prompt).not.toContain('Installation of solar inverter for BHU');
    expect(prompt).not.toContain('Passed photovoltaic streetlight tender');

    const cached = await suggestKeywords({ mode: 'missed', name: 'Solar', positive: ['solar'], negative: [] });
    expect(cached.cached).toBe(true);
    expect(generateWithFallback).toHaveBeenCalledTimes(1);
  });

  it('starts a domain from a plain-English sentence, counts local hits, and caches by description', async () => {
    insertTender('s1', 'Supply of photovoltaic array and lithium battery storage for schools', []);
    insertTender('s2', 'Supply of solar streetlights for municipal park', []);

    expect(parseStarterSuggestion('invalid')).toEqual({ name: null, suggestions: [], ignoreSuggestions: [] });
    generateWithFallback.mockResolvedValue(
      JSON.stringify({
        name: 'School Solar & Storage',
        suggestions: [
          { word: 'photovoltaic', reason: 'solar technology' },
          { word: 'battery storage', reason: 'storage scope' }
        ],
        ignore_suggestions: [
          { word: 'streetlight', reason: 'excluded in sentence' },
          { word: 'photovoltaic', reason: 'duplicate of positive' }
        ]
      })
    );

    const res = await suggestKeywords({
      mode: 'starter',
      name: '',
      description: 'Solar power and battery storage for schools, excluding streetlights',
      positive: [],
      negative: []
    });
    expect(res.status).toBe('ok');
    expect(res.cached).toBe(false);
    expect(res.suggestedName).toBe('School Solar & Storage');
    expect(res.suggestions).toEqual([
      { word: 'photovoltaic', reason: 'solar technology', matches: 1 },
      { word: 'battery storage', reason: 'storage scope', matches: 1 }
    ]);
    expect(res.ignoreSuggestions).toEqual([{ word: 'streetlight', reason: 'excluded in sentence', matches: 1 }]);

    const [, params, models] = generateWithFallback.mock.calls[0];
    expect(models).toEqual(KEYWORD_ASSIST_MODELS);
    expect(params.contents[0].parts[0].text as string).toContain('excluding streetlights');

    const cached = await suggestKeywords({
      mode: 'starter',
      name: '',
      description: '  Solar power and   battery storage for schools, excluding streetlights ',
      positive: [],
      negative: []
    });
    expect(cached.cached).toBe(true);
    expect(cached.suggestedName).toBe('School Solar & Storage');
    expect(generateWithFallback).toHaveBeenCalledTimes(1);
  });

  it('stems -e/-ies plurals accurately and excludes staging/failed rows from local stats', async () => {
    expect(keywordRoot('modules')).toBe('module');
    expect(keywordRoot('cables')).toBe('cable');
    expect(keywordRoot('batteries')).toBe('battery');
    expect(keywordRoot('switches')).toBe('switch');
    expect(keywordRoot('wireless')).toBe('wireless');
    expect(keywordRoot('solar   panels')).toBe('solar panel');

    insertTender('v1', 'Supply of PV module and inverter', ['Solar'], 'New Opportunity', ['pv']);
    insertTender('v2', 'Hidden staging battery tender', ['Solar'], 'New Opportunity', ['pv'], 'staging');
    insertTender('v3', 'Failed battery tender', ['Solar'], 'New Opportunity', ['pv'], 'failed_verification');

    generateWithFallback.mockResolvedValue(
      reply([
        { word: 'modules', reason: 'plural of existing module' },
        { word: 'battery', reason: 'should ignore staging/failed rows' }
      ])
    );

    const res = await suggestKeywords({ mode: 'words', name: 'Solar', positive: ['module'], negative: [] });
    expect(res.status).toBe('ok');
    expect(res.suggestions).toEqual([{ word: 'battery', reason: 'should ignore staging/failed rows', matches: 0 }]);
    const prompt = generateWithFallback.mock.calls[0][1].contents[0].parts[0].text as string;
    expect(prompt).not.toContain('Hidden staging battery tender');
    expect(prompt).not.toContain('Failed battery tender');
  });
});
