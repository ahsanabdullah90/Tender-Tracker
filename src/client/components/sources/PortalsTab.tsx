import { useState } from 'react';
import { Plus, Search } from 'lucide-react';
import type { PortalHealth } from '../../../shared/types';
import { Button, EmptyState, FIELD_INPUT_CLASS, Panel, Tabs } from '../../ui';
import { formatRelativeAge } from '../../utils/format';
import { usePortalActivity } from '../../utils/usePortalActivity';
import { useRetryMissing } from '../../utils/useRetryMissing';
import { useSupportDesk } from '../../utils/useSupportDesk';
import { PortalCredentialsModal } from './portals/PortalCredentialsModal';
import { SourcesScreenProps } from './shared';
import { PORTAL_STATE_ORDER, portalState } from './portals/portalHelpers';
import { PortalRow } from './portals/PortalRow';
import { ClientsPanel } from './portals/ClientsPanel';
import { usePortalEditor } from './portals/usePortalEditor';
import { EditPortalDialog } from './portals/EditPortalDialog';
import { AddPortalDialog } from './portals/AddPortalDialog';
import { DeletePortalDialog } from './portals/DeletePortalDialog';
import { SECTION_LABEL_CLASS } from '../../ui/panels';

export function PortalsTab(
  props: Pick<
    SourcesScreenProps,
    | 'portals'
    | 'onUpdatePortal'
    | 'onAddPortal'
    | 'onDeletePortal'
    | 'onPortalsChanged'
    | 'onLaunchHitl'
    | 'onVerifyHitl'
    | 'onScanSinglePortal'
  >
) {
  const { portals } = props;
  const editor = usePortalEditor(props.onUpdatePortal, props.onPortalsChanged);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<PortalHealth | null>(null);
  const [credentialsFor, setCredentialsFor] = useState<PortalHealth | null>(null);
  const [verifyingIds, setVerifyingIds] = useState<Set<string>>(() => new Set());
  const [view, setView] = useState<'all' | 'attention' | 'working'>('all');
  const [query, setQuery] = useState('');

  // Refetch the activity numbers when a scan finishes (a portal's last check time changes).
  const [retryRefresh, setRetryRefresh] = useState(0);
  const activity = usePortalActivity(
    true,
    portals.map(p => `${p.portal_id}:${p.last_scan_at ?? ''}`).join('|') + `#${retryRefresh}`
  );
  const { retry: retryMissing, busyId: retryingId } = useRetryMissing(() => setRetryRefresh(n => n + 1));
  const supportDesk = useSupportDesk(true, `${portals.map(p => p.last_scan_at ?? '').join('|')}#${retryRefresh}`);
  const activityById = new Map((activity ?? []).map(a => [a.portal_id, a]));

  const working = portals.filter(p => portalState(p) === 'working').length;
  const unchecked = portals.filter(p => portalState(p) === 'unchecked').length;
  const attentionCount = portals.filter(p => portalState(p) !== 'working').length;
  const latestSuccess = portals
    .map(p => p.last_success_at)
    .filter((x): x is string => Boolean(x))
    .sort()
    .reverse()[0];

  const q = query.trim().toLowerCase();
  const visible = portals.filter(p => {
    const state = portalState(p);
    if (view === 'attention' && state === 'working') return false;
    if (view === 'working' && state !== 'working') return false;
    if (!q) return true;
    return [p.portal_name, p.category, p.tenders_url, p.base_url, p.portal_id]
      .filter(Boolean)
      .some(s => String(s).toLowerCase().includes(q));
  });
  const groups = new Map<string, PortalHealth[]>();
  for (const p of visible) {
    const key = p.category || 'Other';
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const orderedGroups = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));

  const renderRow = (p: PortalHealth) => (
    <PortalRow
      key={p.portal_id}
      portal={p}
      activity={activityById.get(p.portal_id)}
      verifying={verifyingIds.has(p.portal_id)}
      onLaunchHitl={id => {
        props.onLaunchHitl(id);
        setVerifyingIds(prev => new Set(prev).add(id));
      }}
      onVerifyHitl={id => {
        props.onVerifyHitl(id);
        setVerifyingIds(prev => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }}
      onScan={props.onScanSinglePortal}
      supportDesk={supportDesk}
      onRetryMissing={retryMissing}
      retryingMissing={retryingId === p.portal_id}
      onEdit={editor.startEdit}
      onDelete={setDeleting}
    />
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm text-ink-muted" data-testid="portals-summary">
            <span className="font-semibold text-ink">
              {working} of {portals.length} portals are working.
            </span>
            {unchecked > 0 && <> {unchecked} not checked yet.</>}
            {latestSuccess && <> {formatRelativeAge(latestSuccess, { prefix: 'Last success' })}.</>} Add or remove
            provincial and federal portals at any time.
          </p>
        </div>
        <Button variant="primary" className="shrink-0" onClick={() => setAdding(true)}>
          <Plus className="h-4 w-4" /> Add portal
        </Button>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <Tabs
          label="Show portals"
          value={view}
          onChange={setView}
          items={[
            { id: 'all', label: 'All', count: portals.length, controls: 'portal-list' },
            { id: 'attention', label: 'Needs attention', count: attentionCount, controls: 'portal-list' },
            { id: 'working', label: 'Working', count: working, controls: 'portal-list' }
          ]}
        />
        <label className="relative mb-1 block w-full sm:w-72">
          <span className="sr-only">Search portals</span>
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
          />
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search by name, category or address"
            className={`${FIELD_INPUT_CLASS} pl-9`}
          />
        </label>
      </div>

      <div id="portal-list" role="tabpanel" aria-label="Portals" className="space-y-4">
        {orderedGroups.length === 0 ? (
          <Panel>
            <EmptyState
              title={
                q
                  ? 'No portals match your search'
                  : view === 'attention'
                    ? 'Every portal is working'
                    : 'No portals here'
              }
              body={q ? 'Try a different name, category or web address.' : undefined}
            />
          </Panel>
        ) : (
          orderedGroups.map(([category, list]) => (
            <section key={category} aria-labelledby={`portal-group-${category}`}>
              <h3
                id={`portal-group-${category}`}
                className={`mb-1.5 flex items-center gap-2 px-1 ${SECTION_LABEL_CLASS}`}
              >
                {category} <span className="font-mono normal-case">{list.length}</span>
              </h3>
              <Panel>
                <ul>
                  {[...list]
                    .sort(
                      (a, b) => PORTAL_STATE_ORDER.indexOf(portalState(a)) - PORTAL_STATE_ORDER.indexOf(portalState(b))
                    )
                    .map(renderRow)}
                </ul>
              </Panel>
            </section>
          ))
        )}
      </div>
      <ClientsPanel portals={portals} />
      <EditPortalDialog editor={editor} onRequestDelete={setDeleting} onOpenCredentials={setCredentialsFor} />

      <PortalCredentialsModal
        portal={credentialsFor}
        isOpen={Boolean(credentialsFor)}
        onClose={() => setCredentialsFor(null)}
        onSuccess={() => {
          if (credentialsFor) {
            void Promise.resolve(props.onUpdatePortal(credentialsFor.portal_id, { status: 'online' })).catch(() => {});
          }
        }}
      />

      <AddPortalDialog open={adding} onClose={() => setAdding(false)} onAddPortal={props.onAddPortal} />

      <DeletePortalDialog portal={deleting} onClose={() => setDeleting(null)} onDeletePortal={props.onDeletePortal} />
    </div>
  );
}
