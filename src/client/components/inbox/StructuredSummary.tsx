import type { BidBrief, TenderSummary } from '../../../shared/types';
import { Chip } from '../../ui';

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
export function StructuredSummary({ summary, bidBrief }: { summary: TenderSummary; bidBrief?: BidBrief | null }) {
  const buyer = [summary.buyer, summary.location].filter((v): v is string => Boolean(v));
  const bidSecurity = summary.bidSecurity || bidBrief?.bidSecurityAmount || null;
  const tenderFee = summary.tenderFee || bidBrief?.tenderFee || null;
  const bidMethod = summary.bidMethod || bidBrief?.bidMethod || null;
  const registrations =
    summary.requiredRegistrations && summary.requiredRegistrations.length > 0
      ? summary.requiredRegistrations
      : (bidBrief?.requiredRegistrations ?? []);
  const hasQuickFacts = Boolean(bidSecurity || tenderFee || bidMethod);

  return (
    <div className="space-y-3 rounded-xl border border-line bg-surface-2 p-4" data-testid="structured-summary">
      {hasQuickFacts && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" data-testid="summary-quick-facts">
          <div className="rounded-lg bg-surface px-3 py-2">
            <div className="text-2xs text-ink-muted">Bid security / CDR</div>
            <div className="mt-0.5 font-mono text-xs font-semibold text-ink">{bidSecurity || 'Not stated'}</div>
          </div>
          <div className="rounded-lg bg-surface px-3 py-2">
            <div className="text-2xs text-ink-muted">Tender fee</div>
            <div className="mt-0.5 font-mono text-xs font-semibold text-ink">{tenderFee || 'Not stated'}</div>
          </div>
          <div className="rounded-lg bg-surface px-3 py-2">
            <div className="text-2xs text-ink-muted">Bidding method</div>
            <div className="mt-0.5 text-xs font-semibold text-ink">{bidMethod || 'Not stated'}</div>
          </div>
        </div>
      )}

      {registrations.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" data-testid="summary-registrations">
          <span className="mr-1 text-xs font-semibold text-ink-muted">Registrations:</span>
          {registrations.map(reg => (
            <Chip key={reg} tone="accent">
              {reg}
            </Chip>
          ))}
        </div>
      )}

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
