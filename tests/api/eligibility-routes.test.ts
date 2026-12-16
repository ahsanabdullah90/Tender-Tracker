import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import {
  db,
  DOSSIERS_DIR,
  getEligibilityQueueCounts,
  initDatabase,
  setAppSetting,
  upsertCompany
} from '../../src/server/db/index.js';
import { resetEligibilityWorkerForTests, runEligibilityBatch } from '../../src/server/runtime/eligibilityWorker.js';
import { resetTextAiCooldownForTests, setTextAiFetchForTests } from '../../src/server/services/textAiState.js';
import { makePdf } from '../fixtures/documents/buildFixtures.js';

const ID = 't-elig-route-1';
const COMPANY = 'comp-elig-route';
const SETTING_KEYS = ['anthropic_api_key', 'deepseek_api_key', 'text_ai_tool_models', 'ingest_ai_text_calls_per_day'];

const AI_ANSWER = {
  clauses: [
    { kind: 'registration', requirement: 'Valid NTN', value: 'NTN', citation: '[RFP.pdf p.1]' },
    { kind: 'pec_category', requirement: 'PEC category C-2', value: 'C-2', citation: '[RFP.pdf p.1]' }
  ],
  jv: { allowed: true, max_partners: 2, lead_share_pct: null, citation: null }
};

function addTender() {
  const dir = path.join(DOSSIERS_DIR, ID);
  fs.mkdirSync(dir, { recursive: true });
  const line =
    'The bidder must hold a valid NTN and a PEC contractor registration of category C-2 or higher, with average annual turnover. ';
  fs.writeFileSync(path.join(dir, 'RFP.pdf'), makePdf(Array.from({ length: 8 }, () => line)));
  const dossiers = [
    {
      label: 'RFP',
      originalName: 'RFP.pdf',
      localPath: `/api/dossiers/${ID}/RFP.pdf`,
      originalUrl: 'https://example.com/rfp.pdf',
      mimeType: 'application/pdf',
      sha256: 'elig-h1'
    }
  ];
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url,
                          pipeline_status, ingestion_status, cached_dossiers, fit_score, extracted_text, closing_date)
     VALUES (?, ?, 'School repairs', 'Works Department', 'sppra', 'SPPRA', 'https://example.com/r',
             'New Opportunity', 'ready', ?, 80, ?, datetime('now', '+20 days'))`
  ).run(ID, ID, JSON.stringify(dossiers), line.repeat(8));
}

describe('RFP eligibility gate (route and background batch)', () => {
  const app = createApp();
  let aiCalls = 0;
  const cleanup = () => {
    db.prepare('DELETE FROM tenders WHERE id = ?').run(ID);
    db.prepare('DELETE FROM companies WHERE id = ?').run(COMPANY);
    db.prepare(`DELETE FROM app_settings WHERE key IN (${SETTING_KEYS.map(() => '?').join(',')})`).run(...SETTING_KEYS);
    db.prepare(`DELETE FROM app_settings WHERE key LIKE 'ingest_ai_text_calls_2%'`).run();
    fs.rmSync(path.join(DOSSIERS_DIR, ID), { recursive: true, force: true });
    setTextAiFetchForTests(null);
    resetTextAiCooldownForTests();
    resetEligibilityWorkerForTests();
    aiCalls = 0;
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
    addTender();
    upsertCompany({
      id: COMPANY,
      legal_name: 'Acme Engineering Pvt Ltd',
      short_name: 'Acme',
      ntn: '1234567-8',
      pec_pseb_regs: 'PEC C-4'
    });
    setTextAiFetchForTests(async () => {
      aiCalls++;
      return new Response(
        JSON.stringify({
          content: [{ type: 'text', text: JSON.stringify(AI_ANSWER) }],
          usage: { input_tokens: 500, cache_read_input_tokens: 0, output_tokens: 80 }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
  });
  afterEach(cleanup);

  it('reads the RFP, saves a knockout-gap verdict and lists it on the tender', async () => {
    setAppSetting('anthropic_api_key', 'sk-ant-elig-test');
    const res = await request(app).post(`/api/tenders/${ID}/eligibility`).send({});
    expect(res.status).toBe(200);
    expect(res.body.eligibility_report.verdict).toBe('knockout_gap');
    expect(res.body.eligibility_report.summary).toContain('Needs PEC C-2; Vault holds C-4');
    expect(res.body.tender.eligibility_status).toBe('knockout_gap');

    const detail = await request(app).get(`/api/tenders/${ID}`);
    expect(detail.body.eligibility_report?.clauses).toHaveLength(2);
  });

  it('re-matches against an updated Vault without calling the AI again, unless refresh is asked', async () => {
    setAppSetting('anthropic_api_key', 'sk-ant-elig-test');
    await request(app).post(`/api/tenders/${ID}/eligibility`).send({});
    expect(aiCalls).toBe(1);
    upsertCompany({
      id: COMPANY,
      legal_name: 'Acme Engineering Pvt Ltd',
      short_name: 'Acme',
      ntn: '1234567-8',
      pec_pseb_regs: 'PEC C-1'
    });
    const again = await request(app).post(`/api/tenders/${ID}/eligibility`).send({});
    expect(again.body.eligibility_report.verdict).toBe('eligible_solo');
    expect(aiCalls).toBe(1);
    await request(app).post(`/api/tenders/${ID}/eligibility`).send({ refresh: true });
    expect(aiCalls).toBe(2);
  });

  it('404s an unknown tender and says so when there is no AI and no brief', async () => {
    expect((await request(app).post('/api/tenders/nope/eligibility').send({})).status).toBe(404);
    const res = await request(app).post(`/api/tenders/${ID}/eligibility`).send({});
    expect(res.status).toBe(200);
    expect(res.body.eligibility_report.verdict).toBe('unclear');
    expect(res.body.eligibility_report.model).toBe('none');
  });

  it('checks waiting high-fit tenders in the background and then stops', async () => {
    expect(getEligibilityQueueCounts().waiting).toBe(1);
    expect(await runEligibilityBatch()).toEqual({ checked: 0, skipped: 'ai_off' });
    setAppSetting('anthropic_api_key', 'sk-ant-elig-test');
    expect(await runEligibilityBatch()).toEqual({ checked: 1 });
    expect(getEligibilityQueueCounts()).toMatchObject({ waiting: 0, checked: 1, knockout: 1 });
    expect(await runEligibilityBatch()).toEqual({ checked: 0 });
    expect(aiCalls).toBe(1);
  });
});
