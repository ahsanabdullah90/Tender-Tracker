import fs from 'fs';
import path from 'path';
import { TESSDATA_DIR } from '../db/connection.js';
import { getAppSetting } from '../db/repositories/systemRepo.js';
import { hasValidImageMagicBytes } from '../domain/fileUtils.js';
import { asErrorLike } from '../../shared/errors.js';

export { hasValidImageMagicBytes };

const LOCAL_OCR_DEFAULT_MAX_PAGES = 3;

export interface LocalOcrResult {
  text: string;
  pagesOcred: number;
  engine: 'tesseract.js';
}

export interface LocalOcrPorts {
  recognizeImage: (buf: Buffer) => Promise<string>;
  rasterizePdf: (buf: Buffer, maxPages?: number) => Promise<Buffer[]>;
}

/** Narrow structural views of the optional OCR/raster libraries, which are imported dynamically. */
interface TesseractWorkerLike {
  recognize(image: Buffer): Promise<{ data?: { text?: string } }>;
  terminate?: () => Promise<unknown>;
}
type CreateTesseractWorker = (lang: string, oem: number, opts: Record<string, unknown>) => Promise<TesseractWorkerLike>;
interface TesseractModuleLike {
  createWorker?: CreateTesseractWorker;
  default?: { createWorker?: CreateTesseractWorker };
}
interface Canvas2DLike {
  drawImage: (src: unknown, ...rest: unknown[]) => void;
}
interface CanvasElementLike {
  width: number;
  height: number;
  getContext(kind: '2d'): Canvas2DLike;
  toBuffer(mime: 'image/png'): Buffer;
}
interface CanvasPair {
  canvas: CanvasElementLike;
  context: Canvas2DLike;
}
interface CanvasModuleLike {
  createCanvas?: (width: number, height: number) => CanvasElementLike;
  Image?: new () => { src: Buffer };
  default?: unknown;
  [key: string]: unknown;
}
interface PdfPageLike {
  getViewport(opts: { scale: number }): { width: number; height: number };
  render(opts: Record<string, unknown>): { promise: Promise<void> };
  cleanup?: () => void;
}
interface PdfDocumentLike {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfPageLike>;
  destroy(): Promise<void>;
}
interface PdfjsLike {
  getDocument(opts: Record<string, unknown>): { promise: Promise<PdfDocumentLike> };
}

let tesseractWorkerPromise: Promise<TesseractWorkerLike> | null = null;
let ocrMutex: Promise<void> = Promise.resolve();

function withOcrMutex<T>(task: () => Promise<T>): Promise<T> {
  const next = ocrMutex.then(task, task);
  ocrMutex = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function hasCachedTrainedData(): boolean {
  try {
    return (
      fs.existsSync(path.join(TESSDATA_DIR, 'eng.traineddata')) ||
      fs.existsSync(path.join(TESSDATA_DIR, 'eng.traineddata.gz'))
    );
  } catch {
    return false;
  }
}

async function getOrCreateTesseractWorker(): Promise<TesseractWorkerLike> {
  if (!tesseractWorkerPromise) {
    tesseractWorkerPromise = (async () => {
      const modName = 'tesseract.js';
      const tesseract = (await import(modName)) as TesseractModuleLike;
      const createWorker = tesseract.createWorker || tesseract.default?.createWorker;
      if (typeof createWorker !== 'function') {
        throw new Error('tesseract.js createWorker export not found');
      }
      return createWorker('eng', 1, {
        cachePath: TESSDATA_DIR,
        logger: () => {}
      });
    })().catch(err => {
      tesseractWorkerPromise = null;
      throw err;
    });
  }
  return tesseractWorkerPromise;
}

async function defaultRecognizeImage(buf: Buffer): Promise<string> {
  if (!hasValidImageMagicBytes(buf)) return '';
  // QA-3: never trigger an unmocked traineddata download from the internet during Vitest runs
  if (process.env.VITEST && !hasCachedTrainedData()) return '';

  return withOcrMutex(async () => {
    clearIdleTimer();
    try {
      const worker = await getOrCreateTesseractWorker();
      const res = await worker.recognize(buf);
      return String(res?.data?.text || '').trim();
    } finally {
      scheduleIdleShutdown();
    }
  });
}

/** The Tesseract worker holds ~100 MB; it is released after this long with no OCR work (AI-19). */
const TESSERACT_IDLE_SHUTDOWN_MS = 10 * 60 * 1000;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
}

function scheduleIdleShutdown(): void {
  clearIdleTimer();
  idleTimer = setTimeout(() => {
    idleTimer = null;
    // Queue behind any OCR still running, so a busy worker is never terminated mid-page.
    void withOcrMutex(() => terminateLocalOcrWorker());
  }, TESSERACT_IDLE_SHUTDOWN_MS);
  idleTimer.unref?.();
}

export async function rasterizePdfDefault(
  buf: Buffer,
  maxPages: number = LOCAL_OCR_DEFAULT_MAX_PAGES,
  /** Tests that check the rasterizer itself skip the "no OCR language data under Vitest" shortcut. */
  options: { ignoreTestShortcut?: boolean } = {}
): Promise<Buffer[]> {
  if (process.env.VITEST && !options.ignoreTestShortcut && !hasCachedTrainedData()) return [];

  const canvasModName = '@napi-rs/canvas';
  const canvasLib = (await import(canvasModName)) as CanvasModuleLike;
  const resolvedCanvas: CanvasModuleLike =
    canvasLib.default && typeof canvasLib.default === 'object'
      ? { ...(canvasLib.default as CanvasModuleLike), ...canvasLib }
      : canvasLib;
  const createCanvas = resolvedCanvas.createCanvas;
  if (typeof createCanvas !== 'function') {
    throw new Error('@napi-rs/canvas createCanvas export not found');
  }

  // Register the native DOM canvas constructors globally BEFORE pdfjs-dist is loaded, and replace any
  // stand-in already there: pdfjs installs its own plain-JS Path2D when none exists, and
  // ctx.fill(thatPath) then fails with "not a valid enum value of type CanvasFillRule" (D7-1).
  const globalObj = globalThis as Record<string, unknown>;
  for (const key of ['Path2D', 'ImageData', 'DOMMatrix', 'DOMPoint', 'DOMRect', 'Image'] as const) {
    if (resolvedCanvas[key]) globalObj[key] = resolvedCanvas[key];
  }
  const pdfjs = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfjsLike;
  const ImageCtor = resolvedCanvas.Image;

  // Guard 9-arg ctx.drawImage(CanvasElement, ...) calls in @napi-rs/canvas on Windows by
  // converting auxiliary CanvasElement sources to PNG-backed Image instances first.
  const wrapContextDrawImage = (rawCtx: Canvas2DLike): Canvas2DLike => {
    if (!rawCtx || typeof rawCtx.drawImage !== 'function') return rawCtx;
    const origDrawImage = rawCtx.drawImage.bind(rawCtx);
    rawCtx.drawImage = (src: unknown, ...rest: unknown[]) => {
      const canvasSrc = src as Partial<CanvasElementLike> | null;
      if (canvasSrc && typeof canvasSrc.toBuffer === 'function' && typeof ImageCtor === 'function') {
        if (!canvasSrc.width || !canvasSrc.height) return;
        const img = new ImageCtor();
        img.src = canvasSrc.toBuffer('image/png');
        return origDrawImage(img, ...rest);
      }
      return origDrawImage(src, ...rest);
    };
    return rawCtx;
  };

  const canvasFactory = {
    create(width: number, height: number): CanvasPair {
      const canvas = createCanvas(Math.max(1, Math.ceil(width)), Math.max(1, Math.ceil(height)));
      const context = wrapContextDrawImage(canvas.getContext('2d'));
      return { canvas, context };
    },
    reset(pair: CanvasPair, width: number, height: number) {
      pair.canvas.width = Math.max(1, Math.ceil(width));
      pair.canvas.height = Math.max(1, Math.ceil(height));
    },
    destroy(pair: CanvasPair) {
      pair.canvas.width = 0;
      pair.canvas.height = 0;
    }
  };

  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buf),
    isEvalSupported: false,
    isOffscreenCanvasSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
    canvasFactory
  }).promise;

  const pngPages: Buffer[] = [];
  try {
    const limit = Math.min(doc.numPages, Math.max(1, maxPages));
    for (let p = 1; p <= limit; p++) {
      let target: CanvasPair | null = null;
      let page: PdfPageLike | null = null;
      try {
        page = await doc.getPage(p);
        const viewport = page.getViewport({ scale: 2.0 });
        target = canvasFactory.create(viewport.width, viewport.height);
        await page.render({ canvasContext: target.context, viewport, canvasFactory }).promise;
        pngPages.push(target.canvas.toBuffer('image/png'));
      } catch (pageErrCaught) {
        const pageErr = asErrorLike(pageErrCaught);
        console.warn(`[LocalOCR] Failed to rasterize PDF page ${p}:`, pageErr?.message || pageErr);
      } finally {
        try {
          page?.cleanup?.();
        } catch {
          // Ignore pdfjs page cleanup failures
        }
        if (target) canvasFactory.destroy(target);
      }
    }
  } finally {
    await doc.destroy().catch(() => {});
  }
  return pngPages;
}

/** Page count of a PDF, or null when pdfjs cannot open it. Reads no page content. */
export async function countPdfPages(buf: Buffer): Promise<number | null> {
  try {
    const pdfjs = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfjsLike;
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, verbosity: 0 }).promise;
    const pages = doc.numPages;
    await doc.destroy().catch(() => {});
    return pages;
  } catch {
    return null; // not a readable PDF: the caller sends the file as it is
  }
}

const defaultLocalOcrPorts: LocalOcrPorts = {
  recognizeImage: defaultRecognizeImage,
  rasterizePdf: rasterizePdfDefault
};

let activeLocalOcrPorts: LocalOcrPorts = { ...defaultLocalOcrPorts };

export function configureLocalOcrPorts(overrides: Partial<LocalOcrPorts>): () => void {
  const previous: LocalOcrPorts = { ...activeLocalOcrPorts };
  activeLocalOcrPorts = {
    ...activeLocalOcrPorts,
    ...(overrides.recognizeImage !== undefined ? { recognizeImage: overrides.recognizeImage } : {}),
    ...(overrides.rasterizePdf !== undefined ? { rasterizePdf: overrides.rasterizePdf } : {})
  };
  return () => {
    activeLocalOcrPorts = previous;
  };
}

export function resetLocalOcrPorts(): void {
  activeLocalOcrPorts = { ...defaultLocalOcrPorts };
}

/** Returns true unless explicitly disabled in app_settings (`local_ocr_enabled = 'false'`). */
export function isLocalOcrEnabled(): boolean {
  try {
    return getAppSetting('local_ocr_enabled') !== 'false';
  } catch {
    return true;
  }
}

/**
 * Offline OCR fallback using Tesseract.js for scanned images and rasterized PDF pages (capped at `maxPages`).
 * Returns null if disabled, unsupported, or no text could be recognized.
 */
export async function extractTextWithLocalOcr(
  buf: Buffer,
  mimeType: string = '',
  opts: { maxPages?: number; ports?: Partial<LocalOcrPorts> } = {}
): Promise<LocalOcrResult | null> {
  if (!buf || buf.length === 0 || !isLocalOcrEnabled()) return null;

  const ports: LocalOcrPorts = {
    recognizeImage: opts.ports?.recognizeImage ?? activeLocalOcrPorts.recognizeImage,
    rasterizePdf: opts.ports?.rasterizePdf ?? activeLocalOcrPorts.rasterizePdf
  };

  const isPdfFile = mimeType === 'application/pdf' || buf.subarray(0, 5).toString('latin1') === '%PDF-';
  const isImageFile =
    mimeType.startsWith('image/') ||
    ((!mimeType || mimeType === 'application/octet-stream') && hasValidImageMagicBytes(buf));

  if (isPdfFile) {
    const maxPages = opts.maxPages ?? LOCAL_OCR_DEFAULT_MAX_PAGES;
    const pageBuffers = await ports.rasterizePdf(buf, maxPages);
    if (!pageBuffers || pageBuffers.length === 0) return null;

    const chunks: string[] = [];
    for (const png of pageBuffers) {
      const pageText = await ports.recognizeImage(png);
      if (pageText && pageText.trim()) {
        chunks.push(pageText.trim());
      }
    }
    const combined = chunks.join('\n\n').trim();
    return combined ? { text: combined, pagesOcred: pageBuffers.length, engine: 'tesseract.js' } : null;
  }

  if (isImageFile) {
    const text = (await ports.recognizeImage(buf)).trim();
    return text ? { text, pagesOcred: 1, engine: 'tesseract.js' } : null;
  }

  return null;
}

/** Terminates the reusable Tesseract worker cleanly on server shutdown. */
export async function terminateLocalOcrWorker(): Promise<void> {
  clearIdleTimer();
  const pending = tesseractWorkerPromise;
  tesseractWorkerPromise = null;
  if (!pending) return;
  try {
    const worker = await pending;
    if (worker && typeof worker.terminate === 'function') {
      await worker.terminate();
    }
  } catch {
    // Ignore errors during teardown
  }
}
