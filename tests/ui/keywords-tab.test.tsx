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
  it('splits, trims and de-duplicates words exactly like the old textarea', () => {
    expect(splitWords(' solar , pv\n inverter,, ')).toEqual(['solar', 'pv', 'inverter']);
    expect(addWords(['a'], ['a', 'b'])).toEqual(['a', 'b']);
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
        id: 't2',
        name: 'Roads',
        positive_keywords: ['asphalt', 'bridge', 'culvert'],
        negative_keywords: ['cleaning', 'catering']
      })
    );
  });

  it('saves an unchanged domain with exactly the stored lists', async () => {
    const user = userEvent.setup();
    const onSaveTrack = vi.fn().mockResolvedValue(undefined);
    render(<KeywordsTab tracks={tracks} onSaveTrack={onSaveTrack} onDeleteTrack={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Edit Solar' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Edit domain' })).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(onSaveTrack).toHaveBeenCalledWith({
        id: 't1',
        name: 'Solar',
        positive_keywords: many,
        negative_keywords: ['cleaning']
      })
    );
  });
});
