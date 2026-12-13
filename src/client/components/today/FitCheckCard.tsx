/** Today "Finding good fits": is the fit check working, and is it bringing in the right tenders? */
import type React from 'react';
import { Target, TriangleAlert } from 'lucide-react';
import {
  FIT_SCORECARD_DAILY_DAYS,
  FIT_SCORECARD_DAYS,
  INBOX_TARGET_MAX,
  INBOX_TARGET_MIN,
  type FitScorecard
} from '../../../shared/fitScorecard';
import { Chip, Panel } from '../../ui';
import { fitCheckLine, fitCheckWarning, useFitCheckData } from './todayData';

function Figure({ label, value, children }: { label: string; value: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="min-w-0 px-4 py-3">
      <h3 className="text-body-sm text-ink-muted">{label}</h3>
      <p className="flex flex-wrap items-center gap-2 text-lg font-bold">{value}</p>
      <p className="text-body-sm text-ink-muted">{children}</p>
    </div>
  );
}

function TargetChip({ perDay }: { perDay: number }) {
  if (perDay < INBOX_TARGET_MIN) return <Chip tone="warn">Below target</Chip>;
  if (perDay > INBOX_TARGET_MAX) return <Chip tone="warn">Above target</Chip>;
  return <Chip tone="ok">On target</Chip>;
}

function Scorecard({ scorecard }: { scorecard: FitScorecard }) {
  const { tracked, inbox, newPerDay } = scorecard;
  const decided = inbox.passed + inbox.tracked;
  return (
    <div className="grid divide-y divide-line border-t border-line sm:grid-cols-3 sm:divide-x sm:divide-y-0">
      <Figure
        label={`Tracked (last ${FIT_SCORECARD_DAYS} days)`}
        value={tracked.keywords + tracked.aiOnly + tracked.manual}
      >
        {tracked.keywords} found by keywords · {tracked.aiOnly} found only by AI · {tracked.manual} added by hand
      </Figure>
      <Figure
        label={`Inbox pass rate (last ${FIT_SCORECARD_DAYS} days)`}
        value={decided ? `${Math.round((inbox.passed / decided) * 100)}%` : '–'}
      >
        {decided
          ? `${inbox.passed} of ${decided} Track or Pass decisions were a Pass`
          : 'No Track or Pass decisions yet'}
      </Figure>
      <Figure
        label="New in the Inbox per day"
        value={
          <>
            {newPerDay} <TargetChip perDay={newPerDay} />
          </>
        }
      >
        {FIT_SCORECARD_DAILY_DAYS}-day average, target {INBOX_TARGET_MIN} to {INBOX_TARGET_MAX}
      </Figure>
    </div>
  );
}

export function FitCheckCard({ now, refreshKey }: { now: number; refreshKey: string }) {
  // Re-read every 10 minutes too, so a stalled check shows up on a Today page left open.
  const { status, scorecard } = useFitCheckData(`${refreshKey}:${Math.floor(now / 600_000)}`);
  if (!status && !scorecard) return null;
  const warning = status ? fitCheckWarning(status, now) : null;
  return (
    <Panel testId="today-fit" className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <h2 className="flex items-center gap-2 text-sm font-bold">
          <Target aria-hidden="true" className="h-4 w-4 text-ink-muted" />
          Finding good fits
        </h2>
        {status && <p className="text-body-sm text-ink-muted">{fitCheckLine(status)}</p>}
      </div>
      {warning && (
        <p role="status" className="flex items-start gap-2 border-t border-line px-4 py-2.5 text-sm text-warn">
          <TriangleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="line-clamp-3 min-w-0">{warning}</span>
        </p>
      )}
      {scorecard && <Scorecard scorecard={scorecard} />}
    </Panel>
  );
}
