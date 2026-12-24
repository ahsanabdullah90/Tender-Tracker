/**
 * The made-up internet for the journey test (UP-7): one AKRSP-style tender portal with a tender document, and
 * stand-ins for the two AI services. Nothing here is a real tender, firm or person.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { makePdf, FILLER } from '../fixtures/documents/buildFixtures.js';
import { daysFromNow } from '../setup/dates.js';

export const TENDER_TITLE = 'Supply and Installation of Solar Water Pumping Systems';
const PORTAL = '/akrsp.org.pk';
const TENDER_PAGE = 'https://akrsp.org.pk/tender/90001/';
const DOCUMENT_URL = 'https://akrsp.org.pk/wp-content/uploads/e2e-solar-pumps.pdf';

export interface FakeInternet {
  url: string;
  /** Every request the app made, as `METHOD /host/path`. */
  requests: string[];
  close: () => Promise<void>;
}

/** `dd/mm/yyyy`, the way the portal writes its closing date. */
function portalDate(days: number): string {
  const [year, month, day] = daysFromNow(days).split('-');
  return `${day}/${month}/${year}`;
}

const posts = () => [
  {
    id: 90001,
    date: `${daysFromNow(-2)}T09:00:00`,
    link: TENDER_PAGE,
    title: { rendered: TENDER_TITLE },
    content: {
      rendered:
        '<p>Tender No: E2E/90001. Sealed bids are invited for solar water pumping systems.</p>' +
        `<p><a href="${DOCUMENT_URL}">Bidding document</a></p>`
    }
  }
];

const tenderPage = () =>
  `<html><body><h1>${TENDER_TITLE}</h1><p>Location: Chitral Last Date to Apply: ${portalDate(20)}</p>` +
  `<a href="${DOCUMENT_URL}">Bidding document</a></body></html>`;

/** The fit check wants one verdict per numbered line; every other AI feature gets plain text. */
function aiText(requestBody: string): string {
  const numbers = [...requestBody.matchAll(/\{\\"n\\":(\d+)/g)].map(m => Number(m[1]));
  if (numbers.length === 0) return 'Stub AI answer: supply and installation of solar water pumping systems.';
  return JSON.stringify({ results: numbers.map(n => ({ n, fit: 88, why: 'Stubbed fit verdict' })) });
}

export async function startFakeInternet(): Promise<FakeInternet> {
  const requests: string[] = [];
  const document = makePdf([TENDER_TITLE, 'Bidding document for the end-to-end test.', ...FILLER]);
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk as Buffer));
    req.on('end', () => {
      const [pathName] = (req.url || '/').split('?');
      requests.push(`${req.method} ${pathName}`);
      const body = Buffer.concat(chunks).toString('utf8');
      const send = (type: string, content: string | Buffer) => {
        res.writeHead(200, { 'content-type': type, 'content-length': Buffer.byteLength(content) });
        res.end(req.method === 'HEAD' ? undefined : content);
      };
      const json = (value: unknown) => send('application/json', JSON.stringify(value));

      if (pathName === `${PORTAL}/wp-json/wp/v2/tender`) return json(posts());
      if (pathName === `${PORTAL}/tender/90001/`) return send('text/html; charset=utf-8', tenderPage());
      if (pathName === `${PORTAL}/wp-content/uploads/e2e-solar-pumps.pdf`) return send('application/pdf', document);
      if (pathName.startsWith('/api.anthropic.com/') && pathName.endsWith('/messages')) {
        return json({
          content: [{ type: 'text', text: aiText(body) }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 10, output_tokens: 10 }
        });
      }
      if (pathName.startsWith('/api.deepseek.com/') && pathName.endsWith('/chat/completions')) {
        return json({
          choices: [{ message: { content: aiText(body) }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 10 }
        });
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      })
  };
}
