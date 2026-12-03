/**
 * Lazy PDF loading for the document viewer. pdf.js (and its worker) is only downloaded the first
 * time a PDF is opened, so the main bundle stays the same size. The viewer only uses the small
 * surface typed below, which keeps it easy to replace with a fake in tests.
 */

export interface PdfViewport {
  width: number;
  height: number;
}

export interface PdfRenderTask {
  promise: Promise<void>;
  cancel: () => void;
}

export interface PdfPageProxy {
  getViewport: (opts: { scale: number }) => PdfViewport;
  render: (opts: { canvasContext: CanvasRenderingContext2D; viewport: PdfViewport }) => PdfRenderTask;
}

export interface PdfDocumentProxy {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfPageProxy>;
}

export interface PdfLoadHandle {
  promise: Promise<PdfDocumentProxy>;
  destroy: () => void;
}

/** Starts loading the PDF at a same-origin URL. Call `destroy()` when the viewer closes. */
export function openPdf(url: string): PdfLoadHandle {
  let destroyed = false;
  let destroyTask: (() => void) | null = null;
  const promise = (async () => {
    const [pdfjs, worker] = await Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url')
    ]);
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    const task = pdfjs.getDocument({ url, isEvalSupported: false });
    destroyTask = () => void task.destroy();
    if (destroyed) destroyTask();
    return (await task.promise) as unknown as PdfDocumentProxy;
  })();
  return {
    promise,
    destroy: () => {
      destroyed = true;
      destroyTask?.();
    }
  };
}

/** pdf.js rejects a cancelled render with this exception; it is expected when the zoom changes. */
export function isRenderCancelled(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: string }).name === 'RenderingCancelledException';
}
