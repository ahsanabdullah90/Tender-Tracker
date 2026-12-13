import { useRef, useState } from 'react';
import { Download, Eye, FileText, Image as ImageIcon, RotateCw, Upload } from 'lucide-react';
import { Button } from '../../ui';
import type { TenderDocProcessingState } from './detailHelpers';
import { DocumentViewer } from './DocumentViewer';
import { formatFileSize, toViewerDocument, type DossierFileEntry } from './documentViewerModel';
import { SECTION_LABEL_CLASS } from '../../ui/panels';

export type { DossierFileEntry } from './documentViewerModel';

interface DossierSectionProps {
  tenderId: string;
  files: DossierFileEntry[];
  docState: TenderDocProcessingState;
  fetchingDocs: boolean;
  uploadingFile: boolean;
  /** `clientDocument` false: kept in the app, never copied into the OneDrive `01 Tender Documents` folder. */
  onUploadFile: (file: File, clientDocument: boolean) => void | Promise<void>;
}

export function DossierSection({
  tenderId,
  files,
  docState,
  fetchingDocs,
  uploadingFile,
  onUploadFile
}: DossierSectionProps) {
  // Index into `previewable` of the document open in the viewer, or null when it is closed.
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [clientDocument, setClientDocument] = useState(true);

  // Viewer state is per tender: Detail remounts this section with key={tenderId}.
  const docs = files.map((file, i) => toViewerDocument(tenderId, file, i));
  const previewable = docs.filter(d => d.kind !== 'other');

  return (
    <div
      onPaste={e => {
        const items = e.clipboardData?.items;
        if (!items) return;
        for (let i = 0; i < items.length; i++) {
          if (items[i].type.startsWith('image/') || items[i].type === 'application/pdf') {
            const f = items[i].getAsFile();
            if (f) {
              e.preventDefault();
              void onUploadFile(f, clientDocument);
              break;
            }
          }
        }
      }}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className={`${SECTION_LABEL_CLASS}`}>Saved documents ({files.length})</h3>
        <div className="flex flex-wrap items-center gap-3">
          <label
            className="flex items-center gap-1.5 text-xs text-ink-muted"
            title="Ticked uploads are copied into the bid's OneDrive 01 Tender Documents folder"
          >
            <input
              type="checkbox"
              checked={clientDocument}
              onChange={e => setClientDocument(e.target.checked)}
              className="h-3.5 w-3.5 cursor-pointer accent-[var(--color-accent)]"
            />
            Client's document
          </label>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,.pdf"
            aria-label="Upload tender notice image or PDF"
            className="hidden"
            onChange={e => {
              const f = e.target.files?.[0];
              if (f) void onUploadFile(f, clientDocument);
              e.target.value = '';
            }}
          />
          <Button size="sm" onClick={() => fileInputRef.current?.click()} disabled={uploadingFile}>
            <Upload className="h-3.5 w-3.5" />
            {uploadingFile ? 'Uploading…' : 'Upload image / PDF'}
          </Button>
        </div>
      </div>
      <div
        data-testid="tender-doc-status"
        className={`mb-2.5 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
          docState.tone === 'accent'
            ? 'border-accent/30 bg-accent-soft text-accent'
            : docState.tone === 'warn'
              ? 'border-warn/30 bg-warn-soft text-warn'
              : docState.tone === 'ok'
                ? 'border-ok/30 bg-ok-soft text-ok'
                : 'border-line bg-surface-2 text-ink-muted'
        }`}
      >
        {docState.kind === 'processing' && (
          <>
            <RotateCw aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 motion-safe:animate-spin" />
            <progress className="sr-only" aria-label={docState.bannerTitle} />
          </>
        )}
        <div className="min-w-0">
          <div className="font-semibold">{docState.bannerTitle}</div>
          <div className="mt-0.5 text-2xs">{docState.bannerDetail}</div>
        </div>
      </div>
      {files.length === 0 ? (
        fetchingDocs ? (
          <div className="flex items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-sm text-ink-muted">
            <RotateCw aria-hidden="true" className="h-4 w-4 shrink-0 motion-safe:animate-spin text-accent" />
            <span>Downloading documents from portal…</span>
            <progress className="sr-only" aria-label="Downloading tender documents" />
          </div>
        ) : docState.kind === 'processing' || docState.kind === 'queued' ? (
          <p className="text-ink-muted">
            Queued for automatic download — documents will appear here shortly, or click Fetch Documents to pull them
            now.
          </p>
        ) : (
          <p className="text-ink-muted">
            No documents saved yet. Choose More → Fetch documents to check the portal now, or upload a tender image/PDF
            manually.
          </p>
        )
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {docs.map((doc, i) => {
            const previewIndex = previewable.indexOf(doc);
            const openViewer = previewIndex >= 0 ? () => setViewerIndex(previewIndex) : null;
            const meta = [
              doc.kind === 'pdf' ? 'PDF' : doc.kind === 'image' ? 'Image' : null,
              formatFileSize(doc.sizeBytes)
            ]
              .filter(Boolean)
              .join(' · ');
            const KindIcon = doc.kind === 'image' ? ImageIcon : FileText;

            return (
              <li key={i} className="px-3 py-2">
                {/* The name side keeps a usable minimum width; below that the buttons wrap onto their own line
                    instead of being squeezed under the name. The name wraps to two lines, the type chip truncates,
                    and the full text is in the tooltip. Clicking the name opens the large viewer. */}
                <div
                  data-testid="dossier-file-row"
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5"
                >
                  <a
                    href={doc.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={[doc.name, doc.typeChip].filter(Boolean).join(' · ')}
                    onClick={e => {
                      if (!openViewer || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
                      e.preventDefault();
                      openViewer();
                    }}
                    className="flex min-w-[12rem] flex-1 basis-48 items-start gap-2 overflow-hidden hover:underline"
                  >
                    <KindIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" />
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 font-semibold [overflow-wrap:anywhere]">{doc.name}</span>
                      {(doc.typeChip || meta) && (
                        <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-2xs text-ink-muted">
                          {doc.typeChip && (
                            <span className="max-w-full truncate rounded bg-chip px-1.5 py-0.5 font-bold uppercase">
                              {doc.typeChip}
                            </span>
                          )}
                          {meta && <span className="shrink-0">{meta}</span>}
                        </span>
                      )}
                    </span>
                  </a>
                  <div className="flex shrink-0 items-center gap-2">
                    {openViewer && (
                      <Button size="sm" variant="ghost" onClick={openViewer} aria-label={`Preview ${doc.name}`}>
                        <Eye className="h-3.5 w-3.5" />
                        Preview
                      </Button>
                    )}
                    <a
                      href={doc.downloadUrl}
                      download
                      aria-label={`Download ${doc.name}`}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-surface px-2.5 text-xs font-semibold text-ink hover:bg-surface-2"
                    >
                      <Download className="h-3 w-3" />
                      Download
                    </a>
                  </div>
                </div>
                {doc.kind === 'image' && openViewer && (
                  <button
                    type="button"
                    onClick={openViewer}
                    title={`Preview ${doc.name}`}
                    className="mt-2 block cursor-zoom-in rounded-md border border-line bg-surface-2 p-1"
                  >
                    <img
                      src={doc.url}
                      alt={doc.name}
                      loading="lazy"
                      className="h-24 w-auto max-w-full object-contain"
                    />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {viewerIndex !== null && previewable.length > 0 && (
        <DocumentViewer
          docs={previewable}
          index={Math.min(viewerIndex, previewable.length - 1)}
          onIndexChange={setViewerIndex}
          onClose={() => setViewerIndex(null)}
        />
      )}
    </div>
  );
}
