import { countPdfPages, rasterizePdfDefault } from './localOcrService.js';

/**
 * Vision reads at most this many pages of a PDF, for every engine (AI-10). The closing date and
 * reference sit on the first pages, and a 30-100 page scan would otherwise be billed page by page
 * (or rejected by Claude above its page limit).
 */
export const VISION_MAX_PDF_PAGES = 3;

export interface VisionFilePart {
  base64Data: string;
  mimeType: string;
}

export interface VisionPdfPorts {
  countPages: (buf: Buffer) => Promise<number | null>;
  rasterize: (buf: Buffer, maxPages: number) => Promise<Buffer[]>;
}

const defaultPorts: VisionPdfPorts = { countPages: countPdfPages, rasterize: rasterizePdfDefault };

/**
 * The file parts to send to a Vision model: the original file, or, for a PDF longer than
 * `VISION_MAX_PDF_PAGES`, its first pages as PNG images. Falls back to the original file when the
 * pages cannot be rendered.
 */
export async function prepareVisionParts(
  buffer: Buffer,
  mimeType: string,
  ports: VisionPdfPorts = defaultPorts
): Promise<VisionFilePart[]> {
  const original: VisionFilePart[] = [{ base64Data: buffer.toString('base64'), mimeType }];
  const isPdf = mimeType === 'application/pdf' || buffer.subarray(0, 5).toString('latin1') === '%PDF-';
  if (!isPdf) return original;
  const pageCount = await ports.countPages(buffer);
  if (pageCount === null || pageCount <= VISION_MAX_PDF_PAGES) return original;
  try {
    const pages = await ports.rasterize(buffer, VISION_MAX_PDF_PAGES);
    if (pages.length === 0) return original;
    return pages.map(png => ({ base64Data: png.toString('base64'), mimeType: 'image/png' }));
  } catch {
    return original; // rendering failed (no canvas): send the whole file as before
  }
}
