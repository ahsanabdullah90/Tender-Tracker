import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HitlBanner, NotificationCentre, describeAmendment } from '../../src/client/components/NotificationCentre.js';
import type { CorrigendumLog, PortalHealth } from '../../src/shared/types.js';

function portal(id: string, overrides: Partial<PortalHealth> = {}): PortalHealth {
  return {
    portal_id: id,
    portal_name: `Portal ${id}`,
    category: 'Regulatory',
    tier: 'http',
    base_url: 'https://example.invalid',
    tenders_url: 'https://example.invalid/t',
    status: 'online',
    last_scan_at: null,
    last_items_found: 0,
    consecutive_zero_yields: 0,
    last_error_message: null,
    ...overrides
  };
}

const corrigenda: CorrigendumLog[] = [
  {
    id: 'corr-1',
    tender_id: 'tender-1',
    tender_title: 'Solar Panels in District Schools',
    change_type: 'deadline_extension',
    previous_value: '20-05-2026',
    new_value: '30-05-2026',
    is_acknowledged: 0,
    detected_at: '2026-05-10'
  },
  {
    id: 'corr-2',
    tender_id: 'tender-2',
    tender_title: 'Water Filtration Plant',
    change_type: 'scope_revision',
    previous_value: null,
    new_value: 'Scope amended',
    is_acknowledged: 0,
    detected_at: '2026-05-11'
  }
];

const portals = [
  portal('epads', { portal_name: 'Federal PPRA (EPADS)', status: 'hitl_required' }),
  portal('kppra', { portal_name: 'KPK KPPRA', status: 'error' }),
  portal('ok', { portal_name: 'Healthy portal' })
];

function renderCentre(overrides: Partial<React.ComponentProps<typeof NotificationCentre>> = {}) {
  const props = {
    corrigenda,
    portals,
    onLaunchHitl: vi.fn(),
    onOpenAlerts: vi.fn(),
    onOpenPortals: vi.fn(),
    ...overrides
  };
  render(
    <div>
      <button type="button">Elsewhere</button>
      <NotificationCentre {...props} />
    </div>
  );
  return props;
}

describe('describeAmendment', () => {
  it('names the change and shows old → new values when both exist', () => {
    expect(describeAmendment(corrigenda[0])).toBe('Submission deadline extended (20-05-2026 → 30-05-2026)');
    expect(describeAmendment(corrigenda[1])).toBe('Addendum / scope revised');
    expect(describeAmendment({ change_type: 'attachment_update', previous_value: null, new_value: 'x' })).toBe(
      'Documents updated'
    );
  });
});

describe('NotificationCentre', () => {
  it('counts portal problems on the bell (corrigenda have their own Alerts badge)', () => {
    renderCentre();
    const bell = screen.getByRole('button', { name: 'Notifications, 2 need attention' });
    expect(bell).toHaveAttribute('aria-expanded', 'false');
    expect(bell).toHaveTextContent('2');
  });

  it('opens a popover with focus inside; Escape closes it and returns focus to the bell', async () => {
    const user = userEvent.setup();
    renderCentre();
    const bell = screen.getByRole('button', { name: /Notifications/ });
    await user.click(bell);
    expect(bell).toHaveAttribute('aria-expanded', 'true');
    const panel = screen.getByRole('dialog', { name: 'Notifications' });
    expect(bell).toHaveAttribute('aria-controls', panel.id);
    expect(panel.contains(document.activeElement)).toBe(true);

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Notifications' })).not.toBeInTheDocument();
    expect(bell).toHaveAttribute('aria-expanded', 'false');
    expect(bell).toHaveFocus();
  });

  it('closes on an outside click', async () => {
    const user = userEvent.setup();
    renderCentre();
    await user.click(screen.getByRole('button', { name: /Notifications/ }));
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(screen.queryByRole('dialog', { name: 'Notifications' })).not.toBeInTheDocument();
  });

  it('lists amendments, human verification and outages with their actions', async () => {
    const user = userEvent.setup();
    const props = renderCentre();
    await user.click(screen.getByRole('button', { name: /Notifications/ }));
    const panel = screen.getByRole('dialog', { name: 'Notifications' });

    const alerts = within(panel).getByRole('region', { name: 'Alerts' });
    expect(alerts).toHaveTextContent('2 corrigenda or addenda waiting in Alerts');
    await user.click(within(alerts).getByRole('button', { name: /Open Alerts/ }));
    expect(props.onOpenAlerts).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: /Notifications/ }));
    const reopened = screen.getByRole('dialog', { name: 'Notifications' });

    const hitl = within(reopened).getByRole('region', { name: 'Human verification' });
    await user.click(within(hitl).getByRole('button', { name: /Launch browser/ }));
    expect(props.onLaunchHitl).toHaveBeenCalledWith('epads');

    const outages = within(reopened).getByRole('region', { name: 'Portals not responding' });
    expect(outages).toHaveTextContent('KPK KPPRA');
    expect(outages).not.toHaveTextContent('Federal PPRA');
    await user.click(within(outages).getByRole('button', { name: /Review portals/ }));
    expect(props.onOpenPortals).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Notifications' })).not.toBeInTheDocument();
  });

  it('opens Alerts and closes the popover', async () => {
    const user = userEvent.setup();
    const props = renderCentre();
    await user.click(screen.getByRole('button', { name: /Notifications/ }));
    await user.click(screen.getByRole('button', { name: /Open Alerts/ }));
    expect(props.onOpenAlerts).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Notifications' })).not.toBeInTheDocument();
  });

  it('says all clear when nothing needs attention', async () => {
    const user = userEvent.setup();
    renderCentre({ corrigenda: [], portals: [portal('ok')] });
    const bell = screen.getByRole('button', { name: 'Notifications' });
    expect(bell).not.toHaveTextContent(/\d/);
    await user.click(bell);
    expect(screen.getByText(/You're all caught up/)).toBeInTheDocument();
  });
});

describe('HitlBanner', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('renders only when a portal needs human verification, launches the browser and resumes', async () => {
    const user = userEvent.setup();
    const onLaunch = vi.fn();
    const onVerify = vi.fn();
    const { rerender } = render(
      <HitlBanner portals={[portal('kp', { status: 'error' })]} onLaunchHitl={onLaunch} onVerifyHitl={onVerify} />
    );
    expect(screen.queryByTestId('hitl-banner')).not.toBeInTheDocument();

    rerender(<HitlBanner portals={portals} onLaunchHitl={onLaunch} onVerifyHitl={onVerify} />);
    expect(screen.getByText(/Human verification required on Federal PPRA \(EPADS\)/)).toBeInTheDocument();
    // The button names the whole portal, not just its first word.
    await user.click(screen.getByRole('button', { name: 'Open Federal PPRA (EPADS)' }));
    expect(onLaunch).toHaveBeenCalledWith('epads');
    await user.click(screen.getByRole('button', { name: /Done verifying Federal PPRA \(EPADS\): resume scan/ }));
    expect(onVerify).toHaveBeenCalledWith('epads');
  });

  it('stays dismissed for the session until a different portal needs verification', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<HitlBanner portals={portals} onLaunchHitl={vi.fn()} onVerifyHitl={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /Dismiss verification banner/ }));
    expect(screen.queryByTestId('hitl-banner')).not.toBeInTheDocument();
    expect(sessionStorage.getItem('tt_hitl_banner_dismissed')).toBe('epads');

    // A reload in the same session keeps it hidden.
    unmount();
    render(<HitlBanner portals={portals} onLaunchHitl={vi.fn()} onVerifyHitl={vi.fn()} />);
    expect(screen.queryByTestId('hitl-banner')).not.toBeInTheDocument();
  });

  it('shows again when the set of blocked portals changes', () => {
    sessionStorage.setItem('tt_hitl_banner_dismissed', 'epads');
    render(
      <HitlBanner
        portals={[...portals, portal('sppra', { portal_name: 'Sindh PPRA', status: 'hitl_required' })]}
        onLaunchHitl={vi.fn()}
        onVerifyHitl={vi.fn()}
      />
    );
    expect(screen.getByTestId('hitl-banner')).toHaveTextContent('Sindh PPRA');
  });
});
