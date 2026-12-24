/**
 * UP-7: the whole journey against the built app (`dist-server/server.mjs` and `dist/`), over HTTP, with a made-up
 * portal and stubbed AI: scan, documents, fit check, Inbox, Track, bid folder, proposal draft, backup and restore.
 * Run once with one profile and once with two. Needs `npm run build` first (`npm run test:e2e` does both).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeInternet, TENDER_TITLE, type FakeInternet } from './fakeInternet.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const SERVER = path.join(root, 'dist-server', 'server.mjs');
const PRELOAD = pathToFileURL(path.join(here, 'offline-preload.mjs')).href;

/** Only what Node and Windows need: no API keys, OneDrive or user folders from this PC. */
const PASSED_THROUGH = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'TEMP', 'TMP'];

interface Running {
  home: string;
  opportunities: string;
  base: string;
  internet: FakeInternet;
  child: ChildProcess;
  log: string[];
}

let running: Running | null = null;

function freePort(): Promise<number> {
  return new Promise(resolve => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

async function startApp(): Promise<Running> {
  if (!fs.existsSync(SERVER) || !fs.existsSync(path.join(root, 'dist', 'index.html'))) {
    throw new Error('The built app is missing. Run `npm run test:e2e`, which builds it first.');
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-e2e-'));
  const opportunities = path.join(home, 'OneDrive', 'Opportunities');
  fs.mkdirSync(opportunities, { recursive: true });
  const internet = await startFakeInternet();
  const port = await freePort();
  const env: NodeJS.ProcessEnv = {};
  for (const name of PASSED_THROUGH) if (process.env[name]) env[name] = process.env[name];
  Object.assign(env, {
    NODE_ENV: 'test',
    PORT: String(port),
    TENDER_DATA_DIR: path.join(home, 'data'),
    OneDrive: path.join(home, 'OneDrive'),
    USERPROFILE: home,
    HOME: home,
    APPDATA: path.join(home, 'AppData'),
    LOCALAPPDATA: path.join(home, 'LocalAppData'),
    PLAYWRIGHT_BROWSERS_PATH: path.join(home, 'no-browsers'),
    TT_E2E_UPSTREAM: internet.url
  });
  const log: string[] = [];
  const child = spawn(process.execPath, ['--import', PRELOAD, SERVER, '--production'], { cwd: home, env });
  child.stdout?.on('data', d => log.push(String(d)));
  child.stderr?.on('data', d => log.push(String(d)));
  return { home, opportunities, base: `http://127.0.0.1:${port}`, internet, child, log };
}

async function stopApp(app: Running): Promise<void> {
  if (app.child.exitCode === null) {
    const gone = new Promise(resolve => app.child.once('exit', resolve));
    app.child.kill();
    await gone;
  }
  await app.internet.close();
  fs.rmSync(app.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

/** Calls the running app's API as one profile (or the default one) and fails with its message and log. */
async function api<T = any>(method: string, route: string, body?: unknown, profileId?: string): Promise<T> {
  const app = running!;
  const res = await fetch(`${app.base}/api${route}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(profileId ? { 'x-profile-id': profileId } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${route} answered ${res.status}: ${text}\n${app.log.slice(-30).join('')}`);
  return JSON.parse(text) as T;
}

/** Waits for background work (scan, downloads, fit check, folder sync) to show its result. */
async function until<T>(what: string, read: () => Promise<T | null | undefined | false>): Promise<T> {
  const end = Date.now() + 45_000;
  let last: unknown;
  for (;;) {
    try {
      const value = await read();
      if (value) return value;
    } catch (err) {
      last = err;
    }
    if (Date.now() > end || running!.child.exitCode !== null) {
      throw new Error(`Gave up waiting for ${what}. ${String(last ?? '')}\n${running!.log.slice(-40).join('')}`);
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
}

const filesUnder = (dir: string): string[] =>
  fs.readdirSync(dir, { recursive: true, withFileTypes: true }).flatMap(e => (e.isFile() ? [e.name] : []));

afterEach(async () => {
  if (running) await stopApp(running);
  running = null;
});

describe('UP-7: scan to restore, against the built app', () => {
  it.each([1, 2])('runs the whole journey with %i profile(s)', async profileCount => {
    running = await startApp();
    const app = running;
    await until('the app to start', () => api('GET', '/scan/status'));
    const page = await fetch(app.base);
    expect(page.headers.get('content-type')).toContain('text/html');

    await api('POST', '/ai/connection', { provider: 'claude', apiKey: 'sk-ant-e2e-not-a-real-key' });
    await api('POST', '/ai/connection', { provider: 'deepseek', apiKey: 'e2e-not-a-real-key' });
    const firstId: string = (await api('GET', '/profiles')).profiles[0].id;
    let secondId: string | null = null;
    if (profileCount === 2) {
      const created = await api('POST', '/profiles', { name: 'Second Test Firm' });
      secondId = created.id;
    }
    await api('POST', '/tracks', { name: 'E2E pumping', positive_keywords: ['solar water pumping'] }, firstId);

    // A new install starts a catch-up scan of every portal (all but the made-up one answer 404). Let it finish.
    const idle = () => until('the scan to finish', async () => !(await api('GET', '/scan/status')).isScanning);
    await idle();

    // Scan the made-up portal.
    await api('POST', '/scan/start', { portalId: 'akrsp' }, firstId);
    const tender = await until('the scanned tender', async () => {
      const list = await api<any[]>('GET', '/tenders', undefined, firstId);
      return list.find(t => t.title === TENDER_TITLE);
    });
    const id: string = tender.id;
    const read = (profileId = firstId) => api('GET', `/tenders/${id}`, undefined, profileId);

    // Documents.
    await api('POST', `/tenders/${id}/fetch-documents`, {}, firstId);
    await until('the tender document', async () => (await read()).cached_dossiers?.length > 0);

    // AI fit check (stubbed), then the Inbox.
    await api('POST', '/ai/fit/recheck', {}, firstId);
    await until('the fit verdict', async () => (await read()).fit_score === 88);
    const inbox = await api<any[]>('GET', '/tenders', undefined, firstId);
    expect(inbox.map(t => t.id)).toContain(id);

    // Bid folders in a temp folder, then Track.
    await api('PUT', '/tenders/bid-folders/settings', { enabled: true, root: app.opportunities }, firstId);
    await api('POST', '/tenders/bid-folders/create-stage-folders', {}, firstId);
    await api('PATCH', `/tenders/${id}/status`, { status: 'Planned' }, firstId);
    await until('the bid folder and its document', async () =>
      filesUnder(app.opportunities).some(name => name.endsWith('.pdf'))
    );
    if (secondId) expect((await read(secondId)).pipeline_status).not.toBe('Planned');

    // A proposal draft.
    const pack = await api('POST', `/proposals/${id}/generate`, { packType: 'pack3_technical' }, firstId);
    expect(pack.success).toBe(true);
    const draftCount = async () => (await api('GET', `/proposals/${id}`, undefined, firstId)).drafts.length;
    expect(await draftCount()).toBeGreaterThan(0);

    // Back up, change something, restore: the change is gone and everything else is still there.
    await api('POST', '/backups', {}, firstId);
    const bundle = (await api<any[]>('GET', '/backups')).find(b => b.name.endsWith('_bundle.zip'));
    expect(bundle).toBeDefined();
    await api('PATCH', `/tenders/${id}/status`, { status: 'Submitted' }, firstId);
    expect((await read()).pipeline_status).toBe('Submitted');
    await api('POST', `/backups/${bundle.name}/restore`, {}, firstId);
    const restored = await read();
    expect(restored.pipeline_status).toBe('Planned');
    expect(restored.cached_dossiers.length).toBeGreaterThan(0);
    expect(await draftCount()).toBeGreaterThan(0);
    expect((await api('GET', '/profiles')).profiles).toHaveLength(profileCount);
    if (secondId) expect((await read(secondId)).pipeline_status).not.toBe('Planned');

    // The AI calls went to the stubs.
    expect(app.internet.requests.some(r => r.includes('/api.anthropic.com/'))).toBe(true);
  });
});
