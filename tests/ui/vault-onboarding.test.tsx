import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { VaultReadinessSection } from '../../src/client/components/sources/vault/VaultReadinessSection';
import type { VaultImportController } from '../../src/client/components/sources/vault/useVaultImport';
import type {
  VaultImportJobState,
  VaultImportPreview,
  VaultReadinessReport
} from '../../src/shared/vaultOnboardingTypes';

const readiness: VaultReadinessReport = {
  scorePct: 40,
  readyCount: 2,
  totalPillars: 5,
  defaultFolder: 'C:\\OneDrive\\DNK Work\\Firm Vault',
  pillars: [
    { id: 'company_profile', label: 'Company profile', status: 'ready', detail: 'Complete', missingItems: [] },
    {
      id: 'statutory_registrations',
      label: 'Statutory registrations & expiry dates',
      status: 'expired',
      detail: '1 certificate expired',
      missingItems: ['Renew PEC']
    },
    {
      id: 'audited_financials',
      label: 'Audited financials & annual turnover',
      status: 'incomplete',
      detail: 'Missing financials PDF',
      missingItems: ['Audited financials']
    },
    { id: 'past_projects', label: 'Past project credentials', status: 'ready', detail: '2 verified', missingItems: [] },
    {
      id: 'key_personnel',
      label: 'Key personnel CVs',
      status: 'incomplete',
      detail: 'Upload CVs',
      missingItems: ['CV']
    }
  ]
};

const idleJob: VaultImportJobState = {
  status: 'idle',
  folderPath: null,
  companyId: null,
  total: 0,
  processed: 0,
  importedFiles: 0,
  extractedCards: 0,
  failedFiles: 0,
  startedAt: null,
  finishedAt: null,
  error: null,
  result: null
};

const preview: VaultImportPreview = {
  folderPath: 'C:\\OneDrive\\DNK Work\\Firm Vault',
  companyId: 'comp-1',
  supportedFiles: 70,
  alreadyImported: 10,
  unreadable: 0,
  newFiles: 60,
  willImport: 50,
  remainingAfterRun: 10,
  perRunCap: 50,
  totalMegabytes: 120.5,
  estimatedAiCalls: 50,
  estimatedCostUsd: 0.75,
  aiConnected: true
};

function controller(overrides: Partial<VaultImportController> = {}): VaultImportController {
  return {
    job: idleJob,
    preview: null,
    busy: null,
    error: null,
    running: false,
    checkFolder: vi.fn().mockResolvedValue(undefined),
    start: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(undefined),
    dismissPreview: vi.fn(),
    ...overrides
  };
}

describe('Firm Vault readiness meter and background folder import UI', () => {
  it('renders the 5-pillar meter and checks the folder before importing', async () => {
    const user = userEvent.setup();
    const vaultImport = controller();
    render(<VaultReadinessSection readiness={readiness} selectedCompanyId="comp-1" vaultImport={vaultImport} />);

    expect(screen.getByTestId('vault-readiness-panel')).toBeInTheDocument();
    expect(screen.getByText('2/5 pillars ready')).toBeInTheDocument();
    expect(screen.getByText('1 certificate expired')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Import from Folder' }));
    expect(vaultImport.checkFolder).toHaveBeenCalledWith('C:\\OneDrive\\DNK Work\\Firm Vault', 'comp-1');
    expect(vaultImport.start).not.toHaveBeenCalled();
  });

  it('shows the file count, per-run limit and AI cost estimate before Start import', async () => {
    const user = userEvent.setup();
    const vaultImport = controller({ preview });
    render(<VaultReadinessSection readiness={readiness} selectedCompanyId="comp-1" vaultImport={vaultImport} />);

    const box = screen.getByTestId('vault-import-preview');
    expect(box).toHaveTextContent('Found 70 supported file(s): 60 new, 10 already in the Vault');
    expect(box).toHaveTextContent('first 50 new file(s)');
    expect(box).toHaveTextContent('10 more wait for the next run');
    expect(box).toHaveTextContent('about 50 AI call(s), roughly $0.75');

    await user.click(screen.getByRole('button', { name: 'Start import' }));
    expect(vaultImport.start).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Not now' }));
    expect(vaultImport.dismissPreview).toHaveBeenCalled();
  });

  it('shows progress with a Cancel button while the import runs, and the summary afterwards', async () => {
    const user = userEvent.setup();
    const running = controller({
      running: true,
      job: { ...idleJob, status: 'running', total: 40, processed: 12, extractedCards: 9 }
    });
    const { rerender } = render(
      <VaultReadinessSection readiness={readiness} selectedCompanyId="comp-1" vaultImport={running} />
    );
    expect(screen.getByTestId('vault-import-progress')).toHaveTextContent('Importing 12 of 40 file(s)');
    expect(screen.getByRole('button', { name: 'Import from Folder' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Cancel import' }));
    expect(running.cancel).toHaveBeenCalled();

    const finished = controller({
      job: {
        ...idleJob,
        status: 'cancelled',
        result: {
          folderPath: 'C:\\OneDrive\\DNK Work\\Firm Vault',
          companyId: 'comp-1',
          scannedFiles: 4,
          importedFiles: 3,
          skippedExisting: 1,
          failedFiles: [],
          extractedCards: 5,
          skippedDuplicates: 0,
          duplicateGroupsFound: 1,
          remainingFiles: 2,
          cancelled: true
        }
      }
    });
    rerender(<VaultReadinessSection readiness={readiness} selectedCompanyId="comp-1" vaultImport={finished} />);
    expect(screen.getByTestId('vault-bulk-import-summary')).toHaveTextContent(
      'Cancelled. Scanned 4 file(s): imported 3, skipped 1 existing, extracted 5 card(s)'
    );
    expect(screen.getByTestId('vault-bulk-import-summary')).toHaveTextContent('2 file(s) left for another run');
  });

  it('says when no AI is connected and shows an error from the folder check', () => {
    render(
      <VaultReadinessSection
        readiness={readiness}
        selectedCompanyId="comp-1"
        vaultImport={controller({
          preview: { ...preview, aiConnected: false, estimatedAiCalls: 0, estimatedCostUsd: 0 },
          error: 'OneDrive was not found on this PC.'
        })}
      />
    );
    expect(screen.getByTestId('vault-import-preview')).toHaveTextContent('No AI is connected');
    expect(screen.getByRole('alert')).toHaveTextContent('OneDrive was not found on this PC.');
  });
});
