import React from 'react';
import { ShieldCheck } from 'lucide-react';
import { Tender, CachedDossier } from '../../../shared/types';
import { DROP_REASON_PRESETS, PASS_REASON_PRESETS } from '../../../shared/triageTypes';
import type { BidFolderStatus } from '../../../shared/bidFolderTypes';
import { apiJson } from '../../utils/apiClient';
import { FIELD_INPUT_CLASS } from '../../ui';
import { asList, formatMegabytes } from '../../utils/format';

/** The parts inside the one tender confirm dialog (`TenderConfirmDialog.tsx`): what each action says and asks for. */

const DELETE_REASON_PRESETS = ['Duplicate record', 'Marked by mistake', 'Tender cancelled by agency'] as const;

const folderName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() || p;

/** The bid's OneDrive folder status while the dialog is open (null when there is none or the feature is off). */
export function useBidFolderStatus(tenderId: string, active: boolean): BidFolderStatus | null {
  const [status, setStatus] = React.useState<BidFolderStatus | null>(null);
  React.useEffect(() => {
    if (!active) return;
    let live = true;
    apiJson<BidFolderStatus>(`/api/tenders/${encodeURIComponent(tenderId)}/bid-folder`)
      .then(s => live && setStatus(s?.path ? s : null))
      .catch(() => live && setStatus(null));
    return () => {
      live = false;
    };
  }, [tenderId, active]);
  return active ? status : null;
}

export function TenderSummaryCard({ tender }: { tender: Tender }) {
  return (
    <div className="rounded-xl border border-line bg-surface-2 p-3">
      <div className="font-semibold text-ink line-clamp-2">{tender.title}</div>
      <div className="mt-1 flex items-center gap-2 text-ink-muted">
        <span>Ref: {tender.reference_no || 'N/A'}</span>
        <span>•</span>
        <span>{tender.portal_name}</span>
      </div>
    </div>
  );
}

interface ReasonChipsProps {
  label: string;
  options: readonly string[];
  selected: readonly string[];
  onPick: (option: string) => void;
}

/** One-tap reasons or choices, as pressed or unpressed buttons. */
export function ReasonChips({ label, options, selected, onPick }: ReasonChipsProps) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
      {options.map(option => {
        const active = selected.includes(option);
        return (
          <button
            key={option}
            type="button"
            aria-pressed={active}
            onClick={() => onPick(option)}
            className={`cursor-pointer rounded-full border px-2.5 py-1 text-xs font-medium transition ${
              active
                ? 'border-accent bg-accent-soft text-accent'
                : 'border-line bg-surface-2 text-ink-muted hover:border-ink-muted hover:text-ink'
            }`}
          >
            {option}
          </button>
        );
      })}
    </div>
  );
}

interface PassBodyProps {
  tender: Tender;
  isActiveBid: boolean;
  /** True for a tracked tender: one reason must be picked. */
  reasonNeeded: boolean;
  folder: BidFolderStatus | null;
  presets: string[];
  onTogglePreset: (preset: string) => void;
  note: string;
  onNote: (value: string) => void;
  onSubmit: () => void;
}

export function PassBody({
  tender,
  isActiveBid,
  reasonNeeded,
  folder,
  presets,
  onTogglePreset,
  note,
  onNote,
  onSubmit
}: PassBodyProps) {
  const dossiers = asList<CachedDossier>(tender.cached_dossiers);
  const hasNotes = Boolean(tender.status_notes && tender.status_notes.trim());
  return (
    <>
      <div className="space-y-2">
        <div className="text-xs font-semibold text-ink">
          {reasonNeeded ? 'Why are you dropping it? Pick one' : 'Reason for passing (optional)'}
        </div>
        <ReasonChips
          label="Quick pass reasons"
          options={reasonNeeded ? DROP_REASON_PRESETS : PASS_REASON_PRESETS}
          selected={presets}
          onPick={onTogglePreset}
        />
        <textarea
          rows={2}
          aria-label={reasonNeeded ? 'Note (optional)' : 'Reason for passing (optional)'}
          placeholder="Add a custom note (optional)…"
          value={note}
          maxLength={400}
          onChange={e => onNote(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              onSubmit();
            }
          }}
          className={FIELD_INPUT_CLASS}
        />
      </div>

      {isActiveBid && (
        <>
          <p>
            This tender has <strong className="font-semibold text-ink">{dossiers.length} cached file(s)</strong>
            {hasNotes ? ' and operator notes (preserved)' : ''}.
          </p>
          <p className="font-medium text-warn">
            Passing will archive this tender into the Passed list, slim its record, and delete its cached files after 2
            minutes. Operator notes and metadata are preserved.
          </p>
          {folder?.path && folder.sharedWith ? (
            <p data-testid="pass-onedrive-note">
              This listing is taken out of the OneDrive folder{' '}
              <strong className="font-semibold text-ink">{folderName(folder.path)}</strong>. The folder stays, because{' '}
              {folder.sharedWith === 1 ? '1 other listing' : `${folder.sharedWith} other listings`} of the same
              opportunity {folder.sharedWith === 1 ? 'uses' : 'use'} it.
            </p>
          ) : null}
          {folder?.path && !folder.sharedWith && (
            <p data-testid="pass-onedrive-note">
              Its OneDrive folder <strong className="font-semibold text-ink">{folderName(folder.path)}</strong>
              {folder.ownFiles
                ? `, including ${folder.ownFiles} file${folder.ownFiles === 1 ? '' : 's'} you added outside 01 Tender Documents,`
                : ''}{' '}
              moves to the Recycle Bin. Anyone you shared it with loses it too.
            </p>
          )}
        </>
      )}
    </>
  );
}

interface DeleteBodyProps {
  tender: Tender;
  isProtectedStage: boolean;
  isPreSubmissionTracked: boolean;
  reason: string;
  onReason: (value: string) => void;
  confirmText: string;
  onConfirmText: (value: string) => void;
}

export function DeleteBody({
  tender,
  isProtectedStage,
  isPreSubmissionTracked,
  reason,
  onReason,
  confirmText,
  onConfirmText
}: DeleteBodyProps) {
  const confirmInputId = React.useId();
  const reasonInputId = React.useId();
  const dossiers = asList<CachedDossier>(tender.cached_dossiers);
  const totalSizeMB = formatMegabytes(dossiers.reduce((acc, d) => acc + (d.sizeBytes || 0), 0));
  return (
    <>
      <p>
        This will permanently remove the tender from your database along with{' '}
        <strong className="font-semibold text-ink">
          {dossiers.length} document(s) ({totalSizeMB} MB)
        </strong>{' '}
        from disk.
      </p>

      {isProtectedStage && (
        <div
          data-testid="protected-bid-delete-guard"
          className="space-y-2.5 rounded-lg border border-danger/30 bg-danger-soft p-3 text-danger"
        >
          <p className="font-semibold">
            Protected bid ({tender.pipeline_status}): {tender.pipeline_status} bids cannot be moved to Passed and are
            kept as part of your permanent bid & win-rate history. Deleting permanently erases this bid along with its
            saved documents, proposal drafts, and submission snapshots from Tender Tracker, and logs your reason in{' '}
            <span className="font-mono">removed-tenders.log</span>. Any linked OneDrive folder stays untouched on disk.
          </p>
          <div className="space-y-1.5">
            <label htmlFor={reasonInputId} className="block font-semibold text-ink">
              Reason for deleting
            </label>
            <div className="flex flex-wrap gap-1.5">
              {DELETE_REASON_PRESETS.map(preset => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => onReason(preset)}
                  className={`cursor-pointer rounded-md border px-2 py-0.5 text-2xs font-medium transition-colors ${
                    reason === preset
                      ? 'border-danger bg-surface text-danger'
                      : 'border-line bg-surface text-ink-muted hover:border-ink-muted hover:text-ink'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
            <textarea
              id={reasonInputId}
              rows={2}
              maxLength={500}
              required
              value={reason}
              onChange={e => onReason(e.target.value)}
              placeholder="Why is this bid being deleted? (saved in the removal log)"
              className={`${FIELD_INPUT_CLASS} resize-y`}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={confirmInputId} className="block font-semibold text-ink">
              Type <span className="font-mono">DELETE</span> to confirm
            </label>
            <input
              id={confirmInputId}
              type="text"
              value={confirmText}
              onChange={e => onConfirmText(e.target.value)}
              placeholder="DELETE"
              autoComplete="off"
              className={FIELD_INPUT_CLASS}
            />
          </div>
        </div>
      )}

      {isPreSubmissionTracked && (
        <>
          <div className="space-y-2">
            <div className="text-xs font-semibold text-ink">Why are you dropping it? Pick one</div>
            <ReasonChips
              label="Reason for deleting"
              options={DROP_REASON_PRESETS}
              selected={[reason]}
              onPick={onReason}
            />
          </div>
          <p className="text-ink-muted">
            If this bid has a OneDrive folder, that folder will move to the Windows Recycle Bin.
          </p>
        </>
      )}

      <div className="rounded-lg bg-surface-2/60 p-2 text-2xs leading-relaxed text-ink-muted">
        <ShieldCheck aria-hidden="true" className="mr-1 inline h-3.5 w-3.5 align-[-3px]" />
        <strong>Scraper suppression guard:</strong> This tender will be recorded in your suppression list and will not
        be re-imported during future automated scans.
      </div>
    </>
  );
}
