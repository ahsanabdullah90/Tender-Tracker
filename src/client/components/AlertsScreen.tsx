import { useState, type ReactNode } from 'react';
import { BellRing, CheckCircle2, TriangleAlert } from 'lucide-react';
import { Button, EmptyState, Panel, Tabs, useToast } from '../ui';
import { AlertDetail, AlertList, useAlerts, type AlertsFilter } from './alerts';

interface AlertsScreenProps {
  headerActions?: ReactNode;
  /** Open on this tender's alert (from a "Change waiting in Alerts" marker). */
  focusTenderId?: string | null;
  /** A decision was saved: refresh the badge, markers and tender lists. */
  onAlertsChanged: () => void;
  onOpenTender: (tenderId: string) => void;
}

/**
 * Alerts: corrigendum and addendum changes beside a picture of the notice. Accept writes the change
 * into the tender, Edit corrects it first, Reject leaves the tender. Laid out like the Inbox: the
 * list on the left, the selected alert on the right.
 */
export function AlertsScreen({ headerActions, focusTenderId, onAlertsChanged, onOpenTender }: AlertsScreenProps) {
  const toast = useToast();
  const [filter, setFilter] = useState<AlertsFilter>('pending');
  const view = useAlerts({ filter, focusTenderId, onChanged: onAlertsChanged, toast });
  const { alerts, loadState, selected } = view;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 p-6" data-testid="alerts-screen">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-bold">Alerts</h1>
        <span className="text-sm text-ink-muted">Corrigenda and addenda to check against the notice</span>
        {headerActions && <div className="ml-auto flex items-center gap-2">{headerActions}</div>}
      </div>

      <Tabs
        label="Alert filter"
        value={filter}
        onChange={setFilter}
        items={[
          { id: 'pending', label: 'Waiting', count: filter === 'pending' ? alerts.length : undefined },
          { id: 'done', label: 'Done' }
        ]}
      />

      {loadState === 'error' ? (
        <Panel>
          <EmptyState
            icon={<TriangleAlert className="h-8 w-8 text-danger" />}
            title="Couldn't load alerts"
            body="The app server did not answer."
            action={<Button onClick={() => void view.reload()}>Try again</Button>}
          />
        </Panel>
      ) : loadState === 'loaded' && alerts.length === 0 ? (
        <Panel>
          <EmptyState
            icon={
              filter === 'pending' ? <CheckCircle2 className="h-8 w-8 text-ok" /> : <BellRing className="h-8 w-8" />
            }
            title={filter === 'pending' ? 'No changes waiting' : 'No decided alerts yet'}
            body={
              filter === 'pending'
                ? 'When a portal publishes a corrigendum or addendum for a tender, it appears here to check.'
                : 'Accepted and rejected alerts are kept here as each tender’s change history.'
            }
          />
        </Panel>
      ) : (
        <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(18rem,26rem)_minmax(0,1fr)]">
          <Panel className="min-h-0 overflow-y-auto">
            {loadState === 'loading' ? (
              <p className="px-4 py-6 text-sm text-ink-muted" role="status">
                Loading alerts…
              </p>
            ) : (
              <AlertList alerts={alerts} selectedId={selected?.id ?? null} onSelect={view.setSelectedId} />
            )}
          </Panel>
          <Panel className="min-h-0 overflow-y-auto p-5">
            {selected ? (
              <AlertDetail
                key={selected.id}
                alert={selected}
                busy={view.busyId === selected.id}
                onAccept={(alert, changes) => void view.accept(alert, changes)}
                onReject={alert => void view.reject(alert)}
                onOpenTender={onOpenTender}
              />
            ) : (
              <p className="text-sm text-ink-muted">Choose an alert on the left.</p>
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}
