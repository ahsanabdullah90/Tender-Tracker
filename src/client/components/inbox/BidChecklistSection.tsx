import React, { useEffect, useState } from 'react';
import { CheckSquare, FolderSearch, Plus, Sparkles, Trash2, TriangleAlert } from 'lucide-react';
import type {
  ChecklistItemStatus,
  ChecklistSummary,
  OneDriveDeliverableMatch,
  TenderChecklistItem
} from '../../../shared/bidControlTypes';
import {
  formatExpiryCountdown,
  type RegistrationExpiryWarning,
  type RegistrationExpiryWarningsSummary
} from '../../../shared/vaultExpiry';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { asErrorLike } from '../../../shared/errors';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';
import { SECTION_LABEL_CLASS } from '../../ui/panels';

const STATUS_LABELS: Record<ChecklistItemStatus, string> = {
  needed: 'Needed',
  in_progress: 'In progress',
  ready: 'Ready',
  na: 'N/A'
};

const STATUS_TONES: Record<ChecklistItemStatus, 'neutral' | 'warn' | 'ok'> = {
  needed: 'neutral',
  in_progress: 'warn',
  ready: 'ok',
  na: 'neutral'
};

interface BidChecklistSectionProps {
  tenderId: string;
}

export function BidChecklistSection({ tenderId }: BidChecklistSectionProps) {
  const [items, setItems] = useState<TenderChecklistItem[]>([]);
  const [summary, setSummary] = useState<ChecklistSummary | null>(null);
  const [expiryWarnings, setExpiryWarnings] = useState<RegistrationExpiryWarning[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiJson<{
      items: TenderChecklistItem[];
      summary: ChecklistSummary;
      expiryWarnings?: RegistrationExpiryWarningsSummary;
    }>(`/api/tenders/${encodeURIComponent(tenderId)}/checklist`)
      .then(res => {
        if (!active) return;
        setItems(Array.isArray(res?.items) ? res.items : []);
        setSummary(res?.summary ?? null);
        setExpiryWarnings(Array.isArray(res?.expiryWarnings?.warnings) ? res.expiryWarnings.warnings : []);
      })
      .catch(() => {
        if (!active) return;
        setItems([]);
        setExpiryWarnings([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [tenderId]);

  const handleSeed = async () => {
    setBusy('seed');
    setNotice(null);
    try {
      const res = await apiMutate<{
        items: TenderChecklistItem[];
        summary: ChecklistSummary;
        matchedFromOneDrive: OneDriveDeliverableMatch[];
        expiryWarnings?: RegistrationExpiryWarningsSummary;
      }>(`/api/tenders/${encodeURIComponent(tenderId)}/checklist/seed`, 'POST');
      setItems(res.items);
      setSummary(res.summary);
      if (Array.isArray(res.expiryWarnings?.warnings)) {
        setExpiryWarnings(res.expiryWarnings.warnings);
      }
      setNotice(
        res.matchedFromOneDrive.length > 0
          ? `Seeded checklist and linked ${res.matchedFromOneDrive.length} OneDrive file(s).`
          : `Checklist updated (${res.items.length} item(s)).`
      );
    } catch (err) {
      setNotice(asErrorLike(err).message || 'Could not seed checklist.');
    } finally {
      setBusy(null);
    }
  };

  const handleSyncOneDrive = async () => {
    setBusy('sync');
    setNotice(null);
    try {
      const res = await apiMutate<{
        items: TenderChecklistItem[];
        summary: ChecklistSummary;
        matchedFromOneDrive: OneDriveDeliverableMatch[];
      }>(`/api/tenders/${encodeURIComponent(tenderId)}/checklist/sync-onedrive`, 'POST');
      setItems(res.items);
      setSummary(res.summary);
      setNotice(
        res.matchedFromOneDrive.length > 0
          ? `Linked ${res.matchedFromOneDrive.length} file(s) from OneDrive bid folder.`
          : 'No new matching deliverables found in OneDrive bid folder.'
      );
    } catch (err) {
      setNotice(asErrorLike(err).message || 'Could not scan OneDrive folder.');
    } finally {
      setBusy(null);
    }
  };

  const handleStatusChange = async (itemId: string, status: ChecklistItemStatus) => {
    try {
      const res = await apiMutate<{ item: TenderChecklistItem; summary: ChecklistSummary }>(
        `/api/tenders/${encodeURIComponent(tenderId)}/checklist/${encodeURIComponent(itemId)}`,
        'PATCH',
        { status }
      );
      setItems(prev => prev.map(i => (i.id === itemId ? res.item : i)));
      setSummary(res.summary);
    } catch (err) {
      setNotice(asErrorLike(err).message || 'Could not update item.');
    }
  };

  const handleAddCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTitle.trim();
    if (!title) return;
    setBusy('add');
    try {
      const res = await apiMutate<{ item: TenderChecklistItem; summary: ChecklistSummary }>(
        `/api/tenders/${encodeURIComponent(tenderId)}/checklist`,
        'POST',
        { title, category: 'custom' }
      );
      setItems(prev => [...prev, res.item]);
      setSummary(res.summary);
      setNewTitle('');
    } catch (err) {
      setNotice(asErrorLike(err).message || 'Could not add checklist item.');
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = async (itemId: string) => {
    try {
      const res = await apiMutate<{ summary: ChecklistSummary }>(
        `/api/tenders/${encodeURIComponent(tenderId)}/checklist/${encodeURIComponent(itemId)}`,
        'DELETE'
      );
      setItems(prev => prev.filter(i => i.id !== itemId));
      setSummary(res.summary);
    } catch (err) {
      setNotice(asErrorLike(err).message || 'Could not remove item.');
    }
  };

  const activeTotal = summary ? Math.max(0, summary.total - summary.na) : 0;
  const hasExpiredRegistration = expiryWarnings.some(w => w.severity === 'expired');

  return (
    <section className="rounded-xl border border-line bg-surface p-4" data-testid="bid-checklist-section">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CheckSquare className="h-4 w-4 text-ink-muted" aria-hidden="true" />
          <h3 className={SECTION_LABEL_CLASS}>Submission checklist</h3>
          {activeTotal > 0 && summary && (
            <Chip tone={summary.ready === activeTotal ? 'ok' : 'neutral'}>
              {summary.ready}/{activeTotal} ready
            </Chip>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => void handleSeed()}>
            <Sparkles className="h-3.5 w-3.5" />
            {busy === 'seed' ? 'Seeding…' : 'Seed from RFP'}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void handleSyncOneDrive()}>
            <FolderSearch className="h-3.5 w-3.5" />
            {busy === 'sync' ? 'Scanning…' : 'Scan OneDrive'}
          </Button>
        </div>
      </div>

      {expiryWarnings.length > 0 && (
        <div
          role="status"
          data-testid="bid-checklist-expiry-warnings"
          className={`mb-3 rounded-lg border px-3 py-2 text-xs ${
            hasExpiredRegistration ? 'border-danger bg-danger-soft' : 'border-warn bg-warn-soft'
          }`}
        >
          <div className="mb-1 flex items-center gap-1.5 font-semibold text-ink">
            <TriangleAlert
              className={`h-3.5 w-3.5 shrink-0 ${hasExpiredRegistration ? 'text-danger' : 'text-warn'}`}
              aria-hidden="true"
            />
            <span>
              {hasExpiredRegistration ? 'Expired registration on bid team' : 'Registration expiring soon on bid team'}
            </span>
          </div>
          <ul className="space-y-1">
            {expiryWarnings.map(w => (
              <li
                key={`${w.companyId}:${w.registrationId}`}
                className="flex flex-wrap items-center justify-between gap-2"
              >
                <span className="min-w-0 text-ink">
                  <strong>{w.companyShortName}</strong>: {w.authorityLabel}
                  {w.regNo ? ` (${w.regNo})` : ''}
                </span>
                <Chip tone={w.severity === 'expired' ? 'danger' : 'warn'}>{formatExpiryCountdown(w.daysLeft)}</Chip>
              </li>
            ))}
          </ul>
        </div>
      )}

      {notice && <p className="mb-2 text-xs text-ink-muted">{notice}</p>}

      {loading ? (
        <p className="text-xs text-ink-muted">Loading checklist…</p>
      ) : items.length === 0 ? (
        <p className="text-xs text-ink-muted">
          No checklist items yet. Click <strong>Seed from RFP</strong> or add a custom item below.
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {items.map(item => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
              <div className="min-w-0 flex-1">
                <div className={`font-medium ${item.status === 'na' ? 'line-through text-ink-muted' : 'text-ink'}`}>
                  {item.title}
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-2xs text-ink-muted">
                  <span>{item.category}</span>
                  {item.linked_file && <Chip tone="ok">{item.linked_file}</Chip>}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <select
                  aria-label={`Status for ${item.title}`}
                  value={item.status}
                  onChange={e => void handleStatusChange(item.id, e.target.value as ChecklistItemStatus)}
                  className={`h-7 rounded-md border border-line bg-surface px-2 text-xs font-medium ${
                    STATUS_TONES[item.status] === 'ok'
                      ? 'text-ok'
                      : STATUS_TONES[item.status] === 'warn'
                        ? 'text-warn'
                        : 'text-ink'
                  }`}
                >
                  {(Object.keys(STATUS_LABELS) as ChecklistItemStatus[]).map(st => (
                    <option key={st} value={st}>
                      {STATUS_LABELS[st]}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  aria-label={`Delete ${item.title}`}
                  onClick={() => void handleDelete(item.id)}
                  className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-danger"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={e => void handleAddCustom(e)} className="mt-3 flex items-center gap-2">
        <input
          type="text"
          value={newTitle}
          onChange={e => setNewTitle(e.target.value)}
          placeholder="Add custom deliverable (e.g. Audited Balance Sheet)"
          aria-label="New checklist item"
          className={`${FIELD_INPUT_CLASS} h-8 flex-1 text-xs`}
        />
        <Button size="sm" type="submit" variant="secondary" disabled={!newTitle.trim() || busy === 'add'}>
          <Plus className="h-3.5 w-3.5" />
          Add
        </Button>
      </form>
    </section>
  );
}
