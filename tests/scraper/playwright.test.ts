import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  launchLocalBrowserHITL,
  verifyPortalHITL,
  verifyAndResumePortal,
  defaultImportPlaywright,
  defaultPlaywrightManager
} from '../../src/server/scrapers/playwrightEngine.js';
import { initDatabase, getPortalHealthList, updatePortalHealth, SESSIONS_DIR } from '../../src/server/db/index.js';
import { isSealedSecret } from '../../src/server/db/secretCipher.js';
import {
  BROWSER_STATE_FILE,
  readSealedBrowserState,
  writeSealedBrowserState
} from '../../src/server/scrapers/hitlSessionStore.js';

const SAMPLE_COOKIE = {
  name: 'ASP.NET_SessionId',
  value: 'before-login',
  domain: 'epms.ppra.gov.pk',
  path: '/',
  expires: -1,
  httpOnly: true,
  secure: true,
  sameSite: 'Lax' as const
};

/** A fake Chromium: browser -> context -> page, with the page's event listeners captured. */
function makeFakeBrowser(options?: { title?: string; content?: string }) {
  const pageListeners = new Map<string, () => void>();
  let pageTitle = options?.title ?? '';
  let pageContent = options?.content ?? '';
  const page = {
    goto: vi.fn().mockResolvedValue(undefined),
    bringToFront: vi.fn().mockResolvedValue(undefined),
    title: vi.fn(async () => pageTitle),
    content: vi.fn(async () => pageContent),
    setPageHtml: (title: string, content: string) => {
      pageTitle = title;
      pageContent = content;
    },
    on: vi.fn((event: string, cb: () => void) => {
      pageListeners.set(event, cb);
    })
  };
  const context = {
    newPage: vi.fn().mockResolvedValue(page),
    pages: vi.fn().mockReturnValue([page]),
    storageState: vi.fn().mockResolvedValue({ cookies: [], origins: [] }),
    close: vi.fn().mockResolvedValue(undefined)
  };
  const browser = {
    newContext: vi.fn().mockResolvedValue(context),
    on: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined)
  };
  return { browser, context, page, emitPage: (event: string) => pageListeners.get(event)?.() };
}

describe('playwrightEngine & HITL orchestration', () => {
  beforeEach(() => {
    initDatabase();
    defaultPlaywrightManager.resetPorts();
  });

  afterEach(async () => {
    await defaultPlaywrightManager.closeAllHitlSessions();
    defaultPlaywrightManager.resetPorts();
    vi.restoreAllMocks();
  });

  it('provides a graceful fallback message when headless or desktop browser is invoked', async () => {
    const result = await launchLocalBrowserHITL('epms_ppra');

    expect(result.success).toBe(true);
    expect(result.portalName).toBeDefined();
    expect(result.portalUrl).toContain('epms.ppra');
    expect(result.message).toBeDefined();
  });

  it('handles unknown portal fallback correctly with default URL', async () => {
    const result = await launchLocalBrowserHITL('unknown_test_portal_xyz');

    expect(result.success).toBe(true);
    expect(result.portalName).toBe('unknown_test_portal_xyz');
    expect(result.portalUrl).toBe('#');
    expect(result.message).toBeDefined();
  });

  it('resumes portal status to online and clears error message on verifyPortalHITL / verifyAndResumePortal', () => {
    updatePortalHealth('epms_ppra', {
      status: 'hitl_required',
      last_error_message: 'Verification challenge'
    });

    const before = getPortalHealthList().find(p => p.portal_id === 'epms_ppra');
    expect(before?.status).toBe('hitl_required');

    const success = verifyPortalHITL('epms_ppra');
    expect(success).toBe(true);

    const after = getPortalHealthList().find(p => p.portal_id === 'epms_ppra');
    expect(after?.status).toBe('online');
    expect(after?.last_error_message).toBeNull();

    updatePortalHealth('epms_ppra', { status: 'hitl_required', last_error_message: 'Challenge 2' });
    expect(verifyAndResumePortal('epms_ppra')).toBe(true);
    expect(getPortalHealthList().find(p => p.portal_id === 'epms_ppra')?.status).toBe('online');
  });

  it('opens a throw-away context seeded from the sealed state, saves it sealed and closes on relaunch', async () => {
    const sessionDir = path.join(SESSIONS_DIR, 'epms_ppra');
    fs.rmSync(sessionDir, { recursive: true, force: true });
    writeSealedBrowserState(sessionDir, { cookies: [SAMPLE_COOKIE], origins: [] });

    const first = makeFakeBrowser();
    const second = makeFakeBrowser();
    const launch = vi.fn().mockResolvedValueOnce(first.browser).mockResolvedValueOnce(second.browser);
    defaultPlaywrightManager.configurePorts({
      importPlaywright: vi.fn().mockResolvedValue({ chromium: { launch, launchPersistentContext: vi.fn() } }),
      hasDisplay: () => true
    });

    const result = await launchLocalBrowserHITL('epms_ppra');
    expect(result.success).toBe(true);
    expect(result.isHeadlessFallback).toBe(false);
    expect(launch).toHaveBeenCalledWith({ headless: false, channel: 'msedge' });
    expect(first.browser.newContext).toHaveBeenCalledWith(
      expect.objectContaining({ viewport: null, storageState: { cookies: [SAMPLE_COOKIE], origins: [] } })
    );
    expect(first.page.goto).toHaveBeenCalled();

    // A page load re-seals the state the operator just produced.
    first.context.storageState.mockResolvedValue({
      cookies: [{ ...SAMPLE_COOKIE, value: 'after-login' }],
      origins: []
    });
    first.emitPage('load');
    await vi.waitFor(() => expect(readSealedBrowserState(sessionDir)?.cookies[0]?.value).toBe('after-login'));
    const onDisk = fs.readFileSync(path.join(sessionDir, BROWSER_STATE_FILE), 'utf8');
    expect(isSealedSecret(onDisk)).toBe(true);
    expect(onDisk).not.toContain('after-login');

    // Relaunching replaces the first window (saved, then closed).
    await launchLocalBrowserHITL('epms_ppra');
    expect(first.browser.close).toHaveBeenCalled();

    // Closing the last tab saves and closes the browser.
    second.context.storageState.mockResolvedValue({
      cookies: [{ ...SAMPLE_COOKIE, value: 'closed-tab' }],
      origins: []
    });
    second.context.pages.mockReturnValue([]);
    second.emitPage('close');
    await vi.waitFor(() => expect(second.browser.close).toHaveBeenCalled());
    expect(readSealedBrowserState(sessionDir)?.cookies[0]?.value).toBe('closed-tab');
  });

  it('verifyPortalHITL saves the sealed state and closes the open window', async () => {
    const sessionDir = path.join(SESSIONS_DIR, 'epms_ppra');
    fs.rmSync(sessionDir, { recursive: true, force: true });
    const fake = makeFakeBrowser();
    fake.context.storageState.mockResolvedValue({ cookies: [{ ...SAMPLE_COOKIE, value: 'verified' }], origins: [] });
    defaultPlaywrightManager.configurePorts({
      importPlaywright: vi.fn().mockResolvedValue({ chromium: { launch: vi.fn().mockResolvedValue(fake.browser) } }),
      hasDisplay: () => true
    });

    await launchLocalBrowserHITL('epms_ppra');
    expect(fake.browser.newContext).toHaveBeenCalledWith(
      expect.not.objectContaining({ storageState: expect.anything() })
    );
    expect(verifyPortalHITL('epms_ppra')).toBe(true);
    await vi.waitFor(() => expect(fake.browser.close).toHaveBeenCalled());
    expect(readSealedBrowserState(sessionDir)?.cookies[0]?.value).toBe('verified');
  });

  it('raises the window, and resumes the portal when the operator closes it', async () => {
    const fake = makeFakeBrowser();
    defaultPlaywrightManager.configurePorts({
      importPlaywright: vi.fn().mockResolvedValue({ chromium: { launch: vi.fn().mockResolvedValue(fake.browser) } }),
      hasDisplay: () => true
    });
    updatePortalHealth('epms_ppra', { status: 'hitl_required', last_error_message: 'Challenge' });

    await launchLocalBrowserHITL('epms_ppra');
    expect(fake.page.bringToFront).toHaveBeenCalled();

    fake.context.pages.mockReturnValue([]);
    fake.emitPage('close');
    await vi.waitFor(() => expect(getPortalHealthList().find(p => p.portal_id === 'epms_ppra')?.status).toBe('online'));
    expect(fake.browser.close).toHaveBeenCalled();
  });

  it('leaves the portal blocked when the app closes the window itself', async () => {
    const fake = makeFakeBrowser();
    defaultPlaywrightManager.configurePorts({
      importPlaywright: vi.fn().mockResolvedValue({ chromium: { launch: vi.fn().mockResolvedValue(fake.browser) } }),
      hasDisplay: () => true
    });
    updatePortalHealth('epms_ppra', { status: 'hitl_required', last_error_message: 'Challenge' });

    await launchLocalBrowserHITL('epms_ppra');
    await defaultPlaywrightManager.closeAllHitlSessions();
    fake.context.pages.mockReturnValue([]);
    fake.emitPage('close');
    const disconnected = fake.browser.on.mock.calls.find(([event]) => event === 'disconnected')?.[1] as () => void;
    disconnected();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(getPortalHealthList().find(p => p.portal_id === 'epms_ppra')?.status).toBe('hitl_required');
  });

  it('closeAllHitlSessions saves and closes every open window', async () => {
    const fake = makeFakeBrowser();
    defaultPlaywrightManager.configurePorts({
      importPlaywright: vi.fn().mockResolvedValue({ chromium: { launch: vi.fn().mockResolvedValue(fake.browser) } }),
      hasDisplay: () => true
    });
    await launchLocalBrowserHITL('epms_ppra');
    await defaultPlaywrightManager.closeAllHitlSessions();
    expect(fake.context.storageState).toHaveBeenCalled();
    expect(fake.browser.close).toHaveBeenCalled();
  });

  it('handles error gracefully when browser close or page goto throws', async () => {
    const fake = makeFakeBrowser();
    fake.context.newPage.mockRejectedValue(new Error('Navigation timeout'));
    fake.browser.close.mockRejectedValue(new Error('Close error'));
    defaultPlaywrightManager.configurePorts({
      importPlaywright: vi.fn().mockResolvedValue({ chromium: { launch: vi.fn().mockResolvedValue(fake.browser) } }),
      hasDisplay: () => true
    });

    const result = await launchLocalBrowserHITL('epms_ppra');
    expect(result.success).toBe(true);
    expect(result.isHeadlessFallback).toBe(true);
    expect(result.message).toContain('Open Federal PPRA');
    expect(fake.browser.close).toHaveBeenCalled();
  });

  it('rejects path-traversal portalId in launchLocalBrowserHITL and verifyPortalHITL', async () => {
    const res = await launchLocalBrowserHITL('../evil');
    expect(res.success).toBe(false);
    expect(verifyPortalHITL('../evil')).toBe(false);
  });

  it('returns direct link fallback when running in a headless environment without display', async () => {
    const mockPlaywright = {
      chromium: {
        launch: vi.fn(),
        launchPersistentContext: vi.fn()
      }
    };

    defaultPlaywrightManager.configurePorts({
      importPlaywright: vi.fn().mockResolvedValue(mockPlaywright),
      hasDisplay: () => false
    });

    const result = await launchLocalBrowserHITL('epms_ppra');
    expect(result.success).toBe(true);
    expect(result.isHeadlessFallback).toBe(true);
    expect(result.message).toContain('Direct link provided');
    expect(mockPlaywright.chromium.launch).not.toHaveBeenCalled();
    expect(mockPlaywright.chromium.launchPersistentContext).not.toHaveBeenCalled();
  });

  it('creates SESSIONS_DIR if it does not exist on module load', async () => {
    if (fs.existsSync(SESSIONS_DIR)) {
      fs.rmSync(SESSIONS_DIR, { recursive: true, force: true });
    }
    vi.resetModules();
    await import('../../src/server/scrapers/playwrightEngine.js');
    expect(fs.existsSync(SESSIONS_DIR)).toBe(true);
  });

  it('calls defaultImportPlaywright wrapper', async () => {
    const defaultRes = await defaultImportPlaywright();
    expect(defaultRes === null || typeof defaultRes === 'object').toBe(true);
  });

  it('does not overwrite sealed state and sets WAF_BLOCKED when HITL lands on a hard WAF block', async () => {
    const sessionDir = path.join(SESSIONS_DIR, 'epms_ppra');
    fs.rmSync(sessionDir, { recursive: true, force: true });
    writeSealedBrowserState(sessionDir, { cookies: [SAMPLE_COOKIE], origins: [] });

    const fake = makeFakeBrowser({
      title: 'Attention Required! | Cloudflare',
      content: '<html><body><h1>Sorry, you have been blocked</h1><p>Why have I been blocked?</p></body></html>'
    });
    fake.context.storageState.mockResolvedValue({
      cookies: [{ ...SAMPLE_COOKIE, value: 'blocked-state' }],
      origins: []
    });
    defaultPlaywrightManager.configurePorts({
      importPlaywright: vi.fn().mockResolvedValue({ chromium: { launch: vi.fn().mockResolvedValue(fake.browser) } }),
      hasDisplay: () => true
    });
    updatePortalHealth('epms_ppra', { status: 'hitl_required', last_error_message: 'Challenge' });

    await launchLocalBrowserHITL('epms_ppra');
    fake.emitPage('load');
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(readSealedBrowserState(sessionDir)?.cookies[0]?.value).toBe('before-login');

    fake.context.pages.mockReturnValue([]);
    fake.emitPage('close');
    await vi.waitFor(() => {
      const portal = getPortalHealthList().find(p => p.portal_id === 'epms_ppra');
      expect(portal?.status).toBe('error');
      expect(portal?.last_error_code).toBe('WAF_BLOCKED');
    });
    expect(fake.browser.close).toHaveBeenCalled();
    expect(readSealedBrowserState(sessionDir)?.cookies[0]?.value).toBe('before-login');
  });

  it('does not overwrite sealed state and keeps hitl_required when operator closes an unsolved challenge', async () => {
    const sessionDir = path.join(SESSIONS_DIR, 'epms_ppra');
    fs.rmSync(sessionDir, { recursive: true, force: true });
    writeSealedBrowserState(sessionDir, { cookies: [SAMPLE_COOKIE], origins: [] });

    const fake = makeFakeBrowser({
      title: 'Just a moment...',
      content: '<html><body><div id="cf-browser-verification">Checking your browser</div></body></html>'
    });
    fake.context.storageState.mockResolvedValue({
      cookies: [{ ...SAMPLE_COOKIE, value: 'unsolved-challenge' }],
      origins: []
    });
    defaultPlaywrightManager.configurePorts({
      importPlaywright: vi.fn().mockResolvedValue({ chromium: { launch: vi.fn().mockResolvedValue(fake.browser) } }),
      hasDisplay: () => true
    });
    updatePortalHealth('epms_ppra', {
      status: 'hitl_required',
      last_error_code: 'CLOUDFLARE_HITL',
      last_error_message: 'Verification challenge'
    });

    await launchLocalBrowserHITL('epms_ppra');
    fake.emitPage('load');
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(readSealedBrowserState(sessionDir)?.cookies[0]?.value).toBe('before-login');

    fake.context.pages.mockReturnValue([]);
    fake.emitPage('close');
    await vi.waitFor(() => expect(fake.browser.close).toHaveBeenCalled());
    const portal = getPortalHealthList().find(p => p.portal_id === 'epms_ppra');
    expect(portal?.status).toBe('hitl_required');
    expect(readSealedBrowserState(sessionDir)?.cookies[0]?.value).toBe('before-login');
  });
});
