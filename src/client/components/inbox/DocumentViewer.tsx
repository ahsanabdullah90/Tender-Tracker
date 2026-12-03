import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Download,
  ExternalLink,
  FileText,
  MoveHorizontal,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import { IconButton, LinkButton, useEscape, useModalFocusTrap } from '../../ui';
import {
  clampPage,
  fitWidthScale,
  formatFileSize,
  zoomIn,
  zoomOut,
  type ViewerDocument,
  type ZoomSetting
} from './documentViewerModel';
import { PdfPages } from './PdfPages';

interface DocumentViewerProps {
  docs: ViewerDocument[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
}

/**
 * Large, near full-screen viewer for a tender's saved documents. PDFs are drawn page by page and
 * fitted to the viewer's width; zoom, page jumps, previous / next document, open in a new tab and
 * download sit in the header. Images use the same zoom controls.
 */
export function DocumentViewer({ docs, index, onIndexChange, onClose }: DocumentViewerProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useEscape(true, onClose);
  useModalFocusTrap(true, dialogRef);
  const doc = docs[index];
  if (!doc) return null;
  const size = formatFileSize(doc.sizeBytes);

  return (
    <div className="fixed inset-0 z-50 flex items-stretch justify-center sm:p-4">
      <div className="absolute inset-0 bg-ink/60" onClick={onClose} aria-hidden="true" />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="document-viewer"
        className="relative flex h-full w-full max-w-[1400px] flex-col overflow-hidden border-line bg-surface shadow-xl sm:rounded-xl sm:border"
      >
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3">
          <FileText aria-hidden="true" className="h-5 w-5 shrink-0 text-ink-muted" />
          <div className="min-w-0 flex-1 basis-64">
            <h2 id={titleId} className="truncate text-base font-bold" title={doc.name}>
              {doc.name}
            </h2>
            <p className="truncate text-xs text-ink-muted">
              {[doc.typeChip, size, docs.length > 1 ? `Document ${index + 1} of ${docs.length}` : null]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {docs.length > 1 && (
              <>
                <IconButton
                  size="sm"
                  label="Previous document"
                  disabled={index === 0}
                  onClick={() => onIndexChange(index - 1)}
                >
                  <ChevronLeft className="h-4 w-4" />
                </IconButton>
                <IconButton
                  size="sm"
                  label="Next document"
                  disabled={index === docs.length - 1}
                  onClick={() => onIndexChange(index + 1)}
                >
                  <ChevronRight className="h-4 w-4" />
                </IconButton>
                <span aria-hidden="true" className="mx-1 h-5 w-px bg-line" />
              </>
            )}
            <LinkButton size="sm" variant="ghost" href={doc.url} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Open in new tab</span>
              <span className="sr-only sm:hidden">Open in new tab</span>
            </LinkButton>
            <LinkButton size="sm" href={doc.downloadUrl} download>
              <Download className="h-3.5 w-3.5" />
              Download
            </LinkButton>
            <IconButton size="sm" label="Close preview" onClick={onClose}>
              <X className="h-4 w-4" />
            </IconButton>
          </div>
        </div>
        <ViewerBody key={doc.url} doc={doc} />
      </div>
    </div>
  );
}

/** Toolbar and scrolling area for one document. Keyed by URL, so zoom and page reset per document. */
function ViewerBody({ doc }: { doc: ViewerDocument }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState<ZoomSetting>('fit');
  const [scale, setScale] = useState(1);
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [pageCount, setPageCount] = useState(0);
  const [pdfFailed, setPdfFailed] = useState(false);
  const [containerWidth, setContainerWidth] = useState(0);
  const pendingScrollFraction = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setContainerWidth(el.clientWidth || 800);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => {
      const width = entries[0]?.contentRect.width;
      if (width) setContainerWidth(width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Keep the same part of the document in view when the zoom changes.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const fraction = pendingScrollFraction.current;
    if (!el || fraction === null) return;
    pendingScrollFraction.current = null;
    el.scrollTop = fraction * el.scrollHeight;
  }, [scale]);

  const changeZoom = (next: ZoomSetting) => {
    const el = scrollRef.current;
    if (el && el.scrollHeight > 0) pendingScrollFraction.current = el.scrollTop / el.scrollHeight;
    setZoom(next);
  };

  const goToPage = (target: number) => {
    const n = clampPage(target, pageCount);
    setPage(n);
    setPageInput(String(n));
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-page="${n}"]`);
    if (el && scrollRef.current) scrollRef.current.scrollTop = Math.max(0, el.offsetTop - 12);
  };

  const zoomable = (doc.kind === 'pdf' && !pdfFailed) || doc.kind === 'image';

  useEffect(() => {
    if (!zoomable) return;
    const onKey = (e: KeyboardEvent) => {
      const inField = e.target instanceof Element && e.target.closest('input, textarea, select') !== null;
      if (e.ctrlKey || e.metaKey || e.altKey || inField) return;
      if (e.key === '+' || e.key === '=') changeZoom(zoomIn(scale));
      else if (e.key === '-') changeZoom(zoomOut(scale));
      else if (e.key === '0') changeZoom('fit');
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <>
      {zoomable && (
        <div
          role="toolbar"
          aria-label="Preview controls"
          className="flex shrink-0 flex-wrap items-center justify-center gap-x-4 gap-y-1 border-b border-line bg-surface-2 px-3 py-1.5 text-sm"
        >
          {doc.kind === 'pdf' && pageCount > 0 && (
            <div className="flex items-center gap-1">
              <IconButton size="sm" label="Previous page" disabled={page <= 1} onClick={() => goToPage(page - 1)}>
                <ChevronUp className="h-4 w-4" />
              </IconButton>
              <form
                className="flex items-center gap-1"
                onSubmit={e => {
                  e.preventDefault();
                  goToPage(Number(pageInput));
                }}
              >
                <input
                  aria-label="Page number"
                  inputMode="numeric"
                  value={pageInput}
                  onChange={e => setPageInput(e.target.value.replace(/\D/g, ''))}
                  onBlur={() => setPageInput(String(page))}
                  className="h-8 w-12 rounded-md border border-line bg-surface px-1 text-center tabular-nums"
                />
                <span className="text-ink-muted tabular-nums">/ {pageCount}</span>
              </form>
              <IconButton size="sm" label="Next page" disabled={page >= pageCount} onClick={() => goToPage(page + 1)}>
                <ChevronDown className="h-4 w-4" />
              </IconButton>
            </div>
          )}
          <div className="flex items-center gap-1">
            <IconButton size="sm" label="Zoom out (−)" onClick={() => changeZoom(zoomOut(scale))}>
              <ZoomOut className="h-4 w-4" />
            </IconButton>
            <span className="w-12 text-center tabular-nums" aria-live="polite" data-testid="viewer-zoom">
              {Math.round(scale * 100)}%
            </span>
            <IconButton size="sm" label="Zoom in (+)" onClick={() => changeZoom(zoomIn(scale))}>
              <ZoomIn className="h-4 w-4" />
            </IconButton>
            <button
              type="button"
              aria-pressed={zoom === 'fit'}
              onClick={() => changeZoom('fit')}
              title="Fit to width (0)"
              className={`ml-1 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-body-sm font-semibold ${
                zoom === 'fit' ? 'border-accent/40 bg-accent-soft text-accent' : 'border-line bg-surface text-ink'
              }`}
            >
              <MoveHorizontal className="h-3.5 w-3.5" />
              Fit width
            </button>
          </div>
        </div>
      )}
      <div
        ref={scrollRef}
        data-testid="viewer-scroll"
        className="relative min-h-0 flex-1 overflow-auto overscroll-contain bg-surface-2"
      >
        {doc.kind === 'pdf' && !pdfFailed && (
          <PdfPages
            url={doc.url}
            zoom={zoom}
            scrollRef={scrollRef}
            containerWidth={containerWidth}
            onLoaded={count => setPageCount(count)}
            onPageChange={n => {
              setPage(n);
              setPageInput(String(n));
            }}
            onScaleChange={setScale}
            onError={() => setPdfFailed(true)}
          />
        )}
        {doc.kind === 'pdf' && pdfFailed && <BrowserPdfFallback doc={doc} />}
        {doc.kind === 'image' && (
          <ImagePane doc={doc} zoom={zoom} containerWidth={containerWidth} onScaleChange={setScale} />
        )}
        {doc.kind === 'other' && (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-ink-muted">
            <p>This file type cannot be previewed here.</p>
            <LinkButton size="sm" href={doc.downloadUrl} download>
              <Download className="h-3.5 w-3.5" />
              Download {doc.name}
            </LinkButton>
          </div>
        )}
      </div>
    </>
  );
}

/** If pdf.js cannot read the file, fall back to the browser's own PDF viewer at full size. */
function BrowserPdfFallback({ doc }: { doc: ViewerDocument }) {
  return (
    <div className="flex h-full flex-col">
      <p className="shrink-0 px-4 py-2 text-xs text-ink-muted" role="status">
        Showing the browser&apos;s built-in PDF viewer for this file.
      </p>
      {/* Same-origin PDF served with nosniff (SEC-9); a sandbox attribute would stop the built-in viewer. */}
      {/* oxlint-disable-next-line react/iframe-missing-sandbox */}
      <iframe src={`${doc.url}#view=FitH`} title={doc.name} className="min-h-0 w-full flex-1 border-0 bg-surface" />
    </div>
  );
}

function ImagePane({
  doc,
  zoom,
  containerWidth,
  onScaleChange
}: {
  doc: ViewerDocument;
  zoom: ZoomSetting;
  containerWidth: number;
  onScaleChange: (scale: number) => void;
}) {
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const scale = natural ? (zoom === 'fit' ? fitWidthScale(containerWidth, natural.width) : zoom) : 1;

  useEffect(() => {
    if (natural) onScaleChange(scale);
  }, [natural, scale, onScaleChange]);

  return (
    <div className="flex min-h-full items-start justify-center p-4">
      <img
        src={doc.url}
        alt={doc.name}
        onLoad={e => setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
        style={natural ? { width: Math.round(natural.width * scale), maxWidth: 'none' } : { maxWidth: '100%' }}
        className="h-auto bg-white shadow-md ring-1 ring-line"
      />
    </div>
  );
}
