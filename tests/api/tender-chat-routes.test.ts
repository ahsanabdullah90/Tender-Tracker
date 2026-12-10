import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../server.js';
import { db, DOSSIERS_DIR, initDatabase, setAppSetting } from '../../src/server/db/index.js';
import { resetTextAiCooldownForTests, setTextAiFetchForTests } from '../../src/server/services/textAiClient.js';
import { makePdf } from '../fixtures/documents/buildFixtures.js';

const ID = 't-chat-route-1';
const SETTING_KEYS = ['anthropic_api_key', 'deepseek_api_key', 'text_ai_tool_models', 'ingest_ai_text_calls_per_day'];

interface SentAnthropicBody {
  system?: unknown;
  messages: { role: string; content: { type: string; text: string }[] | string }[];
  temperature?: number;
}

function addTenderWithRfp() {
  const dir = path.join(DOSSIERS_DIR, ID);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'RFP.pdf'),
    makePdf(['The bid security shall be two percent of the bid price, as a bank guarantee.'])
  );
  const dossiers = [
    {
      label: 'RFP',
      originalName: 'RFP.pdf',
      localPath: `/api/dossiers/${ID}/RFP.pdf`,
      originalUrl: 'https://example.com/rfp.pdf',
      mimeType: 'application/pdf',
      sha256: 'route-h1'
    }
  ];
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url,
                          pipeline_status, ingestion_status, cached_dossiers)
     VALUES (?, ?, 'School repairs', 'Works Department', 'sppra', 'SPPRA', 'https://example.com/r',
             'New Opportunity', 'ready', ?)`
  ).run(ID, ID, JSON.stringify(dossiers));
}

describe('Tender chat routes', () => {
  const app = createApp();
  const sent: SentAnthropicBody[] = [];
  const cleanup = () => {
    db.prepare('DELETE FROM tenders WHERE id = ?').run(ID);
    db.prepare(`DELETE FROM app_settings WHERE key IN (${SETTING_KEYS.map(() => '?').join(',')})`).run(...SETTING_KEYS);
    db.prepare(`DELETE FROM app_settings WHERE key LIKE 'ingest_ai_text_calls_2%'`).run();
    fs.rmSync(path.join(DOSSIERS_DIR, ID), { recursive: true, force: true });
    setTextAiFetchForTests(null);
    resetTextAiCooldownForTests();
    sent.length = 0;
  };
  beforeEach(() => {
    initDatabase();
    cleanup();
    addTenderWithRfp();
    setTextAiFetchForTests(async (_url, init) => {
      sent.push(JSON.parse(String(init.body)) as SentAnthropicBody);
      return new Response(
        JSON.stringify({
          content: [{ type: 'text', text: 'Bid security is 2% of the bid price (RFP.pdf p.1).' }],
          usage: { input_tokens: 900, cache_read_input_tokens: 0, output_tokens: 20 }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
  });
  afterEach(cleanup);

  it('explains when no AI is connected', async () => {
    const res = await request(app).post(`/api/tenders/${ID}/chat`).send({ question: 'Bid security?' });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/Connect Claude or DeepSeek/);
  });

  it('answers each question standalone on Claude Haiku, saves it with citations, lists and clears', async () => {
    setAppSetting('anthropic_api_key', 'sk-ant-chat-test');
    const first = await request(app).post(`/api/tenders/${ID}/chat`).send({ question: 'What is the bid security?' });
    expect(first.status).toBe(200);
    expect(first.body.message).toMatchObject({
      question: 'What is the bid security?',
      citations: [{ file: 'RFP.pdf', page: 1 }],
      model: 'claude-haiku-5-5',
      mode: 'full'
    });
    await request(app).post(`/api/tenders/${ID}/chat`).send({ question: 'Who is the client?' });

    // The second request carries only its own question: no earlier chat, and the documents as a cached prefix.
    expect(sent).toHaveLength(2);
    expect(sent[1].messages).toHaveLength(1);
    const content = JSON.stringify(sent[1].messages[0].content);
    expect(content).toContain('[RFP.pdf p.1]');
    expect(content).toContain('cache_control');
    expect(content).not.toContain('What is the bid security?');
    expect(sent[1].temperature).toBeUndefined();

    const thread = await request(app).get(`/api/tenders/${ID}/chat`);
    expect(thread.body.hasDocuments).toBe(true);
    expect(thread.body.messages.map((m: { question: string }) => m.question)).toEqual([
      'What is the bid security?',
      'Who is the client?'
    ]);

    expect((await request(app).delete(`/api/tenders/${ID}/chat`)).body).toEqual({ success: true, deleted: 2 });
    expect((await request(app).get(`/api/tenders/${ID}/chat`)).body.messages).toEqual([]);
  });

  it('validates the question, reports a spent budget, and 404s an unknown tender', async () => {
    setAppSetting('anthropic_api_key', 'sk-ant-chat-test');
    expect((await request(app).post(`/api/tenders/${ID}/chat`).send({ question: '  ' })).status).toBe(400);
    expect(
      (
        await request(app)
          .post(`/api/tenders/${ID}/chat`)
          .send({ question: 'x'.repeat(2001) })
      ).status
    ).toBe(400);
    setAppSetting('ingest_ai_text_calls_per_day', '0');
    expect((await request(app).post(`/api/tenders/${ID}/chat`).send({ question: 'Fee?' })).status).toBe(429);
    expect((await request(app).get('/api/tenders/nope/chat')).status).toBe(404);
    expect((await request(app).post('/api/tenders/nope/chat').send({ question: 'Fee?' })).status).toBe(404);
  });
});
