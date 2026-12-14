import React from 'react';
import { AlertCircle } from 'lucide-react';
import { Tender, CachedDossier, isInboxTenderStatus } from '../../../shared/types';
import { PASS_REASON_PRESETS } from '../../../shared/triageTypes';
import type { BidFolderStatus } from '../../../shared/bidFolderTypes';
import { apiJson } from '../../utils/apiClient';
import { Button, Dialog, FIELD_INPUT_CLASS } from '../../ui';
import { asList } from '../../utils/format';
import { useResetOnChange } from '../../utils/hooks';
import { asErrorLike } from '../../../shared/errors.js';

const folderName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() || p;

/** The bid's OneDrive folder status while the dialog is open (null when there is none or the feature is off). */
function useBidFolderStatus(tenderId: string, active: boolean): BidFolderStatus | null {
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

interface PassConfirmModalProps {
  tender: Tender;
  isOpen: boolean;
  onClose: () => void;
  onConfirmPass: (tenderId: string, passReason?: string) => Promise<void> | void;
}

export function PassConfirmModal({ tender, isOpen, onClose, onConfirmPass }: PassConfirmModalProps) {
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [selectedPresets, setSelectedPresets] = React.useState<string[]>([]);
  const [customNote, setCustomNote] = React.useState('');

  useResetOnChange(`${isOpen}|${tender.id}`, () => {
    setErrorMsg(null);
    setSelectedPresets([]);
    setCustomNote('');
  });

  const isActiveBid = !isInboxTenderStatus(tender.pipeline_status);
  const folder = useBidFolderStatus(tender.id, isOpen && isActiveBid);
  const dossiers = asList<CachedDossier>(tender.cached_dossiers);
  const hasNotes = Boolean(tender.status_notes && tender.status_notes.trim());

  const togglePreset = (preset: string) => {
    setSelectedPresets(prev => (prev.includes(preset) ? prev.filter(p => p !== preset) : [...prev, preset]));
  };

  const buildPassReason = (): string | undefined => {
    const parts = [...selectedPresets];
    const trimmed = customNote.trim();
    if (trimmed) parts.push(trimmed);
    return parts.length > 0 ? parts.join(' — ') : undefined;
  };

  const handleConfirm = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setErrorMsg(null);
    try {
      const reason = buildPassReason();
      await (reason ? onConfirmPass(tender.id, reason) : onConfirmPass(tender.id));
      onClose();
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setErrorMsg(err?.message || 'Could not pass tender. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog
      open={isOpen}
      size="lg"
      onClose={() => {
        if (!isSubmitting) onClose();
      }}
      title={isActiveBid ? 'Pass this active bid?' : 'Pass this tender?'}
      subtitle={
        isActiveBid
          ? `Currently tracked in ${tender.pipeline_status}`
          : 'Add an optional reason so you remember why this was passed'
      }
      icon={
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-warn-soft text-warn">
          <AlertCircle className="h-5 w-5" />
        </div>
      }
      footer={
        <>
          <Button variant="secondary" autoFocus={isActiveBid} onClick={onClose} disabled={isSubmitting}>
            {isActiveBid ? 'Keep tracking' : 'Cancel'}
          </Button>
          <Button
            variant={isActiveBid ? 'danger' : 'primary'}
            autoFocus={!isActiveBid}
            onClick={handleConfirm}
            disabled={isSubmitting}
          >
            {isSubmitting ? 'Passing...' : isActiveBid ? 'Pass & Remove Files' : 'Pass tender'}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-xs text-ink-muted">
        <div className="rounded-xl border border-line bg-surface-2 p-3">
          <div className="font-semibold text-ink line-clamp-2">{tender.title}</div>
          <div className="mt-1 flex items-center gap-2 text-ink-muted">
            <span>Ref: {tender.reference_no || 'N/A'}</span>
            <span>•</span>
            <span>{tender.portal_name}</span>
          </div>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-semibold text-ink">Reason for passing (optional)</div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Quick pass reasons">
            {PASS_REASON_PRESETS.map(preset => {
              const active = selectedPresets.includes(preset);
              return (
                <button
                  key={preset}
                  type="button"
                  aria-pressed={active}
                  onClick={() => togglePreset(preset)}
                  className={`cursor-pointer rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                    active
                      ? 'border-accent bg-accent-soft text-accent'
                      : 'border-line bg-surface-2 text-ink-muted hover:border-ink-muted hover:text-ink'
                  }`}
                >
                  {preset}
                </button>
              );
            })}
          </div>
          <textarea
            rows={2}
            aria-label="Reason for passing (optional)"
            placeholder="Add a custom note (optional)…"
            value={customNote}
            maxLength={400}
            onChange={e => setCustomNote(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleConfirm();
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
              Passing will archive this tender into the Passed list, slim its record, and delete its cached files after
              2 minutes. Operator notes and metadata are preserved.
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

        {errorMsg && (
          <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-danger">
            {errorMsg}
          </div>
        )}
      </div>
    </Dialog>
  );
}
