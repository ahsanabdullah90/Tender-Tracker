/**
 * Portal screenshots for Alerts (docs/10 "Alerts"): when a change is found and the tender has no
 * notice file, a headless browser photographs the tender's portal page (or the portal's tender list
 * when the link is a file) so the alert has a picture. One capture at a time, time-boxed, in the
 * background: a failure leaves the alert without a picture and never touches the scan or ingest.
 * The file sits in the tender's documents folder, so purging the tender's files removes it too.
 */
import fs from 'fs';
import path from 'path';
import type { Browser } from 'playwright';
import { getAlert, getTenderById, onNewPendingAlert } from '../db/index.js';
import { alertScreenshotPath } from '../domain/paths.js';
import { PORTAL_DEFINITIONS } from '../domain/portalList.js';
import { launchHeadlessChromium } from '../scrapers/playwrightEngine.js';
import { validateExternalHttpUrl } from '../services/urlSafety.js';
import { reportIgnoredError } from '../../shared/errors.js';

export const SCREENSHOT_TIMEOUT_MS = 20_000;
const FILE_LINK = /\.(?:pdf|docx?|xlsx?|zip|rar|7z|jpe?g|png|gif|tiff?)(?:[?#]|$)/i;

export type ScreenshotOutcome = 'saved' | 'skipped' | 'failed';
type Launcher = () => Promise<Browser>;

let launch: Launcher = () => launchHeadlessChromium();
let queue: Promise<void> = Promise.resolve();
const queued = new Set<string>();
let stopListening: (() => void) | null = null;
let activeAlertId: string | null = null;
let lastRunAt: string | null = null;
let lastError: string | null = null;

/** Returns current in-process alert screenshot queue state. */
export function getAlertScreenshotRuntimeState(): {
  activeAlertId: string | null;
  queuedCount: number;
  lastRunAt: string | null;
  lastError: string | null;
} {
  return {
    activeAlertId,
    queuedCount: queued.size,
    lastRunAt,
    lastError
  };
}

/** The page to photograph: the tender's own page, or the portal's tender list when the link is a file. */
export function screenshotTargetUrl(
  directUrl: string | null | undefined,
  portalId: string | null | undefined
): string | null {
  const candidates = [directUrl && !FILE_LINK.test(directUrl) ? directUrl : null];
  const portal = PORTAL_DEFINITIONS.find(p => p.id === portalId);
  if (portal) candidates.push(portal.tendersUrl || portal.baseUrl);
  for (const url of candidates) {
    if (url && validateExternalHttpUrl(url).valid) return url;
  }
  return null;
}

async function photograph(url: string, file: string, timeoutMs: number): Promise<void> {
  let browser: Browser | null = null;
  let timer: NodeJS.Timeout | null = null;
  let timedOut = false;
  const work = (async () => {
    const launched = await launch();
    // The time box already ran out while the browser started: close it straight away.
    if (timedOut) {
      await launched.close().catch(() => undefined);
      return;
    }
    browser = launched;
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 1600 } });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    // Give late scripts a moment to draw the notice table.
    await page.waitForTimeout(1500).catch(() => undefined);
    const png = await page.screenshot({ type: 'png', fullPage: false });
    if (timedOut) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, png);
  })();
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new Error(`Screenshot took longer than ${timeoutMs} ms`));
    }, timeoutMs);
  });
  try {
    await Promise.race([work, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
    work.catch(() => undefined); // a late failure after the time box is already reported
    const opened = browser as Browser | null;
    if (opened) await opened.close().catch(() => undefined);
  }
}

/** Takes the screenshot for one alert when it still has no notice file and no picture. */
export async function captureAlertScreenshot(
  alertId: string,
  options: { timeoutMs?: number } = {}
): Promise<ScreenshotOutcome> {
  const alert = getAlert(alertId);
  if (!alert || alert.status !== 'pending' || alert.notice_files.length > 0 || alert.screenshot_url) return 'skipped';
  const file = alertScreenshotPath(alert.tender_id, alert.id);
  const url = screenshotTargetUrl(alert.direct_url, getTenderById(alert.tender_id)?.portal_id);
  if (!file || !url) return 'skipped';
  try {
    await photograph(url, file, options.timeoutMs ?? SCREENSHOT_TIMEOUT_MS);
    return 'saved';
  } catch (err) {
    reportIgnoredError('Alerts: portal screenshot', err);
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* nothing was written */
    }
    return 'failed';
  }
}

/** Queues a capture; an alert already waiting is not queued twice. */
export function queueAlertScreenshot(alertId: string): boolean {
  if (queued.has(alertId)) return false;
  queued.add(alertId);
  queue = queue
    .then(() => {
      activeAlertId = alertId;
      return captureAlertScreenshot(alertId);
    })
    .then(
      outcome => {
        lastRunAt = new Date().toISOString();
        lastError = outcome === 'failed' ? 'Portal screenshot capture failed' : null;
      },
      err => {
        lastRunAt = new Date().toISOString();
        lastError = err instanceof Error ? err.message : String(err);
        reportIgnoredError('Alerts: portal screenshot queue', err);
      }
    )
    .finally(() => {
      if (activeAlertId === alertId) activeAlertId = null;
      queued.delete(alertId);
    });
  return true;
}

/** Starts photographing new alerts (server start-up). Tests do not call it, so they never open a browser. */
export function startAlertScreenshots(): void {
  stopAlertScreenshots();
  stopListening = onNewPendingAlert(({ id }) => {
    queueAlertScreenshot(id);
  });
}

export function stopAlertScreenshots(): void {
  stopListening?.();
  stopListening = null;
}

/** Waits for the queued captures (tests). */
export function whenAlertScreenshotsIdle(): Promise<void> {
  return queue;
}

/** Tests replace the browser launcher; passing null restores headless Chromium. */
export function setAlertScreenshotLauncherForTests(fn: Launcher | null): void {
  launch = fn ?? (() => launchHeadlessChromium());
}
