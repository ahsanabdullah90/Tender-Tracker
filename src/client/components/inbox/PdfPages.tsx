import { useEffect, useRef, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { reportIgnoredError } from '../../../shared/errors';
import { useLatestRef } from '../../utils/hooks';
import { fitWidthScale, type ZoomSetting } from './documentViewerModel';
import { isRenderCancelled, openPdf, type PdfDocumentProxy, type PdfRenderTask, type PdfViewport } from './pdfDocument';

/** Canvas pixels per page are capped so a 400% zoom on a large drawing cannot exhaust memory. */
const MAX_CANVAS_PIXELS = 16_000_000;

export interface PdfPagesProps {
  url: string;
  zoom: ZoomSetting;
  /** The scrolling element that holds the pages; used to find visible pages and the current one. */
  scrollRef: React.RefObject<HTMLDivElement | null>;
  /** Width of the scrolling element in CSS pixels. */
  containerWidth: number;
  onLoaded: (pageCount: number) => void;
  onPageChange: (page: number) => void;
  /** The scale the pages are drawn at, so the toolbar can show the zoom % and step from it. */
  onScaleChange: (scale: number) => void;
  onError: () => void;
}

/**
 * Continuous, scrollable PDF pages drawn with pdf.js. Every page gets a correctly sized placeholder
 * at once, so scrolling and page jumps are exact; only pages near the visible area are drawn, and
 * pages that scroll far away release their canvas.
 */
export function PdfPages({
  url,
  zoom,
  scrollRef,
  containerWidth,
  onLoaded,
  onPageChange,
  onScaleChange,
  onError
}: PdfPagesProps) {
  const [doc, setDoc] = useState<PdfDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<PdfViewport[]>([]);
  const [visible, setVisible] = useState<ReadonlySet<number>>(() => new Set([1, 2]));
  const callbacks = useLatestRef({ onLoaded, onPageChange, onScaleChange, onError });

  useEffect(() => {
    const handle = openPdf(url);
    let cancelled = false;
    handle.promise
      .then(async loaded => {
        const pages = await Promise.all(Array.from({ length: loaded.numPages }, (_, i) => loaded.getPage(i + 1)));
        if (cancelled) return;
        setSizes(pages.map(p => p.getViewport({ scale: 1 })));
        setDoc(loaded);
        callbacks.current.onLoaded(loaded.numPages);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        reportIgnoredError('document viewer: PDF load', err);
        callbacks.current.onError();
      });
    return () => {
      cancelled = true;
      handle.destroy();
    };
  }, [url, callbacks]);

  const widest = sizes.reduce((max, s) => Math.max(max, s.width), 0);
  const scale = zoom === 'fit' ? fitWidthScale(containerWidth, widest || 612) : zoom;

  useEffect(() => {
    callbacks.current.onScaleChange(scale);
  }, [scale, callbacks]);

  // Track which pages are near the visible area.
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !doc) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      entries => {
        setVisible(prev => {
          const next = new Set(prev);
          for (const e of entries) {
            const n = Number((e.target as HTMLElement).dataset.page);
            if (e.isIntersecting) next.add(n);
            else next.delete(n);
          }
          return next;
        });
      },
      { root, rootMargin: '1200px 0px' }
    );
    root.querySelectorAll('[data-page]').forEach(el => observer.observe(el));
    return () => observer.disconnect();
  }, [doc, scrollRef]);

  // Report the page that fills the top third of the viewer as the current page.
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !doc) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const marker = root.scrollTop + root.clientHeight / 3;
      let current = 1;
      for (const el of root.querySelectorAll<HTMLElement>('[data-page]')) {
        if (el.offsetTop <= marker) current = Number(el.dataset.page);
        else break;
      }
      callbacks.current.onPageChange(current);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    root.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      root.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [doc, scrollRef, callbacks]);

  if (!doc) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-sm text-ink-muted" role="status">
        <RotateCw aria-hidden="true" className="h-4 w-4 motion-safe:animate-spin text-accent" />
        Opening documentâ€¦
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-4 py-4" data-testid="pdf-pages">
      {sizes.map((size, i) => (
        <PdfPageCanvas
          key={i + 1}
          doc={doc}
          pageNumber={i + 1}
          pageCount={sizes.length}
          scale={scale}
          size={size}
          draw={visible.has(i + 1)}
        />
      ))}
    </div>
  );
}

function PdfPageCanvas({
  doc,
  pageNumber,
  pageCount,
  scale,
  size,
  draw
}: {
  doc: PdfDocumentProxy;
  pageNumber: number;
  pageCount: number;
  scale: number;
  size: PdfViewport;
  draw: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const cssWidth = Math.floor(size.width * scale);
  const cssHeight = Math.floor(size.height * scale);

  useEffect(() => {
    if (!draw) return;
    let task: PdfRenderTask | null = null;
    let cancelled = false;
    void doc
      .getPage(pageNumber)
      .then(page => {
        const canvas = canvasRef.current;
        if (cancelled || !canvas) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        let outScale = scale * dpr;
        const pixels = size.width * size.height * outScale * outScale;
        if (pixels > MAX_CANVAS_PIXELS) outScale *= Math.sqrt(MAX_CANVAS_PIXELS / pixels);
        const viewport = page.getViewport({ scale: outScale });
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        task = page.render({ canvasContext: ctx, viewport });
        return task.promise;
      })
      .catch((err: unknown) => {
        if (cancelled || isRenderCancelled(err)) return;
        reportIgnoredError(`document viewer: render page ${pageNumber}`, err);
        setFailed(true);
      });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, pageNumber, scale, size, draw]);

  return (
    <div
      data-page={pageNumber}
      aria-label={`Page ${pageNumber} of ${pageCount}`}
      role="img"
      className="relative shrink-0 bg-white shadow-md ring-1 ring-line"
      style={{ width: cssWidth, height: cssHeight }}
    >
      {draw && !failed && <canvas ref={canvasRef} className="block h-full w-full" />}
      {failed && (
        <div className="flex h-full items-center justify-center p-4 text-center text-xs text-ink-muted">
          This page could not be drawn. Use Download to open the file.
        </div>
      )}
    </div>
  );
}
