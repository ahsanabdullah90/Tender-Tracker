import { useEffect, useRef, useState } from 'react';
import { ExternalLink, FileText, ImageOff, Maximize2 } from 'lucide-react';
import type { CachedDossier } from '../../../shared/types';
import { reportIgnoredError } from '../../../shared/errors';
import { LinkButton } from '../../ui';
import { resolvePortalLaunchUrl } from '../../utils/portalLinks';
import { DocumentViewer } from '../inbox/DocumentViewer';
import { toViewerDocument, type ViewerDocument } from '../inbox/documentViewerModel';
import { isRenderCancelled, openPdf, type PdfRenderTask } from '../inbox/pdfDocument';

/** Width the first page is drawn at, in CSS pixels; the box scales it down to fit. */
const THUMB_WIDTH = 640;

/** Draws page 1 of a PDF into a canvas. Shows the file name if the PDF cannot be drawn. */
function PdfFirstPage({ doc }: { doc: ViewerDocument }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const handle = openPdf(doc.url);
    let task: PdfRenderTask | null = null;
    let cancelled = false;
    handle.promise
      .then(pdf => pdf.getPage(1))
      .then(page => {
        const canvas = canvasRef.current;
        if (cancelled || !canvas) return;
        const scale = THUMB_WIDTH / page.getViewport({ scale: 1 }).width;
        const viewport = page.getViewport({ scale });
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        const context = canvas.getContext('2d');
        if (!context) throw new Error('No canvas');
        task = page.render({ canvasContext: context, viewport });
        return task.promise;
      })
      .catch((err: unknown) => {
        if (cancelled || isRenderCancelled(err)) return;
        reportIgnoredError('Alerts: notice picture', err);
        setFailed(true);
      });
    return () => {
      cancelled = true;
      task?.cancel();
      handle.destroy();
    };
  }, [doc.url]);
  if (failed) {
    return (
      <span className="flex h-48 flex-col items-center justify-center gap-2 text-sm text-ink-muted">
        <FileText aria-hidden="true" className="h-6 w-6" />
        {doc.name}
      </span>
    );
  }
  return <canvas ref={canvasRef} data-testid="notice-pdf-page" className="h-auto w-full bg-white" />;
}

/**
 * The notice beside an alert: the first page of the newest corrigendum file (or the image), which
 * opens the full document viewer. With no file, the portal page screenshot taken when the change
 * was found; with neither, a clear link to the notice on the portal instead.
 */
export function NoticePicture({
  tenderId,
  files,
  portalUrl,
  screenshotUrl
}: {
  tenderId: string;
  files: CachedDossier[];
  portalUrl: string;
  screenshotUrl?: string | null;
}) {
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const docs = files.map((f, i) => toViewerDocument(tenderId, f, i)).filter(d => d.kind !== 'other');
  const first = docs[0];

  if (!first && screenshotUrl) {
    return (
      <figure className="flex flex-col gap-2" data-testid="notice-screenshot">
        <a
          href={screenshotUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Open the portal page screenshot full size"
          className="group relative max-h-[60vh] cursor-zoom-in overflow-hidden rounded-xl border border-line bg-surface-2"
        >
          <img src={screenshotUrl} alt="Screenshot of the tender's portal page" className="h-auto w-full" />
          <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-surface/90 px-2 py-1 text-xs font-semibold text-ink opacity-0 shadow-xs transition group-hover:opacity-100 group-focus-visible:opacity-100">
            <Maximize2 aria-hidden="true" className="h-3 w-3" /> Full size
          </span>
        </a>
        <figcaption className="text-xs text-ink-muted">
          Portal page when the change was found. No notice file is saved yet.
        </figcaption>
      </figure>
    );
  }

  if (!first) {
    return (
      <div
        data-testid="notice-picture-missing"
        className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-line bg-surface-2 px-6 py-10 text-center"
      >
        <ImageOff aria-hidden="true" className="h-7 w-7 text-ink-muted" />
        <p className="text-sm text-ink-muted">No picture of the notice yet.</p>
        {portalUrl && (
          <LinkButton size="sm" href={resolvePortalLaunchUrl(portalUrl)} target="_blank" rel="noopener noreferrer">
            <ExternalLink className="h-3.5 w-3.5" />
            Open on portal
          </LinkButton>
        )}
      </div>
    );
  }

  return (
    <figure className="flex flex-col gap-2" data-testid="notice-picture">
      <button
        type="button"
        onClick={() => setViewerIndex(0)}
        aria-label={`Open ${first.name} full size`}
        className="group relative max-h-[60vh] cursor-zoom-in overflow-hidden rounded-xl border border-line bg-surface-2"
      >
        {first.kind === 'image' ? (
          <img src={first.url} alt={`Notice: ${first.name}`} className="h-auto w-full" />
        ) : (
          <PdfFirstPage doc={first} />
        )}
        <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-surface/90 px-2 py-1 text-xs font-semibold text-ink opacity-0 shadow-xs transition group-hover:opacity-100 group-focus-visible:opacity-100">
          <Maximize2 aria-hidden="true" className="h-3 w-3" /> Full size
        </span>
      </button>
      <figcaption className="truncate text-xs text-ink-muted" title={first.name}>
        {first.name}
        {docs.length > 1 ? ` (and ${docs.length - 1} more)` : ''}
      </figcaption>
      {viewerIndex !== null && (
        <DocumentViewer
          docs={docs}
          index={Math.min(viewerIndex, docs.length - 1)}
          onIndexChange={setViewerIndex}
          onClose={() => setViewerIndex(null)}
        />
      )}
    </figure>
  );
}
