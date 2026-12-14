import { ExternalLink } from 'lucide-react';
import { Tender } from '../../../shared/types';
import { isSafeHttpUrl } from '../../../shared/documentUtils';
import { Button, EmptyState, Panel } from '../../ui';

interface PipelineArchivePanelProps {
  passed: Tender[];
  disabled: boolean;
  onReopen: (tenderId: string) => void;
}

/** Passed-and-archived list panel shown below the Pipeline board/Gantt when expanded. */
export function PipelineArchivePanel({ passed, disabled, onReopen }: PipelineArchivePanelProps) {
  return (
    <Panel>
      {passed.length === 0 ? (
        <EmptyState title="Nothing archived" />
      ) : (
        passed.map(t => (
          <div
            key={t.id}
            className="flex items-center justify-between gap-3 border-b border-line px-4 py-3 last:border-b-0"
          >
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold">{t.title}</div>
              <div className="flex items-center gap-2 truncate text-body-sm text-ink-muted">
                <span>{t.organization}</span>
                <span>•</span>
                <span>{t.portal_name}</span>
                {t.reference_no && (
                  <>
                    <span>•</span>
                    <span className="font-mono">{t.reference_no}</span>
                  </>
                )}
              </div>
              {t.status_notes?.trim() && (
                <p
                  data-testid="passed-tender-note"
                  title={t.status_notes.trim()}
                  className="mt-1 line-clamp-2 text-xs text-ink-muted"
                >
                  {t.status_notes.trim()}
                </p>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {isSafeHttpUrl(t.direct_url) && (
                <a
                  href={t.direct_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold text-accent hover:bg-accent-soft"
                >
                  Open <ExternalLink className="h-3 w-3" />
                </a>
              )}
              <Button size="sm" disabled={disabled} onClick={() => onReopen(t.id)}>
                Reopen
              </Button>
            </div>
          </div>
        ))
      )}
    </Panel>
  );
}
