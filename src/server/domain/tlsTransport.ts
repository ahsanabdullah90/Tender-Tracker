import crypto from 'crypto';
import https from 'https';
import {
  Agent as UndiciAgent,
  fetch as undiciFetch,
  type Dispatcher as UndiciDispatcher,
  type RequestInit as UndiciRequestInit
} from 'undici';

const NATIVE_GLOBAL_FETCH = globalThis.fetch;

// Agent socket timeout ceiling (90s) sits above per-request timeouts (35s EPMS, 45s-90s PDFs)
// so individual request timeouts control slow-network cutoffs rather than agent pooling.
export const sslTolerantAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: false,
  timeout: 90000
});

/**
 * Legacy cipher list excluding ECDHE-RSA-AES256-SHA384 / ECDHE-RSA-AES256-GCM-SHA384,
 * which trigger record-layer failures (ERR_SSL_WRONG_VERSION_NUMBER / ECONNRESET)
 * on older IIS 7.5 endpoints such as eproc.punjab.gov.pk.
 */
export const LEGACY_TLS_CIPHERS = 'DEFAULT:!ECDHE-RSA-AES256-SHA384:!ECDHE-RSA-AES256-GCM-SHA384:@SECLEVEL=0';

export const legacySslTolerantAgent = new https.Agent({
  rejectUnauthorized: false,
  ciphers: LEGACY_TLS_CIPHERS,
  minVersion: 'TLSv1',
  maxVersion: 'TLSv1.2',
  secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT,
  keepAlive: false,
  timeout: 90000
});

/**
 * Creates a fresh Undici dispatcher for native fetch()-based API scrapers,
 * tolerating self-signed or expired public procurement TLS certificates while keeping
 * keep-alive pooling enabled.
 */
export function createSslTolerantDispatcher(): UndiciAgent {
  return new UndiciAgent({
    connect: { rejectUnauthorized: false }
  });
}

/**
 * Shared Undici dispatcher singleton for native fetch()-based API scrapers and portal auth.
 */
export const sslTolerantDispatcher = createSslTolerantDispatcher();

/**
 * Shared keep-alive Undici dispatcher for UNGM (`www.ungm.org`), which occasionally drops cold
 * TCP SYNs: a 10s connect timeout fails fast for retries while keep-alive reuses warm sockets
 * across listing search, detail enrichment, and document downloads.
 */
export const ungmKeepAliveDispatcher = new UndiciAgent({
  connect: { timeout: 15_000 },
  keepAliveTimeout: 60_000,
  keepAliveMaxTimeout: 120_000
});

/**
 * Adds an undici `dispatcher` to global `fetch` options. Node's fetch honours it at runtime, but the
 * `undici` package's Agent and the `undici-types` Dispatcher bundled with @types/node are nominally
 * different types, so the join is made here once instead of at every call site.
 */
function withDispatcher(init: Omit<RequestInit, 'dispatcher'>, dispatcher: unknown): RequestInit {
  return { ...init, dispatcher } as RequestInit;
}

/**
 * Dispatches a request through an `undici` dispatcher while preserving `globalThis.fetch` mocks/spies in tests.
 * Node 22's built-in `globalThis.fetch` bundles an older internal undici incompatible with `undici@8` dispatchers,
 * so real requests route through `undici.fetch` directly.
 */
export function fetchWithDispatcher(
  input: string | URL,
  init: Omit<RequestInit, 'dispatcher'>,
  dispatcher: UndiciDispatcher
): Promise<Response> {
  const reqInit = withDispatcher(init, dispatcher);
  if (globalThis.fetch !== NATIVE_GLOBAL_FETCH || 'mock' in globalThis.fetch) {
    return globalThis.fetch(input, reqInit);
  }
  return undiciFetch(input, reqInit as unknown as UndiciRequestInit) as unknown as Promise<Response>;
}

/**
 * Returns true when an HTTPS error specifically indicates a TLS handshake or record-layer cipher mismatch
 * (not a transient socket reset), making the host eligible for TTL-bounded legacy TLS caching.
 */
/** `code message` of a transport error, tolerant of null and non-Error values. */
function transportErrorInfo(err: unknown): string {
  if (!err || typeof err !== 'object') return ' ';
  const e = err as { code?: unknown; message?: unknown };
  return `${e.code || ''} ${e.message || ''}`;
}

export function isStrictTlsHandshakeError(err: unknown): boolean {
  const info = transportErrorInfo(err);
  return /wrong version number|EPROTO|ERR_SSL|TLSV1|UNSUPPORTED_PROTOCOL/i.test(info);
}

/**
 * Returns true when an HTTPS error indicates a TLS handshake mismatch or transient socket reset
 * that should be retried once with legacySslTolerantAgent.
 */
export function isTlsFallbackError(err: unknown): boolean {
  if (isStrictTlsHandshakeError(err)) return true;
  const info = transportErrorInfo(err);
  return /ECONNRESET|socket hang up/i.test(info);
}

export const PERMANENT_LEGACY_TLS_HOSTS = new Set<string>([
  'eproc.punjab.gov.pk',
  'epms.ppra.gov.pk',
  'psda.punjab.gov.pk'
]);

const LEGACY_TLS_TTL_MS = 30 * 60 * 1000;
const legacyTlsHosts = new Map<string, number>();

export function resetLegacyTlsHostsForTests(): void {
  legacyTlsHosts.clear();
}

export function markLegacyTlsHost(hostname: string): void {
  if (!hostname) return;
  legacyTlsHosts.set(hostname.toLowerCase(), Date.now());
}

export function isLegacyTlsHost(hostname: string): boolean {
  const key = hostname.toLowerCase();
  if (PERMANENT_LEGACY_TLS_HOSTS.has(key)) return true;
  const cachedAt = legacyTlsHosts.get(key);
  if (cachedAt === undefined) return false;
  if (Date.now() - cachedAt > LEGACY_TLS_TTL_MS) {
    legacyTlsHosts.delete(key);
    return false;
  }
  return true;
}

/**
 * Merges an existing Cookie header string with incoming Set-Cookie headers,
 * returning an updated Cookie header string (or undefined when empty).
 */
export function mergeCookieHeaders(existing?: string, setCookieHeaders?: string | string[]): string | undefined {
  const map = new Map<string, string>();
  for (const part of (existing || '').split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq > 0) map.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim());
  }
  const incoming = Array.isArray(setCookieHeaders) ? setCookieHeaders : setCookieHeaders ? [setCookieHeaders] : [];
  for (const raw of incoming) {
    const pair = raw.split(';')[0]?.trim() || '';
    const eq = pair.indexOf('=');
    if (eq > 0) map.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
  if (map.size === 0) return undefined;
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}
