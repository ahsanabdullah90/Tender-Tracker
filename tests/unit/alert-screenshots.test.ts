import fs from 'fs';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { createApp } from '../../server.js';
import {
  db,
  deleteTenders,
  getAlert,
  initDatabase,
  proposeLaterDeadline,
  updatePortalHealth
} from '../../src/server/db/index.js';
import { alertScreenshotPath } from '../../src/server/domain/paths.js';
import {
  captureAlertScreenshot,
  screenshotTargetUrl,
  setAlertScreenshotLauncherForTests,
  startAlertScreenshots,
  stopAlertScreenshots,
  whenAlertScreenshotsIdle
} from '../../src/server/runtime/alertScreenshots.js';

const ID = 't-alert-shot-1';
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

/** A stand-in for headless Chromium: records the page it was sent to. */
function fakeBrowser(
  visited: string[],
  opts: { hang?: boolean; fail?: boolean; status?: number; title?: string; content?: string } = {}
): Browser {
  const page = {
    goto: async (url: string) => {
      visited.push(url);
      if (opts.fail) throw new Error('net::ERR_CONNECTION_RESET');
      if (opts.hang) await new Promise(resolve => setTimeout(resolve, 200));
      return opts.status !== undefined ? { status: () => opts.status } : undefined;
    },
    title: async () => opts.title ?? '',
    content: async () => opts.content ?? '',
    waitForTimeout: async () => undefined,
    screenshot: async () => PNG
  };
  return {
    newContext: async () => ({ newPage: async () => page }),
    close: async () => undefined
  } as unknown as Browser;
}

function addTender(dossiers: unknown[] = [], directUrl = 'https://eproc.punjab.gov.pk/tender/77') {
  db.prepare(
    `INSERT INTO tenders (id, canonical_id, title, organization, portal_id, portal_name, direct_url, pipeline_status,
                          ingestion_status, closing_date, closing_date_formatted, cached_dossiers)
     VALUES (?, ?, 'Hospital equipment', 'Health Department', 'punjab_eproc', 'Punjab PPRA', ?, 'Watching', 'ready',
             '2027-03-01T06:00:00.000Z', '1 Mar 2027, 11:00 AM PKT', ?)`
  ).run(ID, ID, directUrl, JSON.stringify(dossiers));
}

function newAlert(): string {
  proposeLaterDeadline(ID, '2027-03-10T06:00:00.000Z', '10 Mar 2027, 11:00 AM PKT', '1 Mar 2027, 11:00 AM PKT');
  return (db.prepare('SELECT id FROM corrigendum_logs WHERE tender_id = ?').get(ID) as { id: string }).id;
}

describe('Alerts portal screenshots', () => {
  const visited: string[] = [];

  beforeEach(() => {
    initDatabase();
    db.prepare('DELETE FROM corrigendum_logs WHERE tender_id = ?').run(ID);
    db.prepare('DELETE FROM tenders WHERE id = ?').run(ID);
    visited.length = 0;
    setAlertScreenshotLauncherForTests(async () => fakeBrowser(visited));
  });
  afterEach(() => {
    stopAlertScreenshots();
    setAlertScreenshotLauncherForTests(null);
  });

  it('photographs the portal page of a new alert with no notice file, and serves it', async () => {
    addTender();
    startAlertScreenshots();
    const alertId = newAlert();
    await new Promise(resolve => setImmediate(resolve));
    await whenAlertScreenshotsIdle();

    expect(visited).toEqual(['https://eproc.punjab.gov.pk/tender/77']);
    const file = alertScreenshotPath(ID, alertId)!;
    expect(fs.existsSync(file)).toBe(true);
    expect(getAlert(alertId)!.screenshot_url).toBe(`/api/alerts/${alertId}/screenshot`);

    const app = createApp();
    const res = await request(app).get(`/api/alerts/${alertId}/screenshot`).expect(200);
    expect(res.headers['content-type']).toContain('image/png');
    await request(app).get('/api/alerts/nope/screenshot').expect(404);

    // Purging the tender's files (delete, slimming) removes the screenshot with them.
    deleteTenders([ID], 'user');
    expect(fs.existsSync(file)).toBe(false);
  });

  it('skips alerts that already have a notice file', async () => {
    addTender([{ label: 'Corrigendum 1', localPath: `/api/dossiers/${ID}/c.pdf`, docType: 'corrigendum' }]);
    const alertId = newAlert();
    expect(await captureAlertScreenshot(alertId)).toBe('skipped');
    expect(visited).toEqual([]);
    expect(getAlert(alertId)!.screenshot_url).toBeNull();
  });

  it('fails soft: a portal error or a page that takes too long leaves no picture and no error', async () => {
    addTender();
    const alertId = newAlert();
    setAlertScreenshotLauncherForTests(async () => fakeBrowser(visited, { fail: true }));
    expect(await captureAlertScreenshot(alertId)).toBe('failed');
    setAlertScreenshotLauncherForTests(async () => fakeBrowser(visited, { hang: true }));
    expect(await captureAlertScreenshot(alertId, { timeoutMs: 20 })).toBe('failed');
    setAlertScreenshotLauncherForTests(async () => {
      throw new Error('Playwright Chromium not available');
    });
    expect(await captureAlertScreenshot(alertId)).toBe('failed');
    expect(fs.existsSync(alertScreenshotPath(ID, alertId)!)).toBe(false);
  });

  it('uses the portal tender list when the tender link is a file', () => {
    expect(screenshotTargetUrl('https://x.gov.pk/notice.pdf', 'punjab_eproc')).toMatch(/^https:\/\/eproc\.punjab/);
    expect(screenshotTargetUrl('http://127.0.0.1/admin', 'unknown')).toBeNull();
    expect(alertScreenshotPath('../etc', 'a')).toBeNull();
  });

  it('discards HTTP >= 400 and Cloudflare/FortiWeb blocked pages without saving a screenshot', async () => {
    addTender();
    const alertId = newAlert();

    setAlertScreenshotLauncherForTests(async () => fakeBrowser(visited, { status: 403, title: '403 Forbidden' }));
    expect(await captureAlertScreenshot(alertId)).toBe('skipped');
    expect(fs.existsSync(alertScreenshotPath(ID, alertId)!)).toBe(false);

    setAlertScreenshotLauncherForTests(async () =>
      fakeBrowser(visited, { status: 200, title: 'Just a moment...', content: '<html>cf-browser-verification</html>' })
    );
    expect(await captureAlertScreenshot(alertId)).toBe('skipped');
    expect(fs.existsSync(alertScreenshotPath(ID, alertId)!)).toBe(false);

    setAlertScreenshotLauncherForTests(async () =>
      fakeBrowser(visited, { status: 200, title: 'Web Page Blocked!', content: '<html>FortiWeb</html>' })
    );
    expect(await captureAlertScreenshot(alertId)).toBe('skipped');
    expect(getAlert(alertId)!.screenshot_url).toBeNull();
  });

  it('skips portals already marked WAF_BLOCKED when no sealed HITL session exists', async () => {
    addTender();
    updatePortalHealth('punjab_eproc', { status: 'error', last_error_code: 'WAF_BLOCKED' });
    const alertId = newAlert();
    expect(await captureAlertScreenshot(alertId)).toBe('skipped');
    expect(visited).toEqual([]);
    updatePortalHealth('punjab_eproc', { status: 'online', last_error_code: null });
  });
});
