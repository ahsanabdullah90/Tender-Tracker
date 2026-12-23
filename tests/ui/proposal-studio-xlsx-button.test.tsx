// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ProposalDraftsList } from '../../src/client/components/inbox/ProposalStudioPanels';
import type { ProposalDraft, Tender } from '../../src/shared/types';

const tender = { id: 't1', pipeline_status: 'Planned' } as unknown as Tender;

function makeDraft(extra: Partial<ProposalDraft>): ProposalDraft {
  return {
    id: 'd9',
    tender_id: 't1',
    pack_type: 'pack4_financial',
    title: 'Financial Proposal',
    version: 1,
    status: 'draft',
    content_markdown: '# x',
    outline_approved: 1,
    docx_path: null,
    xlsx_path: null,
    is_stale: 0,
    created_at: '2026-12-23 00:00:00',
    updated_at: '2026-12-23 00:00:00',
    ...extra
  } as ProposalDraft;
}

function renderList(draft: ProposalDraft, withOneDrive = true) {
  render(
    <ProposalDraftsList
      drafts={[draft]}
      tender={tender}
      busyPack={null}
      promoteCardType="methodology_block"
      onPromoteCardTypeChange={() => undefined}
      onApproveOutline={() => undefined}
      onCreateWorkingCopy={() => undefined}
      onExportOneDrive={withOneDrive ? vi.fn() : undefined}
      onPromote={() => undefined}
      onDraftDeleted={() => undefined}
    />
  );
}

describe('P4-4: .xlsx draft export button', () => {
  it('shows the A4 .xlsx download link for a draft that has only an .xlsx file', () => {
    renderList(makeDraft({ xlsx_path: 'C:/data/proposals/t1/financial.xlsx' }));
    const link = screen.getByRole('link', { name: /A4 \.xlsx/ });
    expect(link.getAttribute('href')).toBe('/api/proposals/drafts/d9/download?kind=xlsx');
    expect(screen.queryByRole('link', { name: /^\.docx$/ })).toBeNull();
  });

  it('offers Save Pack to OneDrive Folder for an .xlsx-only draft', () => {
    renderList(makeDraft({ xlsx_path: 'C:/data/proposals/t1/financial.xlsx' }));
    expect(screen.getByRole('button', { name: /Save Pack to OneDrive Folder/ })).toBeTruthy();
  });

  it('shows no .xlsx link when the draft has no .xlsx file', () => {
    renderList(makeDraft({ docx_path: 'C:/data/proposals/t1/technical.docx' }));
    expect(screen.queryByRole('link', { name: /A4 \.xlsx/ })).toBeNull();
    expect(screen.getByRole('link', { name: /\.docx/ })).toBeTruthy();
  });
});
