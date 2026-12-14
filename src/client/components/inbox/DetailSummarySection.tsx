import { useState } from 'react';
import { Pencil, Sparkles } from 'lucide-react';
import type { Tender } from '../../../shared/types';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { buildEditForm, getTenderDocProcessingState } from './detailHelpers';
import { HighlightedDescription } from './HighlightedDescription';
import { StructuredSummary } from './StructuredSummary';
import { SECTION_LABEL_CLASS } from '../../ui/panels';

interface DetailSummarySectionProps {
  tender: Tender;
  keywords: string[];
  docState: ReturnType<typeof getTenderDocProcessingState>;
  analyzing: boolean;
  onAnalyzeWithAi: () => void;
  onTenderSaved: (updated: Tender) => void;
  onStatusMessage: (status: { text: string; isError?: boolean } | null) => void;
}

/** Tender Summary, inline Edit Details form, and collapsible Go / No-Go Bid Brief. */
export function DetailSummarySection({
  tender,
  keywords,
  docState,
  analyzing,
  onAnalyzeWithAi,
  onTenderSaved,
  onStatusMessage
}: DetailSummarySectionProps) {
  const [editingDetails, setEditingDetails] = useState(false);
  const [savingDetails, setSavingDetails] = useState(false);
  const [editForm, setEditForm] = useState(() => buildEditForm(tender));

  // Edit state is per tender: Detail remounts this section with key={tender.id}.

  const handleSaveDetails = async () => {
    setSavingDetails(true);
    onStatusMessage(null);
    try {
      const initialClosingDate = buildEditForm(tender).closing_date;
      const patchPayload: Record<string, unknown> = {
        title: editForm.title,
        organization: editForm.organization,
        reference_no: editForm.reference_no,
        estimated_value: editForm.estimated_value || null,
        direct_url: editForm.direct_url,
        description: editForm.description
      };
      if (editForm.closing_date !== initialClosingDate) {
        patchPayload.closing_date = editForm.closing_date || null;
      }
      const data = await apiMutate<{ tender?: Tender; error?: string; message?: string }>(
        `/api/tenders/${tender.id}`,
        'PATCH',
        patchPayload
      );
      if (data.tender) {
        onTenderSaved(data.tender);
        setEditingDetails(false);
        onStatusMessage({ text: 'Tender details updated.' });
      } else {
        onStatusMessage({ text: data.error || 'Could not save details.', isError: true });
      }
    } catch (err) {
      const data = (err as { data?: { error?: string; message?: string } } | null)?.data;
      onStatusMessage({
        text: data?.error || data?.message || 'Could not save details.',
        isError: true
      });
    } finally {
      setSavingDetails(false);
    }
  };

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className={`${SECTION_LABEL_CLASS}`}>Summary</h3>
        <div className="flex items-center gap-1.5">
          <Button size="sm" onClick={onAnalyzeWithAi} disabled={analyzing}>
            <Sparkles className="h-3.5 w-3.5" />
            {analyzing ? 'Analyzing…' : 'Extract with AI'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setEditForm(buildEditForm(tender));
              setEditingDetails(v => !v);
            }}
          >
            <Pencil className="h-3.5 w-3.5" />
            {editingDetails ? 'Cancel edit' : 'Edit details'}
          </Button>
        </div>
      </div>

      {editingDetails ? (
        <div className="space-y-3 rounded-xl border border-line bg-surface-2 p-4">
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-muted">Title</span>
            <input
              value={editForm.title}
              onChange={e => setEditForm({ ...editForm, title: e.target.value })}
              className={FIELD_INPUT_CLASS}
            />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-ink-muted">Organization</span>
              <input
                value={editForm.organization}
                onChange={e => setEditForm({ ...editForm, organization: e.target.value })}
                className={FIELD_INPUT_CLASS}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-ink-muted">Reference no.</span>
              <input
                value={editForm.reference_no}
                onChange={e => setEditForm({ ...editForm, reference_no: e.target.value })}
                className={`${FIELD_INPUT_CLASS} font-mono`}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-ink-muted">Closing date</span>
              <input
                type="date"
                value={editForm.closing_date}
                onChange={e => setEditForm({ ...editForm, closing_date: e.target.value })}
                className={`${FIELD_INPUT_CLASS} font-mono`}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-ink-muted">Estimated value</span>
              <input
                value={editForm.estimated_value}
                onChange={e => setEditForm({ ...editForm, estimated_value: e.target.value })}
                placeholder="e.g. PKR 25,000,000"
                className={FIELD_INPUT_CLASS}
              />
            </label>
          </div>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-muted">Summary / Scope</span>
            <textarea
              rows={4}
              value={editForm.description}
              onChange={e => setEditForm({ ...editForm, description: e.target.value })}
              placeholder="Enter tender scope, eligibility requirements, or summary bullets…"
              className={FIELD_INPUT_CLASS}
            />
          </label>
          <div className="flex justify-end gap-2">
            <Button size="sm" onClick={() => setEditingDetails(false)}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" disabled={savingDetails} onClick={() => void handleSaveDetails()}>
              {savingDetails ? 'Saving…' : 'Save changes'}
            </Button>
          </div>
        </div>
      ) : tender.structured_summary ? (
        <StructuredSummary summary={tender.structured_summary} bidBrief={tender.bid_brief} />
      ) : tender.description && tender.description.trim() ? (
        <HighlightedDescription text={tender.description} keywords={keywords} />
      ) : docState.kind === 'processing' || docState.kind === 'queued' ? (
        <div className="rounded-lg border border-dashed border-line bg-surface-2 px-4 py-3 text-sm text-ink-muted">
          Documents for this tender are currently{' '}
          {docState.kind === 'processing' ? 'being processed' : 'queued for background extraction'}. Summary and scope
          details will appear automatically once extracted, or click{' '}
          <span className="font-semibold text-ink">Fetch documents</span> to run now.
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-line bg-surface-2 px-4 py-3 text-sm text-ink-muted">
          No detailed scope was provided on the portal listing page. Click{' '}
          <span className="font-semibold text-ink">Extract with AI</span> to analyze the portal page, or upload a tender
          notice image/PDF below.
        </div>
      )}

      {!tender.structured_summary && tender.bid_brief && (
        <details className="mt-4 rounded-xl border border-line bg-surface-2 p-4" open>
          <summary className={`cursor-pointer select-none ${SECTION_LABEL_CLASS}`}>Go / No-Go Bid Brief</summary>
          <div className="mt-3 space-y-3 text-sm">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div className="rounded-lg bg-surface px-3 py-2">
                <div className="text-2xs text-ink-muted">Bid security / CDR</div>
                <div className="mt-0.5 font-mono text-xs font-semibold text-ink">
                  {tender.bid_brief.bidSecurityAmount || 'Not stated'}
                </div>
              </div>
              <div className="rounded-lg bg-surface px-3 py-2">
                <div className="text-2xs text-ink-muted">Tender fee</div>
                <div className="mt-0.5 font-mono text-xs font-semibold text-ink">
                  {tender.bid_brief.tenderFee || 'Not stated'}
                </div>
              </div>
              <div className="rounded-lg bg-surface px-3 py-2">
                <div className="text-2xs text-ink-muted">Bidding method</div>
                <div className="mt-0.5 text-xs font-semibold text-ink">
                  {tender.bid_brief.bidMethod || 'Not stated'}
                </div>
              </div>
            </div>

            {tender.bid_brief.requiredRegistrations?.length > 0 && (
              <div>
                <div className="mb-1 text-xs font-semibold text-ink-muted">Required registrations</div>
                <div className="flex flex-wrap gap-1.5">
                  {tender.bid_brief.requiredRegistrations.map(reg => (
                    <Chip key={reg} tone="accent">
                      {reg}
                    </Chip>
                  ))}
                </div>
              </div>
            )}

            {tender.bid_brief.requiredExperience && (
              <div>
                <div className="mb-0.5 text-xs font-semibold text-ink-muted">Experience / eligibility</div>
                <p className="text-body-sm text-ink">{tender.bid_brief.requiredExperience}</p>
              </div>
            )}

            {tender.bid_brief.deliverablesSummary?.length > 0 && (
              <div>
                <div className="mb-1 text-xs font-semibold text-ink-muted">Key deliverables</div>
                <ul className="list-disc space-y-1 pl-4 text-body-sm text-ink">
                  {tender.bid_brief.deliverablesSummary.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </details>
      )}
    </div>
  );
}
