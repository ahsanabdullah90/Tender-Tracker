import { Tabs } from '../../ui';
import type { InboxView } from './useReviewView';

/** "Inbox | Review" switch; shown only once the AI fit check has put something in Review. */
export function InboxViewTabs({
  view,
  inboxCount,
  reviewCount,
  onChange
}: {
  view: InboxView;
  inboxCount: number;
  reviewCount: number;
  onChange: (view: InboxView) => void;
}) {
  if (reviewCount === 0 && view === 'inbox') return null;
  return (
    <div className="mb-3">
      <Tabs<InboxView>
        label="Inbox lists"
        value={view}
        onChange={onChange}
        items={[
          { id: 'inbox', label: 'Inbox', count: inboxCount },
          { id: 'review', label: 'Review', count: reviewCount }
        ]}
      />
    </div>
  );
}
