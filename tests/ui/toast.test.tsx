import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import {
  ToastProvider,
  useToast,
  errorMessageOf,
  TOAST_DEFAULT_MS,
  TOAST_ERROR_MS,
  TOAST_MAX_VISIBLE,
  type ToastApi
} from '../../src/client/ui/toast.js';

function Harness({ onReady }: { onReady: (api: ToastApi) => void }) {
  onReady(useToast());
  return null;
}

function renderWithApi() {
  let api: ToastApi | null = null;
  render(
    <ToastProvider>
      <Harness onReady={a => (api = a)} />
    </ToastProvider>
  );
  return () => api!;
}

describe('Toast system', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders success/info toasts as polite status messages and errors as alerts', () => {
    const api = renderWithApi();
    act(() => {
      api().success('Saved', 'Domain added');
      api().error("Couldn't save", 'Server said no');
    });

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Saved');
    expect(status).toHaveTextContent('Domain added');
    expect(status.closest('[aria-live]')).toHaveAttribute('aria-live', 'polite');

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent("Couldn't save");
    expect(alert.closest('[aria-live]')).toHaveAttribute('aria-live', 'assertive');
  });

  it('auto-dismisses after the default duration (errors stay longer)', () => {
    vi.useFakeTimers();
    const api = renderWithApi();
    act(() => {
      api().info('Heads up');
      api().error('Broken');
    });
    expect(screen.getAllByTestId('toast')).toHaveLength(2);

    act(() => {
      vi.advanceTimersByTime(TOAST_DEFAULT_MS + 10);
    });
    expect(screen.queryByText('Heads up')).not.toBeInTheDocument();
    expect(screen.getByText('Broken')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(TOAST_ERROR_MS - TOAST_DEFAULT_MS);
    });
    expect(screen.queryByTestId('toast')).not.toBeInTheDocument();
  });

  it('pauses auto-dismiss while hovered and resumes on leave', () => {
    vi.useFakeTimers();
    const api = renderWithApi();
    act(() => api().success('Hover me'));
    const toast = screen.getByTestId('toast');
    fireEvent.mouseEnter(toast);
    act(() => {
      vi.advanceTimersByTime(TOAST_DEFAULT_MS * 3);
    });
    expect(screen.getByText('Hover me')).toBeInTheDocument();
    fireEvent.mouseLeave(toast);
    act(() => {
      vi.advanceTimersByTime(TOAST_DEFAULT_MS + 10);
    });
    expect(screen.queryByText('Hover me')).not.toBeInTheDocument();
  });

  it('removes a timed action once its expiry passes, even while paused (A4-4)', () => {
    vi.useFakeTimers();
    const api = renderWithApi();
    act(() =>
      api().success('Passed', 'x', {
        durationMs: 120_000,
        action: { label: 'Restore', onClick: vi.fn(), expiresAt: Date.now() + 120_000 }
      })
    );
    const toast = screen.getByTestId('toast');
    fireEvent.mouseEnter(toast);
    expect(screen.getByRole('button', { name: 'Restore' })).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(120_010);
    });
    expect(screen.queryByRole('button', { name: 'Restore' })).not.toBeInTheDocument();
    expect(screen.getByText('Passed')).toBeInTheDocument();
  });
  it('can be dismissed by hand', () => {
    const api = renderWithApi();
    act(() => api().error('Close me'));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByText('Close me')).not.toBeInTheDocument();
  });

  it('replaces a toast with the same id instead of stacking duplicates', () => {
    const api = renderWithApi();
    act(() => {
      api().error('Refresh failed', 'first', { id: 'refresh' });
      api().error('Refresh failed', 'second', { id: 'refresh' });
    });
    expect(screen.getAllByTestId('toast')).toHaveLength(1);
    expect(screen.getByText('second')).toBeInTheDocument();
  });

  it(`keeps at most ${TOAST_MAX_VISIBLE} toasts, dropping the oldest`, () => {
    const api = renderWithApi();
    act(() => {
      for (let i = 1; i <= TOAST_MAX_VISIBLE + 2; i++) api().info(`Toast ${i}`);
    });
    expect(screen.getAllByTestId('toast')).toHaveLength(TOAST_MAX_VISIBLE);
    expect(screen.queryByText('Toast 1')).not.toBeInTheDocument();
    expect(screen.getByText(`Toast ${TOAST_MAX_VISIBLE + 2}`)).toBeInTheDocument();
  });

  it('uses a motion-safe entrance so reduced-motion users see no animation', () => {
    const api = renderWithApi();
    act(() => api().info('Animated'));
    expect(screen.getByTestId('toast').className).toContain('motion-safe:animate-toast-in');
  });

  it('is a safe no-op without a provider', () => {
    const { result } = renderHook(() => useToast());
    expect(() => {
      result.current.success('x');
      result.current.error('y');
      result.current.info('z');
      result.current.notify({ title: 'n' });
      result.current.dismiss('id');
    }).not.toThrow();
    expect(screen.queryByTestId('toast')).not.toBeInTheDocument();
  });

  it('errorMessageOf extracts readable messages with a fallback', () => {
    expect(errorMessageOf(new Error('Boom'))).toBe('Boom');
    expect(errorMessageOf('plain text')).toBe('plain text');
    expect(errorMessageOf({ message: 'obj msg' })).toBe('obj msg');
    expect(errorMessageOf(null)).toBe('Something went wrong.');
    expect(errorMessageOf({}, 'Fallback')).toBe('Fallback');
    expect(errorMessageOf(new Error('   '), 'Fallback')).toBe('Fallback');
  });
});
