import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { KeywordsTab } from '../../src/client/components/sources/KeywordsTab.js';
import { useSourceActions } from '../../src/client/components/app/useSourceActions.js';
import type { KeywordChangePreview } from '../../src/shared/keywordChangeTypes.js';
import type { DomainTrack } from '../../src/shared/types.js';

const tracks: DomainTrack[] = [
  { id: 't1', name: 'Solar', positive_keywords: ['solar'], negative_keywords: [], is_active: 1 }
];
const moving: KeywordChangePreview = {
  leaving: {
    count: 2,
    items: [
      { id: 'a', title: 'Solar street lights', organization: 'TMA', portal_name: null, closing_date: null },
      { id: 'b', title: 'Solar home kits', organization: null, portal_name: null, closing_date: null }
    ]
  },
  returning: { count: 0, items: [] },
  keptEngaged: 1
};
const still: KeywordChangePreview = {
  leaving: { count: 0, items: [] },
  returning: { count: 0, items: [] },
  keptEngaged: 0
};

afterEach(() => vi.unstubAllGlobals());

describe('Keyword change preview, confirm and undo (MATCH-8)', () => {
  it('asks before a save that moves tenders and saves only on confirm', async () => {
    const user = userEvent.setup();
    const onSaveTrack = vi.fn();
    const onPreviewTrackChange = vi.fn().mockResolvedValue(moving);
    render(
      <KeywordsTab
        tracks={tracks}
        onSaveTrack={onSaveTrack}
        onDeleteTrack={vi.fn()}
        onPreviewTrackChange={onPreviewTrackChange}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Edit Solar' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Save these keyword changes?')).toBeInTheDocument();
    expect(screen.getByText('Leaving the Inbox for Filtered out (2)')).toBeInTheDocument();
    expect(screen.getByText('Solar street lights')).toBeInTheDocument();
    expect(onSaveTrack).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(onSaveTrack).toHaveBeenCalledTimes(1));
    expect(onPreviewTrackChange).toHaveBeenCalledWith([{ type: 'save', track: expect.objectContaining({ id: 't1' }) }]);
  });

  it('saves straight away when nothing moves', async () => {
    const user = userEvent.setup();
    const onSaveTrack = vi.fn();
    render(
      <KeywordsTab
        tracks={tracks}
        onSaveTrack={onSaveTrack}
        onDeleteTrack={vi.fn()}
        onPreviewTrackChange={vi.fn().mockResolvedValue(still)}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Edit Solar' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSaveTrack).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Save these keyword changes?')).toBeNull();
  });

  it('lists the tenders a delete would move', async () => {
    const user = userEvent.setup();
    render(
      <KeywordsTab
        tracks={tracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onPreviewTrackChange={vi.fn().mockResolvedValue(moving)}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Delete Solar' }));
    expect(await screen.findByText('Solar home kits')).toBeInTheDocument();
    expect(screen.getByText(/1 tender you opened/)).toBeInTheDocument();
  });

  it('loads recent changes only when opened and undoes one', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        items: [
          {
            id: 'c1',
            changed_at: '2026-12-05T08:00:00Z',
            source: 'operator',
            summary: 'Edited Solar',
            changes: [],
            hidden_count: 2,
            returned_count: 0,
            undone_at: null,
            canUndo: true
          }
        ]
      })
    });
    vi.stubGlobal('fetch', fetchMock);
    const onUndo = vi.fn().mockResolvedValue(undefined);
    render(<KeywordsTab tracks={tracks} onSaveTrack={vi.fn()} onDeleteTrack={vi.fn()} onUndoKeywordChange={onUndo} />);
    expect(fetchMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Recent changes' }));
    expect(await screen.findByText('Edited Solar')).toBeInTheDocument();
    expect(screen.getByText(/2 moved to Filtered out/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(onUndo).toHaveBeenCalledWith('c1'));
  });

  it('offers Undo on the toast after a save', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, changeId: 'c9', ids: ['t1'], hidden: 3, returned: 0 })
    });
    vi.stubGlobal('fetch', fetchMock);
    const toast = { notify: vi.fn(), success: vi.fn(), info: vi.fn(), error: vi.fn(), dismiss: vi.fn() };
    const noop = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useSourceActions({
        tracks,
        selectedTrack: 'All',
        setSelectedTrack: vi.fn(),
        fetchTenders: noop,
        fetchTracks: noop,
        fetchPortals: noop,
        fetchKpis: noop,
        fetchCorrigenda: noop,
        toast
      })
    );
    await result.current.saveTrack({ id: 't1', name: 'Solar', positive_keywords: ['solar'], negative_keywords: [] });
    const [title, description, opts] = toast.success.mock.calls[0];
    expect(title).toBe('Domain updated');
    expect(description).toBe('3 moved to Filtered out');
    expect(opts.action.label).toBe('Undo');
    opts.action.onClick();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/tracks/history/c9/undo', { method: 'POST' }));
  });
});

describe('Keyword group rules on the Keywords page (MATCH-9)', () => {
  it('saves starred, together-with and buyer lists and the common ignore switch', async () => {
    const user = userEvent.setup();
    const onSaveTrack = vi.fn();
    render(<KeywordsTab tracks={tracks} onSaveTrack={onSaveTrack} onDeleteTrack={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Edit Solar' }));
    await user.type(screen.getByLabelText('Always keep (starred words)'), 'solarization{Enter}');
    await user.type(screen.getByLabelText('Only together with'), 'school');
    await user.type(screen.getByLabelText('Buyers'), 'SEF{Enter}');
    await user.click(screen.getByLabelText('Also use the common ignore list'));
    expect(screen.getByText(/also matches solarisation/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(onSaveTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          always_keep_keywords: ['solarization'],
          required_keywords: ['school'],
          buyer_keywords: ['SEF'],
          use_common_ignore: 1
        })
      )
    );
    expect(onSaveTrack.mock.calls[0][0]).not.toHaveProperty('is_active');
  });

  it('switches a group off through the preview, keeping its words', async () => {
    const user = userEvent.setup();
    const onSaveTrack = vi.fn();
    render(
      <KeywordsTab
        tracks={tracks}
        onSaveTrack={onSaveTrack}
        onDeleteTrack={vi.fn()}
        onPreviewTrackChange={vi.fn().mockResolvedValue(moving)}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Switch off Solar' }));
    await user.click(await screen.findByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(onSaveTrack).toHaveBeenCalledWith(
        expect.objectContaining({ id: 't1', positive_keywords: ['solar'], is_active: 0 })
      )
    );
  });

  it('edits the common ignore list and saves it as one change', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ words: ['furniture'] }) }));
    const onApply = vi.fn().mockResolvedValue(undefined);
    render(
      <KeywordsTab
        tracks={tracks}
        onSaveTrack={vi.fn()}
        onDeleteTrack={vi.fn()}
        onPreviewTrackChange={vi.fn().mockResolvedValue(still)}
        onApplyKeywordChanges={onApply}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Common ignore list' }));
    await user.type(await screen.findByLabelText('Ignore in every group that uses this list'), 'stationery');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(onApply).toHaveBeenCalledWith([{ type: 'common_ignore', words: ['furniture', 'stationery'] }])
    );
  });
});

describe('Keyword health warnings (MATCH-11)', () => {
  it('shows quiet groups, flooding words and filtered tenders that had a wanted word', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          quietGroups: ['Solar'],
          dominantWords: [{ word: 'maintenance', count: 143 }],
          unreviewedInbox: 200,
          filteredHadWantedWord: 3,
          worthALook: 0
        })
      })
    );
    render(<KeywordsTab tracks={tracks} onSaveTrack={vi.fn()} onDeleteTrack={vi.fn()} showHealth />);
    expect(await screen.findByText(/"Solar" has not matched a new tender in 14 days/)).toBeInTheDocument();
    expect(screen.getByText(/"maintenance" alone brings in 143 of the 200/)).toBeInTheDocument();
    expect(screen.getByText(/3 filtered-out tenders had a wanted word/)).toBeInTheDocument();
  });
});
