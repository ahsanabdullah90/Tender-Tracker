import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { KeywordsTab, KEYWORD_PREVIEW_COUNT } from '../../src/client/components/sources/KeywordsTab.js';
import { TokenInput, addWords, splitWords, withDraft } from '../../src/client/components/sources/TokenInput.js';
import type { DomainTrack } from '../../src/shared/types.js';

function Harness({ initial = [] as string[], onValues = (_v: string[]) => {} }) {
  const [values, setValues] = useState(initial);
  const [draft, setDraft] = useState('');
  return (
    <TokenInput
      label="Words to look for"
      values={values}
      onChange={v => {
        setValues(v);
        onValues(v);
      }}
      draft={draft}
      onDraftChange={setDraft}
    />
  );
}

describe('TokenInput (3.5)', () => {
  it('splits, trims and de-duplicates words case-insensitively with collapsed whitespace', () => {
    expect(splitWords(' solar   panels , pv\n inverter,, ')).toEqual(['solar panels', 'pv', 'inverter']);
    expect(addWords(['Solar'], ['solar', 'a', 'A', 'b'])).toEqual(['Solar', 'a', 'b']);
    expect(withDraft(['a'], ' b, c ')).toEqual(['a', 'b', 'c']);
  });

  it('adds a word on Enter and on comma, removes with × and Backspace', async () => {
    const user = userEvent.setup();
    const onValues = vi.fn();
    render(<Harness onValues={onValues} />);
    const input = screen.getByLabelText('Words to look for');
    await user.type(input, 'solar{Enter}');
    await user.type(input, 'wind,');
    expect(screen.getByRole('list', { name: 'Words to look for: 2 words' })).toBeInTheDocument();
    expect(onValues).toHaveBeenLastCalledWith(['solar', 'wind']);
    await user.click(screen.getByRole('button', { name: 'Remove solar' }));
    expect(onValues).toHaveBeenLastCalledWith(['wind']);
    await user.type(input, '{Backspace}');
    expect(onValues).toHaveBeenLastCalledWith([]);
  });

  it('adds every word from a pasted comma list', () => {
    const onValues = vi.fn();
    render(<Harness initial={['grid']} onValues={onValues} />);
    fireEvent.paste(screen.getByLabelText('Words to look for'), {
      clipboardData: { getData: () => 'meter, cable\ntransformer' }
    });
    expect(onValues).toHaveBeenLastCalledWith(['grid', 'meter', 'cable', 'transformer']);
  });
});

/** What the group dialog saves for a group with no extra rule lists (MATCH-9). */
const NO_RULES = { always_keep_keywords: [], required_keywords: [], buyer_keywords: [], use_common_ignore: 0 };

describe('Keywords page (3.5)', () => {
  const many = Array.from({ length: 20 }, (_, i) => `word${i + 1}`);
  const tracks: DomainTrack[] = [
    { id: 't1', name: 'Solar', positive_keywords: many, negative_keywords: ['cleaning'], is_active: 1 },
    { id: 't2', name: 'Roads', positive_keywords: ['asphalt', 'bridge'], negative_keywords: [], is_active: 1 }
  ];

  it(`shows the first ${KEYWORD_PREVIEW_COUNT} words with Show all (N)`, async () => {
    const user = userEvent.setup();
    render(<KeywordsTab tracks={tracks} onSaveTrack={vi.fn()} onDeleteTrack={vi.fn()} />);
    expect(screen.getByText('word12')).toBeInTheDocument();
    expect(screen.queryByText('word13')).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Show all (21)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(screen.getByText('word20')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show fewer' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('searches across domain names and words', async () => {
    const user = userEvent.setup();
    render(<KeywordsTab tracks={tracks} onSaveTrack={vi.fn()} onDeleteTrack={vi.fn()} />);
    const search = screen.getByRole('searchbox', { name: 'Search domains and words' });
    await user.type(search, 'bridge');
    expect(screen.getByText('Roads')).toBeInTheDocument();
    expect(screen.queryByText('Solar')).toBeNull();
    await user.clear(search);
    await user.type(search, 'word17');
    expect(screen.getByText('word17')).toBeInTheDocument();
    expect(screen.queryByText('Roads')).toBeNull();
    await user.clear(search);
    await user.type(search, 'nothing-here');
    expect(screen.getByText('No domains or words match your search')).toBeInTheDocument();
  });

  it('saves edited lists in the same array format, including a word still being typed', async () => {
    const user = userEvent.setup();
    const onSaveTrack = vi.fn().mockResolvedValue(undefined);
    render(<KeywordsTab tracks={tracks} onSaveTrack={onSaveTrack} onDeleteTrack={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Edit Roads' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit domain' });
    await user.type(within(dialog).getByLabelText('Ignore list'), 'cleaning, catering{Enter}');
    await user.type(within(dialog).getByLabelText('Words to look for'), ' culvert ');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(onSaveTrack).toHaveBeenCalledWith({
        ...NO_RULES,
        id: 't2',
        name: 'Roads',
        positive_keywords: ['asphalt', 'bridge', 'culvert'],
        negative_keywords: ['cleaning', 'catering']
      })
    );
  });

  it('adds an AI-suggested word with one click and shows local match counts', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        status: 'ok',
        cached: false,
        model: 'Gemini Flash-Lite',
        usage: { used: 1, limit: 30 },
        suggestions: [
          { word: 'culvert', reason: 'small road bridge', matches: 3 },
          { word: 'carriageway', reason: 'road surface', matches: 0 },
          { word: 'asphalt', reason: 'already listed', matches: 9 }
        ]
      })
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const onSaveTrack = vi.fn().mockResolvedValue(undefined);
      render(<KeywordsTab tracks={tracks} onSaveTrack={onSaveTrack} onDeleteTrack={vi.fn()} />);
      await user.click(screen.getByRole('button', { name: 'Edit Roads' }));
      const dialog = screen.getByRole('dialog', { name: 'Edit domain' });
      await user.click(within(dialog).getByRole('button', { name: 'Suggest words' }));

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('/api/tracks/suggest');
      expect(JSON.parse(init.body)).toEqual({
        mode: 'words',
        name: 'Roads',
        positive_keywords: ['asphalt', 'bridge'],
        negative_keywords: [],
        track_id: 't2'
      });

      expect(await within(dialog).findByRole('button', { name: 'Add carriageway (no current tenders)' })).toBeVisible();
      expect(within(dialog).queryByRole('button', { name: /Add asphalt/ })).toBeNull();
      await user.click(within(dialog).getByRole('button', { name: 'Add culvert (3 tenders)' }));
      expect(within(dialog).queryByRole('button', { name: /Add culvert/ })).toBeNull();
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(onSaveTrack).toHaveBeenCalledWith({
          ...NO_RULES,
          id: 't2',
          name: 'Roads',
          positive_keywords: ['asphalt', 'bridge', 'culvert'],
          negative_keywords: []
        })
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows the setup message when no Gemini key is saved, and offers ignore suggestions only for saved domains', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          success: true,
          status: 'no_key',
          message: 'Add a Gemini API key in Settings → AI to get suggestions.',
          suggestions: [],
          cached: false,
          model: null,
          usage: { used: 0, limit: 30 }
        })
      })
    );
    try {
      render(<KeywordsTab tracks={tracks} onSaveTrack={vi.fn()} onDeleteTrack={vi.fn()} />);
      await user.click(screen.getByRole('button', { name: 'Edit Solar' }));
      const dialog = screen.getByRole('dialog', { name: 'Edit domain' });
      expect(within(dialog).getByRole('button', { name: 'Suggest ignore words' })).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Suggest words' }));
      expect(await within(dialog).findByText(/Add a Gemini API key in Settings/)).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

      await user.click(screen.getByRole('button', { name: /Add domain/ }));
      const addDialog = screen.getByRole('dialog', { name: 'Add domain' });
      expect(within(addDialog).getByRole('button', { name: 'Suggest words' })).toBeDisabled();
      expect(within(addDialog).queryByRole('button', { name: 'Suggest ignore words' })).toBeNull();
      expect(within(addDialog).queryByRole('button', { name: 'Catch missed tenders' })).toBeNull();
      expect(within(addDialog).getByLabelText('Start from a sentence')).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('catches missed tenders in Edit domain and adds clicked words to positive list', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        status: 'ok',
        cached: false,
        model: 'Gemini Flash-Lite',
        usage: { used: 1, limit: 30 },
        suggestions: [{ word: 'flyover', reason: 'overpass structure', matches: 2 }]
      })
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const onSaveTrack = vi.fn().mockResolvedValue(undefined);
      render(<KeywordsTab tracks={tracks} onSaveTrack={onSaveTrack} onDeleteTrack={vi.fn()} />);
      await user.click(screen.getByRole('button', { name: 'Edit Roads' }));
      const dialog = screen.getByRole('dialog', { name: 'Edit domain' });
      await user.click(within(dialog).getByRole('button', { name: 'Catch missed tenders' }));

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('/api/tracks/suggest');
      expect(JSON.parse(init.body)).toMatchObject({ mode: 'missed', name: 'Roads', track_id: 't2' });

      await user.click(await within(dialog).findByRole('button', { name: 'Add flyover (2 missed tenders)' }));
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(onSaveTrack).toHaveBeenCalledWith({
          ...NO_RULES,
          id: 't2',
          name: 'Roads',
          positive_keywords: ['asphalt', 'bridge', 'flyover'],
          negative_keywords: []
        })
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('starts a domain from a sentence in Add domain and saves approved name and keywords', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        status: 'ok',
        cached: false,
        model: 'Gemini Flash-Lite',
        usage: { used: 2, limit: 30 },
        suggestedName: 'School Solar',
        suggestions: [
          { word: 'photovoltaic', reason: 'solar term', matches: 4 },
          { word: 'battery bank', reason: 'storage', matches: 1 }
        ],
        ignoreSuggestions: [{ word: 'streetlight', reason: 'excluded', matches: 2 }]
      })
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const onSaveTrack = vi.fn().mockResolvedValue(undefined);
      render(<KeywordsTab tracks={tracks} onSaveTrack={onSaveTrack} onDeleteTrack={vi.fn()} />);
      await user.click(screen.getByRole('button', { name: /Add domain/ }));
      const dialog = screen.getByRole('dialog', { name: 'Add domain' });
      const starterInput = within(dialog).getByLabelText('Start from a sentence');
      await user.type(starterInput, 'Solar power for schools, excluding streetlights');
      await user.click(within(dialog).getByRole('button', { name: 'Draft domain' }));

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('/api/tracks/suggest');
      expect(JSON.parse(init.body)).toEqual({
        mode: 'starter',
        description: 'Solar power for schools, excluding streetlights',
        positive_keywords: [],
        negative_keywords: []
      });

      await user.click(await within(dialog).findByRole('button', { name: 'Add all suggested' }));
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(onSaveTrack).toHaveBeenCalledWith({
          ...NO_RULES,
          id: undefined,
          name: 'School Solar',
          positive_keywords: ['photovoltaic', 'battery bank'],
          negative_keywords: ['streetlight']
        })
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('saves an unchanged domain with exactly the stored lists', async () => {
    const user = userEvent.setup();
    const onSaveTrack = vi.fn().mockResolvedValue(undefined);
    render(<KeywordsTab tracks={tracks} onSaveTrack={onSaveTrack} onDeleteTrack={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Edit Solar' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Edit domain' })).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(onSaveTrack).toHaveBeenCalledWith({
        ...NO_RULES,
        id: 't1',
        name: 'Solar',
        positive_keywords: many,
        negative_keywords: ['cleaning']
      })
    );
  });

  it('blocks duplicate domain names inline and warns when a word is in both lists', async () => {
    const user = userEvent.setup();
    const onSaveTrack = vi.fn().mockResolvedValue(undefined);
    render(<KeywordsTab tracks={tracks} onSaveTrack={onSaveTrack} onDeleteTrack={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: /Add domain/ }));
    const dialog = screen.getByRole('dialog', { name: 'Add domain' });
    await user.type(within(dialog).getByLabelText('Domain name'), 'solar');
    await user.type(within(dialog).getByLabelText('Words to look for'), 'panel{Enter}');
    await user.type(within(dialog).getByLabelText('Ignore list'), 'panels{Enter}');
    expect(within(dialog).getByText(/In both lists \(Ignore takes priority\): panel/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('A domain named "Solar" already exists.');
    expect(onSaveTrack).not.toHaveBeenCalled();
  });
});
