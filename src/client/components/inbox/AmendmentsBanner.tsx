import { useState } from 'react';
import { BellRing, Download, Eye, FileText, TriangleAlert } from 'lucide-react';
import type { CachedDossier, CorrigendumLog } from '../../../shared/types';
import { isCorrigendumUrlOrLabel } from '../../../shared/documentUtils';
import { Button } from '../../ui';
import { describeAlertChange } from '../../../shared/alerts';
import { DocumentViewer } from './DocumentViewer';
import { toViewerDocument } from './documentViewerModel';
import { useAlertsNav } from '../alerts/AlertsContext';
import { SECTION_LABEL_CLASS } from '../../ui/panels';

interface AmendmentsBannerProps {
  amendments: CorrigendumLog[];
  tenderId?: string;
  dossiers?: CachedDossier[];
}

/** Corrigendum banner of the Detail pane: each change waiting in Alerts, the attached corrigenda, and a link to decide them in Alerts. */
export function AmendmentsBanner({ amendments, tenderId, dossiers = [] }: AmendmentsBannerProps) {
  const { openAlerts } = useAlertsNav();
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const corrDossiers = tenderId
    ? dossiers.filter(
        d => d.docType === 'corrigendum' || isCorrigendumUrlOrLabel(d.label) || isCorrigendumUrlOrLabel(d.originalName)
      )
    : [];
  const corrDocs = tenderId ? corrDossiers.map((file, i) => toViewerDocument(tenderId, file, i)) : [];
  const previewable = corrDocs.filter(d => d.kind !== 'other');

  return (
    <div className="rounded-xl bg-warn-soft p-4">
      <div className="mb-2 flex items-center gap-2 text-sm font-bold text-warn">
        <TriangleAlert aria-hidden="true" className="h-4 w-4" /> Change waiting in Alerts
      </div>
      <div className="space-y-2">
        {amendments.map(log => (
          <div key={log.id} className="flex items-start justify-between gap-3 rounded-lg bg-surface p-3 text-body-sm">
            <div>
              <div className="font-semibold">{describeAlertChange(log.change_type)}</div>
              <div className="mt-0.5 text-ink-muted">
                {log.previous_value && <>Was: {log.previous_value} → </>}
                <span className="font-medium text-ink">Now: {log.new_value}</span>
              </div>
            </div>
            {!log.is_acknowledged && (
              <Button size="sm" onClick={() => openAlerts(log.tender_id)}>
                <BellRing aria-hidden="true" className="h-3.5 w-3.5" />
                Review in Alerts
              </Button>
            )}
          </div>
        ))}
        {corrDocs.length > 0 && (
          <div
            data-testid="amendment-attachments"
            className="space-y-1.5 rounded-lg border border-warn/25 bg-surface px-3 py-2 text-body-sm"
          >
            <div className={`${SECTION_LABEL_CLASS}`}>
              Attached corrigendum notice{corrDocs.length === 1 ? '' : 's'}
            </div>
            <ul className="space-y-1.5">
              {corrDocs.map(doc => {
                const previewIdx = previewable.indexOf(doc);
                return (
                  <li key={doc.url} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex min-w-0 flex-1 items-center gap-1.5 font-medium text-ink">
                      <FileText aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-warn" />
                      <span className="truncate" title={doc.name}>
                        {doc.name}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      {previewIdx >= 0 && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setViewerIndex(previewIdx)}
                          aria-label={`Preview ${doc.name}`}
                        >
                          <Eye aria-hidden="true" className="h-3.5 w-3.5" />
                          Preview
                        </Button>
                      )}
                      <a
                        href={doc.downloadUrl}
                        download
                        aria-label={`Download ${doc.name}`}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-surface px-2.5 text-xs font-semibold text-ink hover:bg-surface-2"
                      >
                        <Download aria-hidden="true" className="h-3 w-3" />
                        Download
                      </a>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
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
