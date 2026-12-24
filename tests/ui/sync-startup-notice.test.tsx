import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SyncStartupNotice } from '../../src/client/components/app/SyncStartupNotice.js';

const reply = (body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } }));

describe('Start-up warnings about the other PC (UP-9)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('warns that the other PC has the app open and offers the newer snapshot', async () => {
    vi.stubGlobal(
      'fetch',
      reply({
        updateAvailable: true,
        remoteManifest: { hostname: 'HOME-PC', tenderCount: 12 },
        otherPcOpen: { hostname: 'HOME-PC', openedAt: '2020-01-01T08:00:00.000Z', seenAt: '2020-01-01T08:00:00.000Z' }
      })
    );
    const onReview = vi.fn();
    const user = userEvent.setup();
    render(<SyncStartupNotice onReview={onReview} />);
    expect(await screen.findByText(/also open on/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Review & Pull' }));
    expect(onReview).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Newer OneDrive snapshot/)).not.toBeInTheDocument();
  });

  it('shows nothing when there is nothing to say', async () => {
    const fetch = reply({ updateAvailable: false, remoteManifest: null, otherPcOpen: null });
    vi.stubGlobal('fetch', fetch);
    const { container } = render(<SyncStartupNotice onReview={() => {}} />);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });
});
