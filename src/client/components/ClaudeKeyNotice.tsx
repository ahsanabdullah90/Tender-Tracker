/** "Needs a Claude key" note for the four firm-private features, which run on Claude only (F2-12). */
import { useEffect, useState } from 'react';
import { Notice } from '../ui/panels';
import { apiJson } from '../utils/apiClient';

/** True once `/api/ai/status` says no Claude key is saved; false while loading or when a key exists. */
export function useClaudeKeyMissing(): boolean {
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let active = true;
    apiJson<{ connections?: { claude?: { configured?: boolean } } }>('/api/ai/status')
      .then(status => {
        if (active) setMissing(status.connections?.claude?.configured === false);
      })
      .catch(() => {
        /* status unknown: show nothing rather than a wrong warning */
      });
    return () => {
      active = false;
    };
  }, []);
  return missing;
}

/** Shown above a firm-private feature when no Claude key is saved; renders nothing otherwise. */
export function ClaudeKeyNotice({ feature }: { feature: string }) {
  if (!useClaudeKeyMissing()) return null;
  return (
    <Notice tone="warn" testId="claude-key-notice">
      {feature} needs a Claude key, because it works on your firm's private documents and only uses Claude. Add the key
      under Settings &amp; data → AI Tools.
    </Notice>
  );
}
