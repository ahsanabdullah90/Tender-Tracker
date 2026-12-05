import { useEffect, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { KeywordHealth } from '../../../shared/keywordChangeTypes';
import { apiJson } from '../../utils/apiClient';
import { reportIgnoredError } from '../../../shared/errors';

/** Plain-language warnings about the keyword groups (MATCH-11); nothing is shown when all is well. */
export function healthMessages(health: KeywordHealth): string[] {
  const out: string[] = [];
  for (const name of health.quietGroups ?? []) {
    out.push(`"${name}" has not matched a new tender in 14 days. Check its words.`);
  }
  for (const { word, count } of health.dominantWords ?? []) {
    out.push(
      `"${word}" alone brings in ${count} of the ${health.unreviewedInbox} unreviewed tenders. It may be too broad.`
    );
  }
  if (health.filteredHadWantedWord > 0) {
    out.push(
      `${health.filteredHadWantedWord} filtered-out tender${health.filteredHadWantedWord === 1 ? '' : 's'} had a wanted word stopped by an ignore word. See Filtered out in the Inbox.`
    );
  }
  return out;
}

/** Loads the keyword health signals once when the Keywords page opens. */
export function KeywordHealthNotice({ refreshKey }: { refreshKey?: unknown }) {
  const [health, setHealth] = useState<KeywordHealth | null>(null);
  useEffect(() => {
    let live = true;
    apiJson<KeywordHealth>('/api/tracks/health')
      .then(h => {
        if (live) setHealth(h);
      })
      .catch(err => reportIgnoredError('KeywordHealth', err));
    return () => {
      live = false;
    };
  }, [refreshKey]);
  const messages = health ? healthMessages(health) : [];
  if (messages.length === 0) return null;
  return (
    <div role="status" className="space-y-1 rounded-lg bg-warn-soft px-3 py-2 text-xs text-warn">
      {messages.map(m => (
        <div key={m} className="flex items-start gap-1.5">
          <TriangleAlert aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{m}</span>
        </div>
      ))}
    </div>
  );
}
