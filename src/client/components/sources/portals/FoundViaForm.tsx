import { useState } from 'react';
import type { FoundViaAnswer } from '../../../../shared/clientTypes';
import { Button, FIELD_INPUT_CLASS } from '../../../ui';
import type { FoundViaInput } from '../../../utils/useClients';

export interface PortalOption {
  portal_id: string;
  portal_name: string;
}

/** "Where did you find it?" for one tender. The answer teaches the client list (EX-4a). */
export function FoundViaForm({
  tenderId,
  portals,
  onSave,
  onSkip,
  skipLabel = 'Skip'
}: {
  tenderId: string;
  portals: PortalOption[];
  onSave: (input: FoundViaInput) => Promise<boolean>;
  onSkip: () => void;
  skipLabel?: string;
}) {
  const [answer, setAnswer] = useState<FoundViaAnswer | ''>('');
  const [portalId, setPortalId] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);

  const ready = answer === 'portal' ? Boolean(portalId) : answer === 'own_site' ? Boolean(url.trim()) : answer !== '';

  const save = async () => {
    if (!answer) return;
    setBusy(true);
    const input: FoundViaInput = { tender_id: tenderId, answer };
    if (answer === 'portal') input.portal_id = portalId;
    if (answer === 'own_site') input.url = url.trim();
    const ok = await onSave(input);
    setBusy(false);
    if (ok) onSkip();
  };

  return (
    <div className="space-y-3" data-testid="found-via-form">
      <label className="block">
        <span className="mb-1 block text-xs font-semibold text-ink-muted">Where did you find it?</span>
        <select
          value={answer}
          onChange={e => setAnswer(e.target.value as FoundViaAnswer | '')}
          className={FIELD_INPUT_CLASS}
          aria-label="Where did you find it?"
        >
          <option value="">Choose an answer…</option>
          <option value="newspaper">In the newspaper</option>
          <option value="portal">On a portal we track</option>
          <option value="own_site">On the client&apos;s own website</option>
          <option value="other">Somewhere else</option>
        </select>
      </label>
      {answer === 'portal' && (
        <select
          value={portalId}
          onChange={e => setPortalId(e.target.value)}
          className={FIELD_INPUT_CLASS}
          aria-label="Portal"
        >
          <option value="">Choose a portal…</option>
          {portals.map(p => (
            <option key={p.portal_id} value={p.portal_id}>
              {p.portal_name}
            </option>
          ))}
        </select>
      )}
      {answer === 'own_site' && (
        <input
          type="url"
          value={url}
          onChange={e => setUrl(e.target.value)}
          placeholder="https://client.example.org/tenders"
          aria-label="Client website address"
          className={FIELD_INPUT_CLASS}
        />
      )}
      <div className="flex justify-end gap-2">
        <Button onClick={onSkip}>{skipLabel}</Button>
        <Button variant="primary" disabled={busy || !ready} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Save answer'}
        </Button>
      </div>
    </div>
  );
}
