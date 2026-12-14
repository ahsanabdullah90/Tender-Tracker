import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { VaultReadinessSection } from '../../src/client/components/sources/vault/VaultReadinessSection';
import type { VaultReadinessReport } from '../../src/shared/vaultOnboardingTypes';

describe('Phase 1A VaultReadinessSection UI', () => {
  it('renders 5-pillar readiness meter and runs OneDrive folder import', async () => {
    const user = userEvent.setup();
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
        {
          id: 'past_projects',
          label: 'Past project credentials',
          status: 'ready',
          detail: '2 verified',
          missingItems: []
        },
        {
          id: 'key_personnel',
          label: 'Key personnel CVs',
          status: 'incomplete',
          detail: 'Upload CVs',
          missingItems: ['CV']
        }
      ]
    };

    const onImportFolder = vi.fn().mockResolvedValue({
      folderPath: 'C:\\OneDrive\\DNK Work\\Firm Vault',
      companyId: 'comp-1',
      scannedFiles: 4,
      importedFiles: 3,
      skippedExisting: 1,
      failedFiles: [],
      extractedCards: 5,
      skippedDuplicates: 0,
      duplicateGroupsFound: 1
    });

    render(
      <VaultReadinessSection
        readiness={readiness}
        selectedCompanyId="comp-1"
        importing={false}
        onImportFolder={onImportFolder}
      />
    );

    expect(screen.getByTestId('vault-readiness-panel')).toBeInTheDocument();
    expect(screen.getByText('2/5 pillars ready')).toBeInTheDocument();
    expect(screen.getByText('1 certificate expired')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Import from Folder' }));
    expect(onImportFolder).toHaveBeenCalledWith('C:\\OneDrive\\DNK Work\\Firm Vault', 'comp-1');
    expect(await screen.findByTestId('vault-bulk-import-summary')).toHaveTextContent(
      'Scanned 4 file(s): imported 3, skipped 1 existing, extracted 5 card(s)'
    );
  });
});
