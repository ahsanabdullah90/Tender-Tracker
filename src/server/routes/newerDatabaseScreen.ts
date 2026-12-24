/**
 * UP-9: what the app shows when the database was upgraded by a newer copy of the app (usually on the other PC). No
 * data is read or written: only a page with the fix, the tray's health probe and its shutdown call.
 */
import crypto from 'node:crypto';
import express from 'express';
import type { Server } from 'node:http';
import type { NewerDatabaseError } from '../db/migrations.js';
import { sendError } from './httpErrors.js';
import { localOriginGuard } from './localOriginGuard.js';

export const NEWER_DATABASE_MESSAGE =
  'The database is newer than this app. Update the app on this PC, then start Tender Tracker again.';

function page(current: number, latest: number): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Tender Tracker: update needed</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:38rem;margin:4rem auto;padding:0 1.5rem}
h1{font-size:1.4rem}li{margin:.4rem 0}code{background:#eee;padding:.1rem .3rem;border-radius:4px;color:#000}
@media (prefers-color-scheme:dark){body{background:#111;color:#eee}}</style></head><body>
<h1>The database is newer than this app</h1>
<p>Your tenders and files are safe: nothing was changed. This copy of the app knows database version
${latest}, but the database is at version ${current}, so a newer copy of the app (on your other PC, or another
copy on this one) has already upgraded it.</p>
<ol>
<li>Ask for the latest version to be pushed first: on the PC with the newer app, make sure its version is on
GitHub, as an update here only brings what was pushed.</li>
<li>Close Tender Tracker here: right-click its tray icon and choose Quit Tender Tracker.</li>
<li>Update the app on this PC (in the app folder: <code>git pull</code>, then <code>npm ci</code> and
<code>npm run build</code>).</li>
<li>Start Tender Tracker again.</li>
</ol>
<p>Do not delete or replace the database. To go back to an older database on purpose, use a copy from the
<code>backups</code> folder (the operator guide explains how).</p>
</body></html>`;
}

const tokensMatch = (expected: string, provided: string): boolean => {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

export function createNewerDatabaseApp(
  err: Pick<NewerDatabaseError, 'current' | 'latest'>,
  onShutdown: () => void
): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(localOriginGuard);
  // The tray waits for this answer before opening the window, so the fix page is what the operator sees.
  app.get('/api/scan/status', (_req, res) => {
    res.json({ isScanning: false, blocked: 'newer_database' });
  });
  app.post('/api/system/shutdown', (req, res) => {
    const expected = (process.env.TENDER_SHUTDOWN_TOKEN || '').trim();
    const provided = (req.get('x-shutdown-token') || '').trim();
    if (!expected || !provided || !tokensMatch(expected, provided)) {
      return sendError(res, 403, 'Invalid shutdown token.', 'FORBIDDEN');
    }
    res.json({ success: true });
    setImmediate(onShutdown);
  });
  app.use('/api', (_req, res) => {
    sendError(res, 503, NEWER_DATABASE_MESSAGE, 'SERVICE_UNAVAILABLE');
  });
  app.use((_req, res) => {
    res.set('Cache-Control', 'no-store').type('html').send(page(err.current, err.latest));
  });
  return app;
}

/** Serves the fix page on the usual address until the tray or a signal closes it. */
export function startNewerDatabaseScreen(err: NewerDatabaseError): Server {
  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
  const host = process.env.HOST || '127.0.0.1';
  let server: Server | null = null;
  const close = () => {
    server?.close();
    server?.closeAllConnections?.();
    process.exit(0);
  };
  console.error(`[Tender Tracker] ${err.message}`);
  server = createNewerDatabaseApp(err, close).listen(port, host, () => {
    console.log(`[Tender Tracker] Showing the update-needed page at http://${host}:${port}`);
  });
  process.on('SIGINT', close);
  process.on('SIGTERM', close);
  return server;
}
