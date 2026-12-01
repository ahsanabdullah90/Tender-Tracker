import net from 'net';
import { describe, expect, it } from 'vitest';
import type { DigestSummary } from '../../src/shared/types.js';
import { validateExternalHostname } from '../../src/server/services/urlSafety.js';
import {
  formatDigestEmail,
  isValidEmailAddress,
  parseEmailRecipients,
  sendDigestEmail,
  validateSmtpHost,
  type SmtpDeliveryConfig
} from '../../src/server/services/smtpDigest.js';

function makeSampleSummary(overrides: Partial<DigestSummary> = {}): DigestSummary {
  return {
    generatedAt: '2026-12-01T08:00:00.000Z',
    withinHours: 48,
    closingSoonCount: 1,
    unacknowledgedCorrigendaCount: 2,
    newMatchesLast24hCount: 5,
    closingSoon: [
      {
        id: 't-smtp-1',
        reference_no: 'REF-2026-SMTP',
        title: '.Supply & <script>Solar</script> Grid',
        organization: 'NTDC & PEPCO',
        portal_id: 'epms_ppra',
        portal_name: 'Federal PPRA',
        pipeline_status: 'Watching',
        closing_date: '2026-12-02T11:00:00+05:00',
        closing_date_formatted: '02 Dec 2026',
        hours_remaining: 18.5,
        direct_url: 'https://epms.ppra.gov.pk/public/tenders/123',
        is_bookmarked: 1
      }
    ],
    ...overrides
  };
}

function startMockSmtpServer(opts: { rejectAuth?: boolean } = {}): Promise<{
  port: number;
  commands: string[];
  rawData: () => string;
  close: () => Promise<void>;
}> {
  const commands: string[] = [];
  let capturedData = '';

  const server = net.createServer(socket => {
    let buf = '';
    let inData = false;
    let authStage = 0;

    socket.write('220 mock-smtp.local ESMTP Service Ready\r\n');

    socket.on('data', chunk => {
      buf += chunk.toString('utf8');
      if (inData) {
        const endIdx = buf.indexOf('\r\n.\r\n');
        if (endIdx === -1) return;
        capturedData += buf.slice(0, endIdx);
        buf = buf.slice(endIdx + 5);
        inData = false;
        socket.write('250 2.0.0 Ok: queued as mock-id-1\r\n');
      }

      while (true) {
        const nl = buf.indexOf('\n');
        if (nl === -1) break;
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        commands.push(line);

        if (authStage === 1) {
          authStage = 2;
          socket.write('334 UGFzc3dvcmQ6\r\n');
        } else if (authStage === 2) {
          authStage = 0;
          if (opts.rejectAuth) {
            socket.write('535 5.7.8 Authentication credentials invalid\r\n');
          } else {
            socket.write('235 2.7.0 Authentication successful\r\n');
          }
        } else if (/^EHLO\b/i.test(line)) {
          socket.write('250-mock-smtp.local Hello\r\n250 AUTH LOGIN PLAIN\r\n');
        } else if (/^AUTH LOGIN\b/i.test(line)) {
          authStage = 1;
          socket.write('334 VXNlcm5hbWU6\r\n');
        } else if (/^MAIL FROM:/i.test(line) || /^RCPT TO:/i.test(line)) {
          socket.write('250 2.1.0 Ok\r\n');
        } else if (/^DATA$/i.test(line)) {
          inData = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
          if (buf.length > 0) {
            const endIdx = buf.indexOf('\r\n.\r\n');
            if (endIdx !== -1) {
              capturedData += buf.slice(0, endIdx);
              buf = buf.slice(endIdx + 5);
              inData = false;
              socket.write('250 2.0.0 Ok: queued as mock-id-1\r\n');
            }
          }
          break;
        } else if (/^QUIT$/i.test(line)) {
          socket.write('221 2.0.0 Bye\r\n');
          socket.end();
        } else {
          socket.write('500 Syntax error\r\n');
        }
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      resolve({
        port: addr.port,
        commands,
        rawData: () => capturedData,
        close: () => new Promise(res => server.close(() => res()))
      });
    });
  });
}

describe('Upgrade 2.4: Native SMTP Digest Service & Host SSRF Guard', () => {
  it('validates external hostnames for SSRF protection and accepts public FQDNs', () => {
    for (const blocked of [
      'localhost',
      '127.0.0.1',
      '10.0.0.5',
      '192.168.1.10',
      '[::1]',
      'mail.internal',
      'intranet'
    ]) {
      expect(validateExternalHostname(blocked).valid).toBe(false);
      expect(validateSmtpHost(blocked).valid).toBe(false);
    }
    expect(validateSmtpHost('smtp.gmail.com')).toEqual({ valid: true, host: 'smtp.gmail.com' });
    expect(validateSmtpHost('smtp.office365.com')).toEqual({ valid: true, host: 'smtp.office365.com' });
  });

  it('validates email addresses, parses recipients cleanly, and escapes HTML in formatted emails', () => {
    expect(isValidEmailAddress('bid.manager@firm.com.pk')).toBe(true);
    expect(isValidEmailAddress('bad\r\nBcc:evil@x.com')).toBe(false);
    expect(isValidEmailAddress('no-domain')).toBe(false);

    expect(parseEmailRecipients('a@firm.com, B@firm.com ; a@firm.com')).toEqual(['a@firm.com', 'B@firm.com']);

    const formatted = formatDigestEmail(
      makeSampleSummary({
        closingSoon: [
          {
            ...makeSampleSummary().closingSoon[0],
            direct_url: 'javascript:alert(1)'
          }
        ]
      }),
      'alerts@firm.com',
      ['bid@firm.com']
    );

    expect(formatted.subject).toContain('1 closing within 48h');
    expect(formatted.html).toContain('&lt;script&gt;Solar&lt;/script&gt;');
    expect(formatted.html).toContain('NTDC &amp; PEPCO');
    expect(formatted.html).not.toContain('javascript:');
    expect(formatted.rawMime).toContain('Content-Type: multipart/alternative');
  });

  it('delivers multipart digest mail via local SMTP handshake with AUTH LOGIN and blocks private hosts by default', async () => {
    const server = await startMockSmtpServer();
    try {
      const cfg: SmtpDeliveryConfig = {
        host: '127.0.0.1',
        port: server.port,
        secure: false,
        user: 'digest@firm.com',
        pass: 'super-secret-app-pw',
        from: 'digest@firm.com',
        to: 'lead@firm.com, partner@firm.com'
      };

      // Default SSRF guard blocks 127.0.0.1 unless allowPrivateHost is set
      await expect(sendDigestEmail(cfg, makeSampleSummary())).rejects.toThrow(/Blocked unsafe SMTP host/i);

      // Local test delivery with allowPrivateHost completes full AUTH LOGIN + DATA + QUIT
      await sendDigestEmail(cfg, makeSampleSummary(), { allowPrivateHost: true });

      expect(server.commands[0]).toBe('EHLO tender-tracker.local');
      expect(server.commands).toContain('AUTH LOGIN');
      expect(server.commands).toContain('MAIL FROM:<digest@firm.com>');
      expect(server.commands).toContain('RCPT TO:<lead@firm.com>');
      expect(server.commands).toContain('RCPT TO:<partner@firm.com>');
      expect(server.commands).toContain('DATA');
      expect(server.commands).toContain('QUIT');
      expect(server.rawData()).toContain('REF-2026-SMTP');
      expect(server.rawData()).toContain('NTDC & PEPCO');
    } finally {
      await server.close();
    }
  });

  it('surfaces SMTP authentication errors without leaking passwords', async () => {
    const server = await startMockSmtpServer({ rejectAuth: true });
    const secret = 'never-leak-this-password-123';
    try {
      const cfg: SmtpDeliveryConfig = {
        host: '127.0.0.1',
        port: server.port,
        secure: false,
        user: 'digest@firm.com',
        pass: secret,
        from: 'digest@firm.com',
        to: 'lead@firm.com'
      };
      await expect(sendDigestEmail(cfg, makeSampleSummary(), { allowPrivateHost: true })).rejects.toSatisfy(
        (err: Error) => /535/.test(err.message) && !err.message.includes(secret)
      );
    } finally {
      await server.close();
    }
  });
});
