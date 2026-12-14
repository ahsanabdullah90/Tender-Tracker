import { useEffect, useState } from 'react';
import { CheckCircle2, FolderInput, ShieldAlert, TriangleAlert } from 'lucide-react';
import type { VaultBulkImportResult, VaultReadinessReport } from '../../../../shared/vaultOnboardingTypes';
import { Button, Chip, FIELD_INPUT_CLASS, Panel } from '../../../ui';
import { SECTION_LABEL_CLASS } from '../../../ui/panels';
import { useResetOnChange } from '../../../utils/hooks';

interface VaultReadinessSectionProps {
  readiness: VaultReadinessReport | null;
  selectedCompanyId: string;
  importing: boolean;
  onImportFolder: (folderPath: string, companyId?: string) => Promise<VaultBulkImportResult | null>;
}

export function VaultReadinessSection({
  readiness,
  selectedCompanyId,
  importing,
  onImportFolder
}: VaultReadinessSectionProps) {
  const [folderPath, setFolderPath] = useState(readiness?.defaultFolder ?? '');
  const [lastResult, setLastResult] = useState<VaultBulkImportResult | null>(null);

  useResetOnChange(readiness?.defaultFolder ?? '', () => {
    if (!folderPath && readiness?.defaultFolder) {
      setFolderPath(readiness.defaultFolder);
    }
  });

  useEffect(() => {
    if (!folderPath && readiness?.defaultFolder) {
      // oxlint-disable-next-line react/set-state-in-effect -- seed default folder once readiness loads
      setFolderPath(readiness.defaultFolder);
    }
  }, [folderPath, readiness?.defaultFolder]);

  if (!readiness || !Array.isArray(readiness.pillars)) return null;

  const handleImport = async () => {
    const res = await onImportFolder(folderPath || readiness.defaultFolder, selectedCompanyId || undefined);
    if (res) setLastResult(res);
  };

  return (
    <Panel className="space-y-4 p-4" testId="vault-readiness-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className={SECTION_LABEL_CLASS}>Vault readiness & OneDrive bulk onboarding</h3>
          <p className="mt-0.5 text-xs text-ink-muted">
            {readiness.readyCount}/{readiness.totalPillars} pillars ready ({readiness.scorePct}%) for automated RFP
            eligibility checks and Proposal Studio.
          </p>
        </div>
        <Chip tone={readiness.readyCount === 5 ? 'ok' : readiness.readyCount >= 3 ? 'warn' : 'neutral'}>
          {readiness.readyCount}/5 pillars ready
        </Chip>
      </div>

      <div className="h-2 overflow-hidden rounded-full bg-chip" aria-hidden="true">
        <div
          className={`h-full rounded-full transition-all ${readiness.readyCount === 5 ? 'bg-ok' : 'bg-accent'}`}
          style={{ width: `${readiness.scorePct}%` }}
        />
      </div>

      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
        {readiness.pillars.map(pillar => {
          const Icon =
            pillar.status === 'ready' ? CheckCircle2 : pillar.status === 'expired' ? ShieldAlert : TriangleAlert;
          const toneClass =
            pillar.status === 'ready'
              ? 'border-ok/30 bg-ok-soft/40 text-ok'
              : pillar.status === 'expired'
                ? 'border-danger/30 bg-danger-soft/40 text-danger'
                : 'border-line bg-surface-2 text-ink-muted';
          return (
            <div key={pillar.id} className={`rounded-lg border p-2.5 text-xs ${toneClass}`}>
              <div className="flex items-center gap-1.5 font-semibold">
                <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate text-ink">{pillar.label}</span>
              </div>
              <p className="mt-1 text-2xs text-ink-muted">{pillar.detail}</p>
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <input
          type="text"
          aria-label="Firm Vault OneDrive or local folder path"
          value={folderPath}
          onChange={e => setFolderPath(e.target.value)}
          placeholder={readiness.defaultFolder}
          className={`${FIELD_INPUT_CLASS} h-9 min-w-[16rem] flex-1 font-mono text-xs`}
        />
        <Button size="sm" variant="secondary" disabled={importing} onClick={() => void handleImport()}>
          <FolderInput className="h-3.5 w-3.5" />
          {importing ? 'Importing folder…' : 'Import from Folder'}
        </Button>
      </div>

      {lastResult && (
        <p className="text-xs text-ink-muted" data-testid="vault-bulk-import-summary">
          Scanned {lastResult.scannedFiles} file(s): imported {lastResult.importedFiles}, skipped{' '}
          {lastResult.skippedExisting} existing, extracted {lastResult.extractedCards} card(s) to Review &amp; Confirm
          {lastResult.duplicateGroupsFound > 0
            ? ` (${lastResult.duplicateGroupsFound} duplicate group(s) flagged)`
            : ''}
          .
        </p>
      )}
    </Panel>
  );
}
