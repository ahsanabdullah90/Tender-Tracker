import type { TenderSummary } from '../../../shared/types';

const SOURCE_LABEL: Record<TenderSummary['source'], string> = {
  documents: 'From the tender documents',
  notice: 'From the full tender notice',
  listing: 'From the portal listing only; updates when documents arrive'
};

function Row({ label, items }: { label: string; items: string[] }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[10rem_1fr]">
      <dt className="text-xs font-semibold text-ink-muted">{label}</dt>
      <dd className="text-body-sm text-ink">
        {items.length === 0 ? (
          <span className="text-ink-muted">Not stated</span>
        ) : items.length === 1 ? (
          items[0]
        ) : (
          <ul className="list-disc space-y-0.5 pl-4">
            {items.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        )}
      </dd>
    </div>
  );
}

/** The tender's structured Summary (docs/13 SUM-1): the same headings for every tender, "Not stated" when empty. */
export function StructuredSummary({ summary }: { summary: TenderSummary }) {
  const buyer = [summary.buyer, summary.location].filter((v): v is string => Boolean(v));
  return (
    <div className="space-y-3 rounded-xl border border-line bg-surface-2 p-4" data-testid="structured-summary">
      <dl className="space-y-2.5">
        <Row label="What the work is" items={[summary.scope]} />
        <Row label="Buyer and location" items={buyer.length ? [buyer.join(', ')] : []} />
        <Row label="Key dates" items={summary.keyDates} />
        <Row label="Who can bid" items={summary.whoCanBid} />
        <Row label="Money" items={summary.money} />
        <Row label="How to bid" items={summary.howToBid} />
        <Row label="Documents" items={summary.documents} />
      </dl>
      <p className="text-2xs text-ink-muted">
        {summary.sourceNote && summary.source === 'listing'
          ? 'From the portal listing only'
          : SOURCE_LABEL[summary.source]}
        {summary.sourceNote ? `. ${summary.sourceNote}` : ''}
      </p>
    </div>
  );
}
