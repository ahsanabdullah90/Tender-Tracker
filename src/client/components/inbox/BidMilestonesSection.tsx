import React, { useEffect, useState } from 'react';
import { CalendarClock, Check, Plus, Sparkles, Trash2 } from 'lucide-react';
import type { MilestoneKind, TenderMilestone } from '../../../shared/bidControlTypes';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { formatDate } from '../../utils/format';
import { asErrorLike } from '../../../shared/errors';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';
import { SECTION_LABEL_CLASS } from '../../ui/panels';

const KIND_LABELS: Record<MilestoneKind, string> = {
  pre_bid_meeting: 'Pre-bid meeting',
  clarification_deadline: 'Clarification deadline',
  bid_security_due: 'Bid security / CDR due',
  bid_opening: 'Bid opening',
  custom: 'Custom milestone'
};

interface BidMilestonesSectionProps {
  tenderId: string;
}

export function BidMilestonesSection({ tenderId }: BidMilestonesSectionProps) {
  const [milestones, setMilestones] = useState<TenderMilestone[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<MilestoneKind>('pre_bid_meeting');
  const [dueDate, setDueDate] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiJson<{ milestones: TenderMilestone[] }>(`/api/tenders/${encodeURIComponent(tenderId)}/milestones`)
      .then(res => {
        if (active) setMilestones(Array.isArray(res?.milestones) ? res.milestones : []);
      })
      .catch(() => {
        if (active) setMilestones([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [tenderId]);

  const handleSeed = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiMutate<{ milestones: TenderMilestone[] }>(
        `/api/tenders/${encodeURIComponent(tenderId)}/milestones/seed`,
        'POST'
      );
      setMilestones(res.milestones);
      setNotice(
        res.milestones.length > 0
          ? `Detected ${res.milestones.length} milestone(s).`
          : 'No intermediate milestone dates found in tender text.'
      );
    } catch (err) {
      setNotice(asErrorLike(err).message || 'Could not detect milestones.');
    } finally {
      setBusy(false);
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !dueDate) return;
    setBusy(true);
    try {
      const dueIso = new Date(`${dueDate}T11:00:00+05:00`).toISOString();
      const res = await apiMutate<{ milestone: TenderMilestone }>(
        `/api/tenders/${encodeURIComponent(tenderId)}/milestones`,
        'POST',
        { title: title.trim(), kind, due_at: dueIso }
      );
      setMilestones(prev => [...prev, res.milestone].sort((a, b) => a.due_at.localeCompare(b.due_at)));
      setTitle('');
      setDueDate('');
    } catch (err) {
      setNotice(asErrorLike(err).message || 'Could not add milestone.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleDone = async (m: TenderMilestone) => {
    const completed_at = m.completed_at ? null : new Date().toISOString();
    try {
      const res = await apiMutate<{ milestone: TenderMilestone }>(
        `/api/tenders/${encodeURIComponent(tenderId)}/milestones/${encodeURIComponent(m.id)}`,
        'PATCH',
        { completed_at }
      );
      setMilestones(prev => prev.map(x => (x.id === m.id ? res.milestone : x)));
    } catch (err) {
      setNotice(asErrorLike(err).message || 'Could not update milestone.');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiMutate(`/api/tenders/${encodeURIComponent(tenderId)}/milestones/${encodeURIComponent(id)}`, 'DELETE');
      setMilestones(prev => prev.filter(m => m.id !== id));
    } catch (err) {
      setNotice(asErrorLike(err).message || 'Could not delete milestone.');
    }
  };

  return (
    <section className="rounded-xl border border-line bg-surface p-4" data-testid="bid-milestones-section">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CalendarClock className="h-4 w-4 text-ink-muted" aria-hidden="true" />
          <h3 className={SECTION_LABEL_CLASS}>Bid milestones</h3>
          {milestones.length > 0 && <Chip>{milestones.length}</Chip>}
        </div>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void handleSeed()}>
          <Sparkles className="h-3.5 w-3.5" />
          Detect dates
        </Button>
      </div>

      {notice && <p className="mb-2 text-xs text-ink-muted">{notice}</p>}

      {loading ? (
        <p className="text-xs text-ink-muted">Loading milestones…</p>
      ) : milestones.length === 0 ? (
        <p className="text-xs text-ink-muted">No intermediate milestones yet (pre-bid, clarifications, CDR).</p>
      ) : (
        <ul className="divide-y divide-line">
          {milestones.map(m => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
              <div className="min-w-0 flex-1">
                <div className={`font-medium ${m.completed_at ? 'line-through text-ink-muted' : 'text-ink'}`}>
                  {m.title}
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-2xs text-ink-muted">
                  <span className="font-mono">{formatDate(m.due_at)}</span>
                  {m.source === 'corrigendum' && <Chip tone="warn">Revised by corrigendum</Chip>}
                </div>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label={m.completed_at ? `Reopen ${m.title}` : `Complete ${m.title}`}
                  onClick={() => void handleToggleDone(m)}
                  className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium cursor-pointer ${
                    m.completed_at
                      ? 'border-ok/40 bg-ok-soft text-ok'
                      : 'border-line bg-surface text-ink-muted hover:bg-surface-2 hover:text-ink'
                  }`}
                >
                  <Check className="h-3 w-3" />
                  {m.completed_at ? 'Done' : 'Mark done'}
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${m.title}`}
                  onClick={() => void handleDelete(m.id)}
                  className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-danger"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={e => void handleAdd(e)} className="mt-3 flex flex-wrap items-center gap-2">
        <select
          aria-label="Milestone type"
          value={kind}
          onChange={e => setKind(e.target.value as MilestoneKind)}
          className={`${FIELD_INPUT_CLASS} h-8 w-auto text-xs`}
        >
          {(Object.keys(KIND_LABELS) as MilestoneKind[]).map(k => (
            <option key={k} value={k}>
              {KIND_LABELS[k]}
            </option>
          ))}
        </select>
        <input
          type="text"
          value={title}
          onChange={e => setTitle(e.target.value)}
          placeholder="Title (e.g. Pre-bid conference)"
          aria-label="Milestone title"
          className={`${FIELD_INPUT_CLASS} h-8 min-w-[10rem] flex-1 text-xs`}
        />
        <input
          type="date"
          value={dueDate}
          onChange={e => setDueDate(e.target.value)}
          aria-label="Milestone date"
          className={`${FIELD_INPUT_CLASS} h-8 w-auto font-mono text-xs`}
        />
        <Button size="sm" type="submit" variant="secondary" disabled={!title.trim() || !dueDate || busy}>
          <Plus className="h-3.5 w-3.5" />
          Add
        </Button>
      </form>
    </section>
  );
}
