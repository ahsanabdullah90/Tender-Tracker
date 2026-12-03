import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { DossierSection } from '../../src/client/components/inbox/DossierSection.js';

const docState = {
  kind: 'done',
  tone: 'ok',
  bannerTitle: 'Processed',
  bannerDetail: 'Files downloaded'
} as unknown as Parameters<typeof DossierSection>[0]['docState'];

function renderFiles(files: Parameters<typeof DossierSection>[0]['files']) {
  return render(
    <DossierSection
      tenderId="t-1"
      files={files}
      docState={docState}
      fetchingDocs={false}
      uploadingFile={false}
      onUploadFile={() => undefined}
    />
  );
}

describe('DossierSection saved documents rows', () => {
  it('keeps the name, type chip and buttons in separate, non-shrinking slots', () => {
    renderFiles([
      { label: 'Bidding document for district facilities', localPath: 'a.pdf', docType: 'BIDDING-DOCUMENT' }
    ]);
    const row = screen.getByTestId('dossier-file-row');
    expect(row.className).toContain('flex-wrap');
    const link = within(row).getByRole('link', { name: /Bidding document for district facilities/ });
    expect(link).toHaveAttribute('title', 'Bidding document for district facilities · BIDDING-DOCUMENT');
    expect(link.className).toContain('overflow-hidden');
    expect(within(link).getByText('BIDDING-DOCUMENT').className).toContain('truncate');
    const actions = within(row).getByRole('button', { name: 'Preview PDF' }).parentElement!;
    expect(actions.className).toContain('shrink-0');
    expect(within(actions).getByRole('link', { name: /Download/ })).toBeInTheDocument();
  });

  it('hides a type chip that only repeats the document name', () => {
    renderFiles([{ label: 'NOTICE', localPath: 'n.pdf', docType: 'notice' }]);
    const link = within(screen.getByTestId('dossier-file-row')).getByRole('link', { name: /NOTICE/ });
    expect(within(link).getAllByText(/notice/i)).toHaveLength(1);
  });
});
