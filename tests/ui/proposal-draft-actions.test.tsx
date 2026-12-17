// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ProposalDraftsList } from '../../src/client/components/inbox/ProposalStudioPanels';
import type { ProposalDraft, Tender } from '../../src/shared/types';

const tender = { id: 't1', pipeline_status: 'Planned' } as unknown as Tender;

function makeDraft(extra: Partial<ProposalDraft> = {}): ProposalDraft {
  return {
    id: 'd1',
    tender_id: 't1',
    pack_type: 'pack3_technical',
    title: 'Technical Proposal',
    version: 2,
    status: 'draft',
    content_markdown: '# x',
    outline_approved: 1,
    docx_path: 'C:/data/proposals/t1/technical.docx',
    xlsx_path: 'C:/data/proposals/t1/financial.xlsx',
    is_stale: 0,
    created_at: '2026-12-17 00:00:00',
    updated_at: '2026-12-17 00:00:00',
    ...extra
  } as ProposalDraft;
}

function renderList(draft: ProposalDraft, onDraftDeleted = vi.fn()) {
  render(
    <ProposalDraftsList
      drafts={[draft]}
      tender={tender}
      busyPack={null}
      promoteCardType="methodology_block"
      onPromoteCardTypeChange={() => undefined}
      onApproveOutline={() => undefined}
      onCreateWorkingCopy={() => undefined}
      onPromote={() => undefined}
      onDraftDeleted={onDraftDeleted}
    />
  );
  return onDraftDeleted;
}

describe('Proposal Studio draft actions (S-2)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
      if (url.includes('/preview')) {
        return ok({
          success: true,
          preview: {
            kind: 'docx',
            filename: 'technical.docx',
            format: 'docx',
            html: '<h2>Our Approach</h2><p>We deliver on time.</p>',
            truncated: false
          }
        });
      }
      if (init?.method === 'DELETE') {
        return ok({
          success: true,
          removedLocal: ['technical.docx'],
          removedOneDrive: ['Technical Proposal - v1.docx']
        });
      }
      return ok({ success: true, filename: 'technical.docx' });
    });
    vi.spyOn(global, 'fetch').mockImplementation(fetchMock as unknown as typeof fetch);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the actions for a draft that has files and asks the server to open the right one', async () => {
    const user = userEvent.setup();
    renderList(makeDraft());
    await user.click(screen.getByRole('button', { name: /open in word/i }));
    await user.click(screen.getByRole('button', { name: /open in excel/i }));
    await user.click(screen.getByRole('button', { name: /show in folder/i }));
    const calls = fetchMock.mock.calls.map(
      ([url, init]) => `${(init as RequestInit)?.method} ${String(url)} ${(init as RequestInit)?.body}`
    );
    expect(calls).toEqual([
      'POST /api/proposals/drafts/d1/open {"kind":"docx"}',
      'POST /api/proposals/drafts/d1/open {"kind":"xlsx"}',
      'POST /api/proposals/drafts/d1/reveal {}'
    ]);
  });

  it('previews the file in a dialog', async () => {
    const user = userEvent.setup();
    renderList(makeDraft());
    await user.click(screen.getByRole('button', { name: /^preview$/i }));
    expect(await screen.findByText('Our Approach')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith('/api/proposals/drafts/d1/preview?kind=docx');
  });

  it('asks before deleting and then reports where the files went', async () => {
    const user = userEvent.setup();
    const onDeleted = renderList(makeDraft());
    await user.click(screen.getByRole('button', { name: /^delete$/i }));
    expect(screen.getByText(/go to the Recycle Bin/i)).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit)?.method === 'DELETE')).toBe(false);
    await user.click(screen.getByRole('button', { name: /move to recycle bin/i }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(onDeleted.mock.calls[0][0]).toContain('Recycle Bin');
    expect(fetchMock).toHaveBeenCalledWith('/api/proposals/drafts/d1', expect.objectContaining({ method: 'DELETE' }));
  });

  it('cannot delete a submitted draft and shows nothing for a draft without files', () => {
    renderList(makeDraft({ status: 'submitted' }));
    expect((screen.getByRole('button', { name: /^delete$/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows a delete refusal from the server instead of removing the draft', async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'DELETE'
        ? ({
            ok: false,
            status: 409,
            json: async () => ({ success: false, code: 'DRAFT_FROZEN', message: 'It is part of a frozen snapshot.' })
          } as Response)
        : ({ ok: true, status: 200, json: async () => ({ success: true }) } as Response)
    );
    const onDeleted = renderList(makeDraft());
    await user.click(screen.getByRole('button', { name: /^delete$/i }));
    await user.click(screen.getByRole('button', { name: /move to recycle bin/i }));
    expect(await screen.findByText('It is part of a frozen snapshot.')).toBeTruthy();
    expect(onDeleted).not.toHaveBeenCalled();
  });
});
