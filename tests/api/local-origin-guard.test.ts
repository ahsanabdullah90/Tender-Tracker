import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import {
  evaluateLocalRequest,
  hostnameFromHostHeader,
  localOriginGuard
} from '../../src/server/routes/localOriginGuard.js';

describe('localOriginGuard', () => {
  afterEach(() => {
    delete process.env.TT_ALLOWED_HOSTS;
  });

  it('parses hostnames from Host headers including IPv6 literals', () => {
    expect(hostnameFromHostHeader('127.0.0.1:3000')).toBe('127.0.0.1');
    expect(hostnameFromHostHeader('LOCALHOST')).toBe('localhost');
    expect(hostnameFromHostHeader('[::1]:3000')).toBe('[::1]');
  });

  it('accepts loopback hosts without browser headers (curl, tests, scripts)', () => {
    expect(evaluateLocalRequest({ host: '127.0.0.1:3000' }).ok).toBe(true);
    expect(evaluateLocalRequest({ host: 'localhost:3000' }).ok).toBe(true);
    expect(evaluateLocalRequest({ host: '[::1]:3000' }).ok).toBe(true);
  });

  it('rejects DNS-rebinding hosts and missing Host', () => {
    expect(evaluateLocalRequest({ host: 'evil.example.com:3000' }).ok).toBe(false);
    expect(evaluateLocalRequest({ host: '192.168.1.20:3000' }).ok).toBe(false);
    expect(evaluateLocalRequest({}).ok).toBe(false);
  });

  it('allows extra hosts via TT_ALLOWED_HOSTS', () => {
    process.env.TT_ALLOWED_HOSTS = 'tender-box.lan';
    expect(evaluateLocalRequest({ host: 'tender-box.lan:3000' }).ok).toBe(true);
  });

  it('accepts same-origin Origin and rejects other sites and other localhost ports', () => {
    expect(evaluateLocalRequest({ host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' }).ok).toBe(true);
    expect(evaluateLocalRequest({ host: '127.0.0.1:3000', origin: 'https://evil.example.com' }).ok).toBe(false);
    expect(evaluateLocalRequest({ host: '127.0.0.1:3000', origin: 'http://127.0.0.1:8080' }).ok).toBe(false);
    expect(evaluateLocalRequest({ host: '127.0.0.1:3000', origin: 'null' }).ok).toBe(false);
  });

  it('enforces Sec-Fetch-Site same-origin/none', () => {
    expect(evaluateLocalRequest({ host: 'localhost:3000', secFetchSite: 'same-origin' }).ok).toBe(true);
    expect(evaluateLocalRequest({ host: 'localhost:3000', secFetchSite: 'none' }).ok).toBe(true);
    expect(evaluateLocalRequest({ host: 'localhost:3000', secFetchSite: 'cross-site' }).ok).toBe(false);
    expect(evaluateLocalRequest({ host: 'localhost:3000', secFetchSite: 'same-site' }).ok).toBe(false);
  });

  it('returns a 403 FORBIDDEN envelope from the middleware', async () => {
    const app = express();
    app.use(localOriginGuard);
    app.get('/api/backups/x/download', (_req, res) => res.send('db-bytes'));

    const ok = await request(app).get('/api/backups/x/download');
    expect(ok.status).toBe(200);

    const crossSite = await request(app)
      .get('/api/backups/x/download')
      .set('Sec-Fetch-Site', 'cross-site');
    expect(crossSite.status).toBe(403);
    expect(crossSite.body).toMatchObject({ success: false, code: 'FORBIDDEN' });

    const rebinding = await request(app).get('/api/backups/x/download').set('Host', 'attacker.test');
    expect(rebinding.status).toBe(403);
  });
});
