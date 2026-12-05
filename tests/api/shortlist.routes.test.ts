import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../../server.js';
import { db, initDatabase, createManualTender, updateTenderStatus, getAppSetting } from '../../src/server/db/index.js';
import { isSealedSecret } from '../../src/server/db/secretCipher.js';
import { __setRerankerPipelineForTests } from '../../src/server/domain/rerankerService.js';

describe('Shortlist & Groq API Routes', () => {
  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM corrigendum_logs').run();
    db.prepare('DELETE FROM pipeline_audit_logs').run();
    db.prepare('DELETE FROM tenders').run();
    db.prepare("DELETE FROM app_settings WHERE key LIKE 'groq_%'").run();
    __setRerankerPipelineForTests(null);
  });

  afterEach(() => {
    __setRerankerPipelineForTests(null);
  });

  it('seals Groq key at rest, masks it in /api/storage, and runs /api/shortlist/run', async () => {
    const app = createApp();

    const cfgRes = await request(app)
      .post('/api/ai/groq-config')
      .send({ apiKey: 'gsk_secret_free_key_998877', model: 'llama-3.3-70b-versatile' });
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.body.configured).toBe(true);
    expect(cfgRes.body.maskedKey).not.toContain('998877');

    // Stored sealed in SQLite (SEC-8)
    const rawRow = db.prepare("SELECT value FROM app_settings WHERE key = 'groq_api_key'").get() as { value: string };
    expect(isSealedSecret(rawRow.value)).toBe(true);
    expect(getAppSetting('groq_api_key')).toBe('gsk_secret_free_key_998877');

    const storageRes = await request(app).get('/api/storage');
    expect(storageRes.status).toBe(200);
    expect(storageRes.body.groq_configured).toBe(true);
    expect(JSON.stringify(storageRes.body)).not.toContain('gsk_secret_free_key_998877');

    // Seed training history + inbox candidate and run local shortlist
    const p1 = createManualTender({ title: 'Solar Rooftop PV System', organization: 'AEDB' });
    updateTenderStatus(p1.id, 'Won');
    const p2 = createManualTender({ title: 'Solar Panels for Schools', organization: 'FDE' });
    updateTenderStatus(p2.id, 'Under Review');
    const inbox = createManualTender({ title: 'Installation of Solar Inverter & Panels', organization: 'KPITB' });

    const runRes = await request(app).post('/api/shortlist/run').send({ mode: 'local', limit: 20 });
    expect(runRes.status).toBe(200);
    expect(runRes.body.report.scored).toBe(1);
    expect(runRes.body.status.inboxScoredCount).toBe(1);

    const statusRes = await request(app).get('/api/shortlist/status');
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.personalTraining.ready).toBe(true);
    expect(statusRes.body.aiProvider.groqConfigured).toBe(true);

    const tenderRes = await request(app).get(`/api/tenders/${inbox.id}`);
    expect(tenderRes.status).toBe(200);
    expect(typeof tenderRes.body.shortlist_score).toBe('number');
  });
});
