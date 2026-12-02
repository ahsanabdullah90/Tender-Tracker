import fs from 'fs';
import path from 'path';
import { resolveSafeSubdir } from '../domain/fileUtils.js';
import { isTlsFallbackError } from '../domain/tlsTransport.js';
import { updatePortalHealth, SESSIONS_DIR } from '../db/index.js';
import { sealSecret, SESSION_COOKIE_FILE } from '../db/secretCipher.js';
import { asErrorLike } from '../../shared/errors.js';

export interface AuthResult {
  success: boolean;
  message: string;
  cookies?: string;
}

/**
 * Attempts direct HTTP authentication against known portal login endpoints.
 * Enforces strict TLS certificate verification (`rejectUnauthorized: true`) so
 * credentials are never transmitted to an unverified endpoint.
 */
export async function authenticatePortal(
  portalId: string,
  username: string,
  password: string,
  customLoginUrl?: string
): Promise<AuthResult> {
  const sessionDir = resolveSafeSubdir(SESSIONS_DIR, portalId);
  if (!sessionDir) {
    return {
      success: false,
      message: `Invalid portal identifier: ${portalId}`
    };
  }
  if (!fs.existsSync(sessionDir)) {
    fs.mkdirSync(sessionDir, { recursive: true });
  }

  // 1. Specific handler for Tender Services Pakistan
  if (portalId === 'tender_services') {
    const loginUrl = customLoginUrl || 'https://tenderservice.pk/permits/login.php';
    const isHttps = /^https:\/\//i.test(loginUrl);
    const isLoopbackHttp = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(loginUrl);
    if (!isHttps && !isLoopbackHttp) {
      return {
        success: false,
        message: 'Login aborted: credentialed authentication requires HTTPS.'
      };
    }
    try {
      const params = new URLSearchParams();
      params.append('email', username);
      params.append('password', password);

      const requestOptions: RequestInit = {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(15000),
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          Referer: loginUrl
        },
        body: params.toString()
      };
      let res: Response;
      try {
        res = await fetch(loginUrl, requestOptions);
      } catch (errCaught) {
        const err = asErrorLike(errCaught);
        const cause = err.cause ? asErrorLike(err.cause) : err;
        const tlsInfo = `${err?.code || ''} ${err?.message || ''} ${cause?.code || ''} ${cause?.message || ''}`;
        if (
          isTlsFallbackError(err) ||
          isTlsFallbackError(cause) ||
          /certificate|CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|ERR_TLS/i.test(
            tlsInfo
          )
        ) {
          return {
            success: false,
            message:
              'Login aborted: portal TLS certificate verification failed. Use interactive browser login if the portal uses a self-signed certificate.'
          };
        }
        throw err;
      }

      if (typeof res.status === 'number' && res.status >= 400) {
        return {
          success: false,
          message: `Login endpoint returned HTTP ${res.status}. Please verify credentials or login URL.`
        };
      }

      const bodyText = await res.text();

      // Check failure indicators from tenderservice.pk login.php
      if (
        bodyText.includes('Wrong Password Given') ||
        bodyText.includes('Payments missing') ||
        bodyText.includes('Invalid credentials')
      ) {
        return {
          success: false,
          message: 'Invalid credentials or payment missing. Please check your Tender Services email and key.'
        };
      }

      // Extract cookies from Set-Cookie headers
      let cookieHeader = '';
      if (typeof res.headers.getSetCookie === 'function') {
        const rawCookies: string[] = res.headers.getSetCookie();
        cookieHeader = rawCookies.map(c => c.split(';')[0]).join('; ');
      } else {
        const raw = res.headers.get('set-cookie');
        if (raw) {
          cookieHeader = raw.split(';')[0];
        }
      }

      // Persist the session cookies, sealed like the portal_health copy (SEC-10)
      if (cookieHeader) {
        fs.writeFileSync(path.resolve(sessionDir, SESSION_COOKIE_FILE), sealSecret(cookieHeader), {
          encoding: 'utf8',
          mode: 0o600
        });
      }

      updatePortalHealth(portalId, {
        session_cookies: cookieHeader || undefined,
        status: 'online',
        last_error_message: null
      });

      return {
        success: true,
        message: 'Successfully authenticated with tenderservice.pk! Active session saved.',
        cookies: cookieHeader
      };
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      console.error('[PortalAuth] tender_services login error:', err);
      return {
        success: false,
        message: `Network error reaching tenderservice.pk: ${err.message}`
      };
    }
  }

  // 2. Generic portal credentials saving (e.g. EPADS or others)
  updatePortalHealth(portalId, {
    status: 'online',
    last_error_message: null
  });

  return {
    success: true,
    message: 'Credentials saved successfully. You can now scan or launch the browser session.'
  };
}
