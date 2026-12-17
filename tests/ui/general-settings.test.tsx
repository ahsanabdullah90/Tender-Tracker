import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GeneralSettingsSection } from '../../src/client/components/sources/GeneralSettingsSection.js';

describe('Settings → General (R-3b auto start & auto close)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads schedule-power settings, renders plain-English close note, and saves toggles & times', async () => {
    const user = userEvent.setup();
    const onMessage = vi.fn();
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/system/schedule-power') && (!init?.method || init.method === 'GET')) {
        return {
          ok: true,
          json: async () => ({
            autoStartEnabled: false,
            autoStartTime: '08:30',
            autoCloseEnabled: false,
            autoCloseTime: '20:00'
          })
        } as Response;
      }
      if (url.includes('/api/system/schedule-power') && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body || '{}'));
        return {
          ok: true,
          json: async () => ({
            success: true,
            ...body,
            taskSync: { attempted: true, ok: true }
          })
        } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    render(<GeneralSettingsSection onMessage={onMessage} />);

    expect(
      screen.getByText(
        /Closes Tender Tracker only, not Windows; waits up to 15 minutes if a scan, sync or backup is running/i
      )
    ).toBeInTheDocument();

    const startCheckbox = screen.getByRole('checkbox', { name: /Auto start app/i });
    const closeCheckbox = screen.getByRole('checkbox', { name: /Auto close app/i });
    const startTime = screen.getByLabelText(/Auto start time \(PKT\)/i) as HTMLInputElement;
    const closeTime = screen.getByLabelText(/Auto close time \(PKT\)/i) as HTMLInputElement;

    await waitFor(() => expect(startCheckbox).not.toBeDisabled());
    expect(startTime.value).toBe('08:30');
    expect(closeTime.value).toBe('20:00');
    expect(startTime).toBeDisabled();
    expect(closeTime).toBeDisabled();

    await user.click(startCheckbox);
    await waitFor(() => expect(startTime).not.toBeDisabled());
    expect(onMessage).toHaveBeenCalledWith('General schedule saved for this PC.');

    await user.click(closeCheckbox);
    await waitFor(() => expect(closeTime).not.toBeDisabled());

    fireEvent.change(closeTime, { target: { value: '21:15' } });
    await waitFor(() => {
      const putCalls = fetchSpy.mock.calls.filter(([, init]) => init?.method === 'PUT');
      const lastBody = JSON.parse(String(putCalls[putCalls.length - 1]?.[1]?.body || '{}'));
      expect(lastBody.autoCloseTime).toBe('21:15');
    });
  });

  it('shows inline warning when Windows Task Scheduler registration returns a warning', async () => {
    const user = userEvent.setup();
    const onMessage = vi.fn();
    vi.spyOn(global, 'fetch').mockImplementation(async (_input, init) => {
      if (!init?.method || init.method === 'GET') {
        return {
          ok: true,
          json: async () => ({
            autoStartEnabled: false,
            autoStartTime: '08:30',
            autoCloseEnabled: false,
            autoCloseTime: '20:00'
          })
        } as Response;
      }
      const body = JSON.parse(String(init.body || '{}'));
      return {
        ok: true,
        json: async () => ({
          success: true,
          ...body,
          taskSync: {
            attempted: true,
            ok: false,
            warning: 'Settings saved, but Windows Task Scheduler could not be updated automatically.'
          }
        })
      } as Response;
    });

    render(<GeneralSettingsSection onMessage={onMessage} />);

    const startCheckbox = screen.getByRole('checkbox', { name: /Auto start app/i });
    await waitFor(() => expect(startCheckbox).not.toBeDisabled());
    await user.click(startCheckbox);

    expect(await screen.findByText(/Windows Task Scheduler could not be updated automatically/i)).toBeInTheDocument();
  });
});
