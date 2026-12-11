import net from 'net';
import tls from 'tls';
import crypto from 'crypto';
import type { DigestSummary } from '../../shared/types.js';
import { validateExternalHostname, type HostValidationResult } from './urlSafety.js';

export interface SmtpDeliveryConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  to: string;
}

export interface FormattedDigestEmail {
  subject: string;
  text: string;
  html: string;
  rawMime: string;
  from: string;
  recipients: string[];
}

export interface SendSmtpOptions {
  allowPrivateHost?: boolean;
  timeoutMs?: number;
  rejectUnauthorized?: boolean;
}

const SIMPLE_EMAIL_RE = /^[^\s@<>()\\,;:"']+@[^\s@<>()\\,;:"']+\.[^\s@<>()\\,;:"']{2,}$/;

export function isValidEmailAddress(addr: string): boolean {
  const trimmed = addr.trim();
  if (!trimmed || trimmed.length > 254) return false;
  if (/[\r\n\0]/.test(trimmed)) return false;
  return SIMPLE_EMAIL_RE.test(trimmed);
}

export function parseEmailRecipients(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,;]/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export function validateSmtpHost(host: string): HostValidationResult {
  return validateExternalHostname(host);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHref(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Ignore invalid URL
  }
  return '';
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function normalizeCrlf(value: string): string {
  return value.replace(/\r?\n/g, '\r\n');
}

function applyDotStuffing(rawMime: string): string {
  return normalizeCrlf(rawMime).replace(/(^|\r\n)\./g, '$1..');
}

/**
 * Formats a `DigestSummary` into plain text, sanitized HTML table, and RFC 5322 MIME payload.
 */
export function formatDigestEmail(summary: DigestSummary, from: string, recipients: string[]): FormattedDigestEmail {
  const safeFrom = sanitizeHeaderValue(from);
  const safeRecipients = recipients.map(sanitizeHeaderValue);
  const subject = sanitizeHeaderValue(
    `[Tender Tracker] Daily Digest: ${summary.closingSoonCount} closing within ${summary.withinHours}h, ${summary.unacknowledgedCorrigendaCount} unread corrigenda`
  );

  const watch = (summary.portalWatch ?? []).map(p => `${p.portal_name}: ${p.line}`).join('; ');
  const textLines: string[] = [
    `Tender Tracker Daily Procurement Digest (${summary.generatedAt})`,
    `Window: Next ${summary.withinHours} hours`,
    `- Closing soon: ${summary.closingSoonCount}`,
    `- Unread corrigenda: ${summary.unacknowledgedCorrigendaCount}`,
    `- New matches (24h): ${summary.newMatchesLast24hCount}`,
    ...(watch ? [`- Portal watch: ${watch}`] : []),
    ''
  ];

  if (summary.closingSoon.length === 0) {
    textLines.push('No urgent closing tenders inside the alert window.');
  } else {
    textLines.push('Upcoming Closing Tenders:');
    for (const item of summary.closingSoon) {
      const safeUrl = sanitizeHref(item.direct_url);
      const refPart = item.reference_no ? ` [Ref: ${item.reference_no}]` : '';
      textLines.push(
        `* ${item.title}${refPart} — ${item.organization} (${item.portal_name}) | Status: ${item.pipeline_status} | Closes: ${item.closing_date_formatted} (${item.hours_remaining}h left)${safeUrl ? ` | ${safeUrl}` : ''}`
      );
    }
  }
  const text = textLines.join('\r\n');

  const rowsHtml = summary.closingSoon
    .map(item => {
      const safeUrl = sanitizeHref(item.direct_url);
      const titleCell = safeUrl
        ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.title)}</a>`
        : escapeHtml(item.title);
      const refHtml = item.reference_no
        ? `<div style="color:#64748b;font-size:12px;">Ref: ${escapeHtml(item.reference_no)}</div>`
        : '';
      return `<tr>
        <td style="padding:8px;border:1px solid #cbd5e1;vertical-align:top;">${titleCell}${refHtml}</td>
        <td style="padding:8px;border:1px solid #cbd5e1;vertical-align:top;">${escapeHtml(item.organization)}</td>
        <td style="padding:8px;border:1px solid #cbd5e1;vertical-align:top;">${escapeHtml(item.portal_name)}</td>
        <td style="padding:8px;border:1px solid #cbd5e1;vertical-align:top;">${escapeHtml(item.pipeline_status)}</td>
        <td style="padding:8px;border:1px solid #cbd5e1;vertical-align:top;">${escapeHtml(item.closing_date_formatted)} (${item.hours_remaining}h)</td>
      </tr>`;
    })
    .join('\r\n');

  const tableSection =
    summary.closingSoon.length === 0
      ? '<p style="color:#475569;">No urgent closing tenders inside the alert window.</p>'
      : `<table style="border-collapse:collapse;width:100%;font-size:13px;">
          <thead>
            <tr style="background:#f1f5f9;text-align:left;">
              <th style="padding:8px;border:1px solid #cbd5e1;">Tender</th>
              <th style="padding:8px;border:1px solid #cbd5e1;">Organization</th>
              <th style="padding:8px;border:1px solid #cbd5e1;">Portal</th>
              <th style="padding:8px;border:1px solid #cbd5e1;">Status</th>
              <th style="padding:8px;border:1px solid #cbd5e1;">Deadline</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>`;

  const html = `<!doctype html>
<html>
<body style="font-family:Arial,Helvetica,sans-serif;color:#0f172a;line-height:1.45;">
  <h2 style="margin-bottom:6px;">Tender Tracker Daily Digest</h2>
  <p style="margin-top:0;color:#475569;font-size:13px;">Generated ${escapeHtml(summary.generatedAt)} · Window: ${summary.withinHours}h</p>
  <p style="font-size:14px;">
    <strong>Closing soon:</strong> ${summary.closingSoonCount} &nbsp;|&nbsp;
    <strong>Unread corrigenda:</strong> ${summary.unacknowledgedCorrigendaCount} &nbsp;|&nbsp;
    <strong>New in 24h:</strong> ${summary.newMatchesLast24hCount}
  </p>
  ${watch ? `<p style="font-size:14px;"><strong>Portal watch:</strong> ${escapeHtml(watch)}</p>` : ''}
  ${tableSection}
</body>
</html>`;

  const boundary = `tt_digest_${crypto.randomBytes(12).toString('hex')}`;
  const domainPart = safeFrom.split('@')[1] || 'tender-tracker.local';
  const messageId = `<${crypto.randomUUID()}@${domainPart}>`;

  const mimeLines = [
    `From: <${safeFrom}>`,
    `To: ${safeRecipients.map(r => `<${r}>`).join(', ')}`,
    `Subject: ${subject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="utf-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    text,
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="utf-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    normalizeCrlf(html),
    '',
    `--${boundary}--`,
    ''
  ];

  const rawMime = applyDotStuffing(mimeLines.join('\r\n'));
  return { subject, text, html, rawMime, from: safeFrom, recipients: safeRecipients };
}

interface SmtpResponse {
  code: number;
  lines: string[];
}

class SmtpLineReader {
  private buffer = '';
  private waiters: Array<{ resolve: (res: SmtpResponse) => void; reject: (err: Error) => void }> = [];
  private currentLines: string[] = [];
  private closedError: Error | null = null;
  private socket: net.Socket | null = null;

  private readonly onData = (chunk: Buffer | string) => {
    this.buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    while (true) {
      const nlIdx = this.buffer.indexOf('\n');
      if (nlIdx === -1) break;
      const line = this.buffer.slice(0, nlIdx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(nlIdx + 1);
      this.currentLines.push(line);
      const match = /^(\d{3})([ -])/.exec(line);
      if (match && match[2] === ' ') {
        const code = Number(match[1]);
        const lines = this.currentLines.splice(0, this.currentLines.length);
        const waiter = this.waiters.shift();
        if (waiter) waiter.resolve({ code, lines });
      } else if (!match) {
        const lines = this.currentLines.splice(0, this.currentLines.length);
        const waiter = this.waiters.shift();
        if (waiter) waiter.reject(new Error(`Malformed SMTP response: ${lines.join(' | ')}`));
      }
    }
  };

  private readonly onError = (err: Error) => {
    this.failAll(err);
  };

  private readonly onClose = () => {
    this.failAll(new Error('SMTP connection closed unexpectedly'));
  };

  private failAll(err: Error) {
    if (!this.closedError) this.closedError = err;
    while (this.waiters.length > 0) {
      this.waiters.shift()!.reject(err);
    }
  }

  attach(socket: net.Socket): void {
    this.detach();
    this.socket = socket;
    this.closedError = null;
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
  }

  detach(): void {
    if (!this.socket) return;
    this.socket.off('data', this.onData);
    this.socket.off('error', this.onError);
    this.socket.off('close', this.onClose);
    this.socket = null;
  }

  readResponse(): Promise<SmtpResponse> {
    if (this.closedError) return Promise.reject(this.closedError);
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }
}

async function expectCommand(
  socket: net.Socket,
  reader: SmtpLineReader,
  command: string,
  expectedCodes: number[],
  label: string
): Promise<SmtpResponse> {
  const wait = reader.readResponse();
  socket.write(`${command}\r\n`);
  const res = await wait;
  if (!expectedCodes.includes(res.code)) {
    throw new Error(`SMTP ${label} rejected (${res.code}): ${res.lines[res.lines.length - 1] || 'unknown error'}`);
  }
  return res;
}

function connectSocket(
  host: string,
  port: number,
  secure: boolean,
  timeoutMs: number,
  rejectUnauthorized: boolean
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({ host, port, servername: host, rejectUnauthorized })
      : net.connect({ host, port });

    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onTimeout = () => {
      socket.destroy(new Error(`SMTP connection timed out after ${timeoutMs}ms`));
    };
    const onReady = () => {
      cleanup();
      resolve(socket);
    };
    const cleanup = () => {
      socket.off('error', onError);
      socket.off('timeout', onTimeout);
      socket.off(secure ? 'secureConnect' : 'connect', onReady);
    };

    socket.setTimeout(timeoutMs);
    socket.on('error', onError);
    socket.on('timeout', onTimeout);
    socket.once(secure ? 'secureConnect' : 'connect', onReady);
  });
}

function upgradeToStartTls(
  plainSocket: net.Socket,
  host: string,
  timeoutMs: number,
  rejectUnauthorized: boolean
): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const tlsSocket = tls.connect({
      socket: plainSocket,
      servername: host,
      rejectUnauthorized
    });
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onTimeout = () => {
      tlsSocket.destroy(new Error(`SMTP STARTTLS handshake timed out after ${timeoutMs}ms`));
    };
    const onSecure = () => {
      cleanup();
      resolve(tlsSocket);
    };
    const cleanup = () => {
      tlsSocket.off('error', onError);
      tlsSocket.off('timeout', onTimeout);
      tlsSocket.off('secureConnect', onSecure);
    };
    tlsSocket.setTimeout(timeoutMs);
    tlsSocket.on('error', onError);
    tlsSocket.on('timeout', onTimeout);
    tlsSocket.once('secureConnect', onSecure);
  });
}

/**
 * Delivers an already formatted email over SMTP (direct TLS on 465 or STARTTLS/plain on 587)
 * using zero third-party dependencies. Never logs or throws credentials (`SEC-4`).
 */
export async function sendSmtpMail(
  config: SmtpDeliveryConfig,
  email: FormattedDigestEmail,
  opts: SendSmtpOptions = {}
): Promise<void> {
  const hostTrimmed = config.host.trim();
  if (!opts.allowPrivateHost) {
    const verdict = validateSmtpHost(hostTrimmed);
    if (!verdict.valid) {
      throw new Error(`Blocked unsafe SMTP host: ${verdict.reason}`);
    }
  } else if (!hostTrimmed) {
    throw new Error('SMTP host is required');
  }

  const port = Math.floor(Number(config.port));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid SMTP port');
  }
  if (!isValidEmailAddress(email.from)) {
    throw new Error('Invalid SMTP sender email address');
  }
  if (email.recipients.length === 0 || email.recipients.some(r => !isValidEmailAddress(r))) {
    throw new Error('At least one valid recipient email address is required');
  }

  const timeoutMs = opts.timeoutMs ?? 15_000;
  const rejectUnauthorized = opts.rejectUnauthorized ?? true;
  let activeSocket: net.Socket | null = null;
  const reader = new SmtpLineReader();

  try {
    activeSocket = await connectSocket(hostTrimmed, port, config.secure, timeoutMs, rejectUnauthorized);
    activeSocket.setTimeout(timeoutMs, () => {
      activeSocket?.destroy(new Error(`SMTP operation timed out after ${timeoutMs}ms`));
    });
    reader.attach(activeSocket);

    const greeting = await reader.readResponse();
    if (greeting.code !== 220) {
      throw new Error(`SMTP greeting rejected (${greeting.code}): ${greeting.lines[greeting.lines.length - 1] || ''}`);
    }

    let ehlo = await expectCommand(activeSocket, reader, 'EHLO tender-tracker.local', [250], 'EHLO');
    const supportsStartTls = ehlo.lines.some(line => /\bSTARTTLS\b/i.test(line));

    if (!config.secure && supportsStartTls) {
      await expectCommand(activeSocket, reader, 'STARTTLS', [220], 'STARTTLS');
      reader.detach();
      activeSocket = await upgradeToStartTls(activeSocket, hostTrimmed, timeoutMs, rejectUnauthorized);
      reader.attach(activeSocket);
      ehlo = await expectCommand(activeSocket, reader, 'EHLO tender-tracker.local', [250], 'EHLO');
    }

    const user = config.user.trim();
    const pass = config.pass;
    if (user && pass) {
      const authLine = ehlo.lines.find(line => /\bAUTH\b/i.test(line)) || '';
      if (/\bPLAIN\b/i.test(authLine) && !/\bLOGIN\b/i.test(authLine)) {
        const plainToken = Buffer.from(`\0${user}\0${pass}`, 'utf8').toString('base64');
        await expectCommand(activeSocket, reader, `AUTH PLAIN ${plainToken}`, [235], 'AUTH PLAIN');
      } else {
        await expectCommand(activeSocket, reader, 'AUTH LOGIN', [334], 'AUTH LOGIN');
        await expectCommand(
          activeSocket,
          reader,
          Buffer.from(user, 'utf8').toString('base64'),
          [334],
          'AUTH LOGIN user'
        );
        await expectCommand(
          activeSocket,
          reader,
          Buffer.from(pass, 'utf8').toString('base64'),
          [235],
          'AUTH LOGIN pass'
        );
      }
    }

    await expectCommand(activeSocket, reader, `MAIL FROM:<${email.from}>`, [250], 'MAIL FROM');
    for (const recipient of email.recipients) {
      await expectCommand(activeSocket, reader, `RCPT TO:<${recipient}>`, [250, 251], 'RCPT TO');
    }

    await expectCommand(activeSocket, reader, 'DATA', [354], 'DATA');
    const dataWait = reader.readResponse();
    activeSocket.write(`${email.rawMime}\r\n.\r\n`);
    const dataRes = await dataWait;
    if (dataRes.code !== 250) {
      throw new Error(
        `SMTP DATA rejected (${dataRes.code}): ${dataRes.lines[dataRes.lines.length - 1] || 'unknown error'}`
      );
    }

    try {
      await expectCommand(activeSocket, reader, 'QUIT', [221, 250], 'QUIT');
    } catch {
      // Server may close socket cleanly immediately on QUIT
    }
  } finally {
    reader.detach();
    if (activeSocket && !activeSocket.destroyed) {
      activeSocket.destroy();
    }
  }
}

export async function sendDigestEmail(
  config: SmtpDeliveryConfig,
  summary: DigestSummary,
  opts: SendSmtpOptions = {}
): Promise<void> {
  const recipients = parseEmailRecipients(config.to);
  if (recipients.length === 0 || recipients.some(r => !isValidEmailAddress(r))) {
    throw new Error('At least one valid SMTP recipient email address is required');
  }
  const from = (config.from || config.user || '').trim();
  if (!isValidEmailAddress(from)) {
    throw new Error('Valid SMTP sender (From) email address is required');
  }
  const formatted = formatDigestEmail(summary, from, recipients);
  await sendSmtpMail(config, formatted, opts);
}
