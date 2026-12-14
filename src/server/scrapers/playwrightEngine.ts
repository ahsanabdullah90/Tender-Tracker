import fs from 'fs';
import { updatePortalHealth, getPortalHealthList, SESSIONS_DIR } from '../db/index.js';
import { PORTAL_DEFINITIONS } from '../domain/portalList.js';
import { resolveSafeSubdir } from '../domain/fileUtils.js';
import { asErrorLike } from '../../shared/errors.js';
import {
  hasLegacyChromiumProfile,
  migrateLegacyChromiumProfile,
  readSealedBrowserState,
  writeSealedBrowserState
} from './hitlSessionStore.js';
// Type-only: playwright is loaded lazily at runtime (it is optional on machines without browsers).
import type { Browser, BrowserContext } from 'playwright';

export type PlaywrightModule = typeof import('playwright');

if (!fs.existsSync(SESSIONS_DIR)) {
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
}

/** How often an open HITL window's login state is re-sealed to disk. */
export const HITL_STATE_SAVE_INTERVAL_MS = 15_000;

interface HitlSession {
  browser: Browser;
  context: BrowserContext;
  sessionDir: string;
  saveTimer: ReturnType<typeof setInterval> | null;
  lastPageStatus: 'waf_blocked' | 'challenge' | 'ok';
}

export interface HitlLaunchResult {
  success: boolean;
  message: string;
  portalName: string;
  portalUrl: string;
  isHeadlessFallback?: boolean;
}

export interface PlaywrightPorts {
  importPlaywright: () => Promise<PlaywrightModule | null>;
  hasDisplay: () => boolean;
}

export const defaultImportPlaywright = async (): Promise<PlaywrightModule | null> => {
  return (Function('m', 'return import(m)')('playwright') as Promise<PlaywrightModule>).catch(() => null);
};

export const defaultHasDisplay = (): boolean => {
  return Boolean(
    process.env.DISPLAY || process.env.WAYLAND_DISPLAY || process.platform === 'win32' || process.platform === 'darwin'
  );
};

function createDefaultPlaywrightPorts(): PlaywrightPorts {
  return {
    importPlaywright: defaultImportPlaywright,
    hasDisplay: defaultHasDisplay
  };
}

function filterDefinedPlaywrightPorts(overrides?: Partial<PlaywrightPorts>): Partial<PlaywrightPorts> {
  if (!overrides) return {};
  return {
    ...(overrides.importPlaywright !== undefined ? { importPlaywright: overrides.importPlaywright } : {}),
    ...(overrides.hasDisplay !== undefined ? { hasDisplay: overrides.hasDisplay } : {})
  };
}

const GENERIC_BLOCK_RE =
  /\b(?:access\s+denied|403\s+forbidden|request\s+blocked|bot\s+protection|verify\s+you\s+are\s+human)\b/i;

/** Classifies whether an open page is a hard WAF/HTTP block, an unsolved challenge, or clear. */
export async function inspectPageBlockStatus(
  page: { title?: () => Promise<string>; content?: () => Promise<string> },
  httpStatus?: number | null
): Promise<'waf_blocked' | 'challenge' | 'ok'> {
  if (typeof httpStatus === 'number' && httpStatus >= 400) {
    return 'waf_blocked';
  }
  const title = (await page.title?.().catch(() => '')) || '';
  const content = (await page.content?.().catch(() => '')) || '';
  const combined = `${title}\n${content}`;
  if (
    combined.includes('Just a moment...') ||
    combined.includes('cf-browser-verification') ||
    combined.includes('challenges.cloudflare.com')
  ) {
    return 'challenge';
  }
  if (
    combined.includes('Attention Required! | Cloudflare') ||
    /Why have I been blocked\?|Web Page Blocked!|FortiWeb/i.test(combined) ||
    GENERIC_BLOCK_RE.test(title) ||
    (content.length > 0 && content.length < 12_000 && GENERIC_BLOCK_RE.test(content))
  ) {
    return 'waf_blocked';
  }
  return 'ok';
}

export class PlaywrightManager {
  // Open HITL windows, one per portal, so a relaunch replaces the old window instead of leaking it
  private activeHitlSessions = new Map<string, HitlSession>();
  private launchingHitl = new Map<string, Promise<HitlLaunchResult>>();
  private readonly initialPorts?: Partial<PlaywrightPorts>;
  private ports: PlaywrightPorts;

  constructor(initialPorts?: Partial<PlaywrightPorts>) {
    this.initialPorts = initialPorts;
    this.ports = {
      ...createDefaultPlaywrightPorts(),
      ...filterDefinedPlaywrightPorts(initialPorts)
    };
  }

  configurePorts(overrides: Partial<PlaywrightPorts>): () => void {
    const previous: PlaywrightPorts = { ...this.ports };
    this.ports = {
      ...this.ports,
      ...filterDefinedPlaywrightPorts(overrides)
    };
    return () => {
      this.ports = previous;
    };
  }

  resetPorts(): void {
    this.ports = {
      ...createDefaultPlaywrightPorts(),
      ...filterDefinedPlaywrightPorts(this.initialPorts)
    };
  }

  getPorts(): Readonly<PlaywrightPorts> {
    return { ...this.ports };
  }

  private resolvePorts(portOverrides?: Partial<PlaywrightPorts>): PlaywrightPorts {
    if (!portOverrides) return this.ports;
    return {
      ...this.ports,
      ...filterDefinedPlaywrightPorts(portOverrides)
    };
  }

  async launchHeadlessChromium(portOverrides?: Partial<PlaywrightPorts>): Promise<Browser> {
    const effectivePorts = this.resolvePorts(portOverrides);
    const playwright = await effectivePorts.importPlaywright();
    if (!playwright?.chromium) {
      throw new Error('Playwright Chromium not available');
    }
    const { chromium } = playwright;
    return chromium
      .launch({ headless: true, channel: 'chromium' })
      .catch(() => chromium.launch({ headless: true }))
      .catch(() => chromium.launch({ headless: true, channel: 'msedge' }));
  }

  /**
   * Launches the local Playwright browser window on the operator's desktop (headless: false)
   * for CAPTCHA / Cloudflare Turnstile / 2FA resolution.
   */
  async launchLocalBrowserHITL(portalId: string, portOverrides?: Partial<PlaywrightPorts>): Promise<HitlLaunchResult> {
    const inFlight = this.launchingHitl.get(portalId);
    if (inFlight) {
      return inFlight;
    }

    const promise = this.runLaunchLocalBrowserHITL(portalId, portOverrides).finally(() => {
      if (this.launchingHitl.get(portalId) === promise) {
        this.launchingHitl.delete(portalId);
      }
    });
    this.launchingHitl.set(portalId, promise);
    return promise;
  }

  private async runLaunchLocalBrowserHITL(
    portalId: string,
    portOverrides?: Partial<PlaywrightPorts>
  ): Promise<HitlLaunchResult> {
    const effectivePorts = this.resolvePorts(portOverrides);
    const dbPortals = getPortalHealthList();
    const dbPortal = dbPortals.find(p => p.portal_id === portalId);
    const defPortal = PORTAL_DEFINITIONS.find(p => p.id === portalId);

    const portalName = dbPortal?.portal_name || defPortal?.name || portalId;
    const rawTargetUrl =
      dbPortal?.login_url || defPortal?.loginUrl || dbPortal?.tenders_url || defPortal?.tendersUrl || '#';
    const targetUrl = /^https?:\/\//i.test(rawTargetUrl) ? rawTargetUrl : '#';

    const sessionPath = resolveSafeSubdir(SESSIONS_DIR, portalId);
    if (!sessionPath) {
      return {
        success: false,
        message: `Invalid portal identifier for HITL session: ${portalId}`,
        portalName,
        portalUrl: targetUrl,
        isHeadlessFallback: true
      };
    }
    if (!fs.existsSync(sessionPath)) {
      fs.mkdirSync(sessionPath, { recursive: true });
    }

    let openedBrowser: Browser | null = null;
    try {
      const playwright = await effectivePorts.importPlaywright();

      if (playwright && effectivePorts.hasDisplay() && targetUrl !== '#') {
        // Close (and save) any window already open for this portal
        await this.closeHitlSession(portalId);

        // SEC-10: convert a persistent profile left by an earlier version, then open a throw-away
        // context seeded from the sealed storage state instead of an on-disk Chromium profile.
        await migrateLegacyChromiumProfile(playwright.chromium, sessionPath);
        const savedState = readSealedBrowserState(sessionPath);
        const browser = await playwright.chromium
          .launch({ headless: false, channel: 'msedge' })
          .catch(() => playwright.chromium.launch({ headless: false, channel: 'chrome' }))
          .catch(() => playwright.chromium.launch({ headless: false }));
        openedBrowser = browser;
        const context = await browser.newContext({
          viewport: null,
          ignoreHTTPSErrors: true,
          ...(savedState ? { storageState: savedState } : {})
        });
        const session: HitlSession = {
          browser,
          context,
          sessionDir: sessionPath,
          saveTimer: null,
          lastPageStatus: 'ok'
        };
        this.activeHitlSessions.set(portalId, session);
        session.saveTimer = setInterval(() => void this.saveHitlState(session), HITL_STATE_SAVE_INTERVAL_MS);
        session.saveTimer.unref?.();
        browser.on?.('disconnected', () => {
          if (session.saveTimer) clearInterval(session.saveTimer);
          // Still registered means the operator closed the window (the app unregisters before it closes one).
          if (this.activeHitlSessions.get(portalId) === session) {
            this.activeHitlSessions.delete(portalId);
            this.applyHitlClosedOutcome(portalId, session.lastPageStatus);
          }
        });

        const page = await context.newPage();
        // Save after each page load only when not on a block/challenge page. When the operator closes
        // the last tab, inspect the last status, close the browser and update portal health accordingly.
        page.on?.('load', () => void this.handleHitlPageLoad(session, page));
        page.on?.('close', () => {
          if (context.pages().length === 0) void this.finishHitlByOperator(portalId, session);
        });
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        session.lastPageStatus = await this.inspectHitlPageBlock(page);
        // Raise the window: the app runs from a background process, so it can open behind other windows.
        await page.bringToFront?.().catch(() => {
          /* raising is best-effort */
        });

        return {
          success: true,
          message: `Local browser window opened for ${portalName}. Complete the verification and close the browser.`,
          portalName,
          portalUrl: targetUrl,
          isHeadlessFallback: false
        };
      } else {
        return {
          success: true,
          message: `Direct link provided. Open in your browser, complete the CAPTCHA, and click 'Verify Session' below.`,
          portalName,
          portalUrl: targetUrl,
          isHeadlessFallback: true
        };
      }
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      if (openedBrowser) {
        const session = this.activeHitlSessions.get(portalId);
        if (session?.browser === openedBrowser) {
          if (session.saveTimer) clearInterval(session.saveTimer);
          this.activeHitlSessions.delete(portalId);
        }
        try {
          await openedBrowser.close?.();
        } catch {
          /* browser may already be closed */
        }
      }
      console.warn(`Local browser launch for ${portalId} encountered:`, err.message);
      return {
        success: true,
        message: `Open ${portalName} in your browser to verify, then click 'Verify Session' to resume.`,
        portalName,
        portalUrl: targetUrl,
        isHeadlessFallback: true
      };
    }
  }

  /**
   * Resumes automated scraping on a portal after operator confirms human verification
   */
  verifyPortalHITL(portalId: string): boolean {
    if (!resolveSafeSubdir(SESSIONS_DIR, portalId)) {
      return false;
    }
    // Saves the sealed login state, then closes the window (both best-effort).
    void this.closeHitlSession(portalId);
    this.resumePortal(portalId);
    return true;
  }

  /** Clears the verification block so the next scan tries the portal again. */
  private resumePortal(portalId: string): void {
    updatePortalHealth(portalId, {
      status: 'online',
      last_error_code: null,
      last_error_message: null
    });
  }

  /** Classifies whether an open HITL page is a hard WAF block, an unsolved challenge, or clear. */
  private inspectHitlPageBlock(page: {
    title?: () => Promise<string>;
    content?: () => Promise<string>;
  }): Promise<'waf_blocked' | 'challenge' | 'ok'> {
    return inspectPageBlockStatus(page);
  }

  /** Inspects open context pages if any remain; otherwise returns the last observed page status. */
  private async resolveSessionBlockStatus(session: HitlSession): Promise<'waf_blocked' | 'challenge' | 'ok'> {
    const pages = session.context.pages?.() ?? [];
    if (pages.length > 0) {
      let status: 'waf_blocked' | 'challenge' | 'ok' = 'ok';
      for (const p of pages) {
        const pageStatus = await this.inspectHitlPageBlock(p);
        if (pageStatus === 'waf_blocked') {
          status = 'waf_blocked';
          break;
        }
        if (pageStatus === 'challenge') {
          status = 'challenge';
        }
      }
      session.lastPageStatus = status;
      return status;
    }
    return session.lastPageStatus;
  }

  /** Updates block status on page load and only persists sealed state once verification succeeds. */
  private async handleHitlPageLoad(
    session: HitlSession,
    page: { title?: () => Promise<string>; content?: () => Promise<string> }
  ): Promise<void> {
    session.lastPageStatus = await this.inspectHitlPageBlock(page);
    if (session.lastPageStatus === 'ok') {
      await this.saveHitlState(session);
    }
  }

  /** Applies portal health transition when an operator closes the HITL window. */
  private applyHitlClosedOutcome(portalId: string, status: 'waf_blocked' | 'challenge' | 'ok'): void {
    if (status === 'waf_blocked') {
      updatePortalHealth(portalId, {
        status: 'error',
        last_error_code: 'WAF_BLOCKED',
        last_error_message:
          'Firewall blocked automated access (Cloudflare/WAF 403) — open portal in your regular browser'
      });
    } else if (status === 'ok') {
      this.resumePortal(portalId);
    }
  }

  /** The operator closed the verification window: save its login state (if ok), then update portal health. */
  private async finishHitlByOperator(portalId: string, session: HitlSession): Promise<void> {
    // Not registered any more: the app closed it (relaunch, verify or shutdown), so leave the status alone.
    if (this.activeHitlSessions.get(portalId) !== session) return;
    const status = await this.resolveSessionBlockStatus(session);
    await this.closeHitlSession(portalId, session);
    this.applyHitlClosedOutcome(portalId, status);
  }

  async closeAllHitlSessions(): Promise<void> {
    const portalIds = Array.from(this.activeHitlSessions.keys());
    await Promise.allSettled(portalIds.map(portalId => this.closeHitlSession(portalId)));
  }

  /**
   * Converts and removes every legacy persistent Chromium profile under data/sessions/ (SEC-10).
   * Runs once at startup; a portal without a legacy profile costs one directory check.
   */
  async migrateLegacyHitlProfiles(portOverrides?: Partial<PlaywrightPorts>): Promise<number> {
    if (!fs.existsSync(SESSIONS_DIR)) return 0;
    const legacyDirs = fs
      .readdirSync(SESSIONS_DIR)
      .map(entry => resolveSafeSubdir(SESSIONS_DIR, entry))
      .filter((dir): dir is string => Boolean(dir) && hasLegacyChromiumProfile(dir as string));
    if (legacyDirs.length === 0) return 0;
    const playwright = await this.resolvePorts(portOverrides).importPlaywright();
    for (const dir of legacyDirs) {
      await migrateLegacyChromiumProfile(playwright?.chromium ?? null, dir);
    }
    return legacyDirs.length;
  }

  /** Seals the window's current cookies and local storage into data/sessions/<portal>/. */
  private async saveHitlState(session: HitlSession): Promise<void> {
    try {
      const status = await this.resolveSessionBlockStatus(session);
      if (status === 'waf_blocked' || status === 'challenge') return;
      writeSealedBrowserState(session.sessionDir, await session.context.storageState());
    } catch {
      /* the context is already closed; the last saved state stands */
    }
  }

  /** Saves the state of the portal's open window (if any), then closes its browser. */
  private async closeHitlSession(portalId: string, expected?: HitlSession): Promise<void> {
    const session = this.activeHitlSessions.get(portalId);
    if (!session || (expected && session !== expected)) return;
    this.activeHitlSessions.delete(portalId);
    if (session.saveTimer) clearInterval(session.saveTimer);
    await this.saveHitlState(session);
    try {
      await session.browser.close();
    } catch {
      /* the operator may already have closed the browser */
    }
  }
}

export const defaultPlaywrightManager = new PlaywrightManager();

export async function launchHeadlessChromium(ports?: Partial<PlaywrightPorts>): Promise<Browser> {
  return defaultPlaywrightManager.launchHeadlessChromium(ports);
}

export async function launchLocalBrowserHITL(
  portalId: string,
  ports?: Partial<PlaywrightPorts>
): Promise<HitlLaunchResult> {
  return defaultPlaywrightManager.launchLocalBrowserHITL(portalId, ports);
}

export function verifyPortalHITL(portalId: string): boolean {
  return defaultPlaywrightManager.verifyPortalHITL(portalId);
}
