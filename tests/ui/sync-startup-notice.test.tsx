import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SyncStartupNotice, otherPcWarning } from '../../src/client/components/app/SyncStartupNotice.js';

const answer = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
const note = (seenAt: string) => ({ hostname: 'HOME-PC', openedAt: '2020-01-01T08:00:00.000Z', seenAt });

describe('Start-up warnings about the other PC (UP-9)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('words the warning from when the other PC was last seen', () => {
    expect(otherPcWarning(note(new Date(Date.now() - 4 * 60_000).toISOString()))).toMatch(
      /is also open on HOME-PC \(last seen .*ago\)\. Close it there, then pull its changes here before you work\./
    );
    expect(otherPcWarning(note(new Date(Date.now() - 3 * 3_600_000).toISOString()))).toMatch(
      /^Tender Tracker was open on HOME-PC, last seen /
    );
  });

  it('asks again on window focus, so the other PC closing and pushing shows up', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        answer({ updateAvailable: false, remoteManifest: null, otherPcOpen: note(new Date().toISOString()) })
      )
      .mockResolvedValue(
        answer({
          updateAvailable: true,
          remoteManifest: { hostname: 'HOME-PC', tenderCount: 12, publishedAt: '2020-01-01T09:00:00.000Z' },
          otherPcOpen: null
        })
      );
    vi.stubGlobal('fetch', fetch);
    const onReview = vi.fn();
    const user = userEvent.setup();
    render(<SyncStartupNotice onReview={onReview} />);
    expect(await screen.findByText(/also open on HOME-PC/)).toBeInTheDocument();

    window.dispatchEvent(new Event('focus'));
    expect(await screen.findByText(/Pull it\s+before you work/)).toBeInTheDocument();
    expect(screen.queryByText(/also open on/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Review & Pull' }));
    expect(onReview).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Newer OneDrive snapshot/)).not.toBeInTheDocument();
  });

  it('shows nothing when there is nothing to say', async () => {
    const fetch = vi.fn(async () => answer({ updateAvailable: false, remoteManifest: null, otherPcOpen: null }));
    vi.stubGlobal('fetch', fetch);
    const { container } = render(<SyncStartupNotice onReview={() => {}} />);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });
});
