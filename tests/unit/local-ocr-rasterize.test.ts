import { describe, it, expect } from 'vitest';
import { rasterizePdfDefault, countPdfPages } from '../../src/server/services/localOcrService.js';

// D7-1: on the 16 Dec live run every scanned PDF page failed with "Failed to execute 'fill' ... not a valid enum
// value of type CanvasFillRule", so scanned notices got no text. A page with filled shapes (what a scan or a
// stamped notice draws) must now turn into a PNG.
function makePdf(): Buffer {
  const content =
    '0.2 0.2 0.8 rg 20 20 160 100 re f\n0 0 0 rg BT /F1 24 Tf 30 150 Td (Hello Tender) Tj ET\n40 40 m 120 40 l 80 100 l f*\n';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out +=
    `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` +
    offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

describe('PDF page rasterizing for scanned-document OCR (D7-1)', () => {
  it('turns a page with filled shapes into a PNG instead of failing on the fill rule', async () => {
    const pages = await rasterizePdfDefault(makePdf(), 1, { ignoreTestShortcut: true });
    expect(pages).toHaveLength(1);
    expect(pages[0].subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  });

  it('still rasterizes when the PDF library was already loaded by a page count', async () => {
    expect(await countPdfPages(makePdf())).toBe(1);
    const pages = await rasterizePdfDefault(makePdf(), 1, { ignoreTestShortcut: true });
    expect(pages).toHaveLength(1);
  });
});
