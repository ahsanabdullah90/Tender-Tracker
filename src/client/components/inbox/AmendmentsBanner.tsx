import { TriangleAlert } from 'lucide-react';
import { CorrigendumLog } from '../../../shared/types';
import { Button } from '../../ui';
import { humanizeCode } from '../../utils/format';

interface AmendmentsBannerProps {
  amendments: CorrigendumLog[];
  onAcknowledgeCorrigendum: (logId: string) => Promise<void>;
}

/** Corrigendum banner of the Detail pane: lists each amendment with a "Got it" acknowledge button. */
export function AmendmentsBanner({ amendments, onAcknowledgeCorrigendum }: AmendmentsBannerProps) {
  return (
    <div className="rounded-xl bg-warn-soft p-4">
      <div className="mb-2 flex items-center gap-2 text-sm font-bold text-warn">
        <TriangleAlert className="h-4 w-4" /> This tender was amended
      </div>
      <div className="space-y-2">
        {amendments.map(log => (
          <div key={log.id} className="flex items-start justify-between gap-3 rounded-lg bg-surface p-3 text-body-sm">
            <div>
              <div className="font-semibold">{humanizeCode(log.change_type)}</div>
              <div className="mt-0.5 text-ink-muted">
                {log.previous_value && <>Was: {log.previous_value} → </>}
                <span className="font-medium text-ink">Now: {log.new_value}</span>
              </div>
            </div>
            {!log.is_acknowledged && (
              <Button size="sm" onClick={() => onAcknowledgeCorrigendum(log.id)}>
                Got it
              </Button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
