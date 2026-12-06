import { ArrowLeft, CheckCheck } from 'lucide-react';
import { Button } from '../../ui';

/**
 * Row above the Inbox list when it was reached from the categories home: "All categories" goes
 * back, the open category (or "All tenders") is named, and "Pass all seen" clears read tenders
 * of that category in one confirmed step.
 */
export function CategoryBackBar({
  title,
  onBack,
  seenCount,
  onPassSeen,
  passing,
  disabled
}: {
  title: string;
  onBack: () => void;
  /** Read, unbookmarked New Opportunity tenders in the open category; 0 hides the button. */
  seenCount: number;
  onPassSeen: () => void;
  passing: boolean;
  disabled: boolean;
}) {
  return (
    <div className="mb-2 flex flex-wrap items-center gap-3" data-testid="category-back-bar">
      <Button size="sm" variant="ghost" onClick={onBack}>
        <ArrowLeft aria-hidden="true" className="h-4 w-4" />
        All categories
      </Button>
      <h2 className="min-w-0 truncate text-base font-semibold text-ink">{title}</h2>
      {seenCount > 0 && (
        <Button size="sm" className="ml-auto" disabled={disabled} onClick={onPassSeen}>
          <CheckCheck aria-hidden="true" className="h-4 w-4" />
          {passing ? 'Passing…' : `Pass all seen (${seenCount})`}
        </Button>
      )}
    </div>
  );
}
