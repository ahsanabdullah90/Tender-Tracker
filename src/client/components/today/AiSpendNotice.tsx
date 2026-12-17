/** Today notice shown when the daily AI spend cap is reached: fit checks, summaries and chat stop until midnight (F2-4). */
import { Coins } from 'lucide-react';
import type { KpiStats } from '../../../shared/types';

export function AiSpendNotice({ aiSpend }: { aiSpend: KpiStats['aiSpend'] }) {
  if (!aiSpend?.capReached) return null;
  return (
    <p
      role="status"
      data-testid="ai-spend-notice"
      className="flex flex-wrap items-center gap-x-1.5 gap-y-1 rounded-md border border-warn bg-warn-soft px-3 py-2 text-sm"
    >
      <Coins aria-hidden="true" className="h-4 w-4 shrink-0 text-warn" />
      <span className="font-semibold">DeepSeek and Gemini are paused for today.</span>
      <span>
        The daily spend limit of ${aiSpend.capUsd.toFixed(2)} was reached (${aiSpend.spentUsd.toFixed(2)}
        used). Claude keeps working. The other features start again after midnight (Pakistan time), or raise the limit
        under Settings &amp; data → AI Tools.
      </span>
    </p>
  );
}
