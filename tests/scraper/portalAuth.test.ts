import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { authenticatePortal } from '../../src/server/scrapers/portalAuth.js';
import { initDatabase, getPortalHealthList, SESSIONS_DIR } from '../../src/server/db/index.js';
import { openSecret } from '../../src/server/db/secretCipher.js';

describe('portalAuth', () => {
  let server: http.Server;
  let serverPort: number;
  let serverLoginUrl: string;

  beforeEach(async () => {
    initDatabase();

    await new Promise<void>(resolve => {
      server = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => (body += chunk));
        req.on('end', () => {
          const params = new URLSearchParams(body);
          const email = params.get('email');
          const password = params.get('password');

          if (email === 'user@example.com' && password === 'validPass123') {
            res.writeHead(200, {
              'Set-Cookie': ['PHPSESSID=session_secret_12345; path=/', 'logged_in=1; path=/'],
              'Content-Type': 'text/html'
            });
            res.end('<html><body>Welcome to Dashboard</body></html>');
          } else if (password === 'wrong') {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end('<html><body>Wrong Password Given. Please try again.</body></html>');
          } else {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end('<html><body>Invalid credentials</body></html>');
          }
        });
      });

      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as any;
        serverPort = addr.port;
        serverLoginUrl = `http://127.0.0.1:${serverPort}/login.php`;
        resolve();
      });
    });
  });

  afterEach(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it('authenticates successfully for tender_services and persists cookies', async () => {
    const result = await authenticatePortal('tender_services', 'user@example.com', 'validPass123', serverLoginUrl);

    expect(result.success).toBe(true);
    expect(result.cookies).toContain('PHPSESSID=session_secret_12345');

    // Verify cookies file written to SESSIONS_DIR
    const cookieFile = path.resolve(SESSIONS_DIR, 'tender_services', 'cookies.txt');
    expect(fs.existsSync(cookieFile)).toBe(true);
    // SEC-10: the on-disk copy is sealed, never plaintext
    const stored = fs.readFileSync(cookieFile, 'utf8');
    expect(stored.startsWith('enc:v1:')).toBe(true);
    expect(stored).not.toContain('session_secret_12345');
    expect(openSecret(stored)).toContain('session_secret_12345');

    // Verify portal health status updated to online
    const portal = getPortalHealthList().find(p => p.portal_id === 'tender_services');
    expect(portal?.status).toBe('online');
    expect(portal?.last_error_message).toBeNull();
  });

  it('handles invalid credentials response cleanly', async () => {
    const result = await authenticatePortal('tender_services', 'user@example.com', 'wrong', serverLoginUrl);

    expect(result.success).toBe(false);
    expect(result.message).toContain('Invalid credentials or payment missing');
  });

  it('handles network connection failures gracefully', async () => {
    const result = await authenticatePortal(
      'tender_services',
      'user@example.com',
      'pass',
      'http://127.0.0.1:1/nonexistent' // Non-listening port
    );

    expect(result.success).toBe(false);
    expect(result.message).toContain('Network error reaching tenderservice.pk');
  });

  it('handles generic portal credentials saving without remote HTTP call', async () => {
    const result = await authenticatePortal('epms_ppra', 'epms_user', 'epms_pass');
    expect(result.success).toBe(true);
    expect(result.message).toContain('Credentials saved successfully');

    const epms = getPortalHealthList().find(p => p.portal_id === 'epms_ppra');
    expect(epms?.status).toBe('online');
  });

  it('extracts cookies via fallback set-cookie header when getSetCookie is unavailable', async () => {
    const originalFetch = global.fetch;
    try {
      global.fetch = vi.fn().mockResolvedValue({
        text: async () => '<html><body>Welcome to Dashboard</body></html>',
        headers: {
          get: (name: string) => (name.toLowerCase() === 'set-cookie' ? 'FALLBACK_SESS=secret; path=/' : null)
        }
      } as any);

      const result = await authenticatePortal('tender_services', 'user@example.com', 'pass');

      expect(result.success).toBe(true);
      expect(result.cookies).toBe('FALLBACK_SESS=secret');
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('handles successful response with no cookies gracefully', async () => {
    const originalFetch = global.fetch;
    try {
      global.fetch = vi.fn().mockResolvedValue({
        text: async () => '<html><body>Welcome to Dashboard</body></html>',
        headers: {
          get: () => null
        }
      } as any);

      const result = await authenticatePortal('tender_services', 'user@example.com', 'pass');

      expect(result.success).toBe(true);
      expect(result.cookies).toBe('');
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('marks authentication failed on HTTP 4xx/5xx responses and rejects traversal portalId', async () => {
    const originalFetch = global.fetch;
    try {
      global.fetch = vi.fn().mockResolvedValue({
        status: 403,
        ok: false,
        text: async () => '<html><body>Forbidden</body></html>',
        headers: { get: () => null }
      } as any);

      const httpErrRes = await authenticatePortal('tender_services', 'user@example.com', 'pass');
      expect(httpErrRes.success).toBe(false);
      expect(httpErrRes.message).toContain('HTTP 403');
    } finally {
      global.fetch = originalFetch;
    }

    const badPortal = await authenticatePortal('../escape', 'u', 'p');
    expect(badPortal.success).toBe(false);
    expect(badPortal.message).toContain('Invalid portal identifier');
  });

  it('enforces HTTPS and strict TLS certificate verification on credentialed login without insecure fallback', async () => {
    const httpOnly = await authenticatePortal(
      'tender_services',
      'user@example.com',
      'secret',
      'http://tenderservice.pk/permits/login.php'
    );
    expect(httpOnly.success).toBe(false);
    expect(httpOnly.message).toContain('requires HTTPS');

    const originalFetch = global.fetch;
    try {
      const tlsErr: any = new Error('self signed certificate');
      tlsErr.code = 'DEPTH_ZERO_SELF_SIGNED_CERT';
      const fetchMock = vi.fn().mockRejectedValue(tlsErr);
      global.fetch = fetchMock as any;

      const res = await authenticatePortal('tender_services', 'user@example.com', 'secret');
      expect(res.success).toBe(false);
      expect(res.message).toContain('TLS certificate verification failed');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      global.fetch = originalFetch;
    }
  });
});
