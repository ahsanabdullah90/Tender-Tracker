import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { lazyWithRetry } from '../../src/client/utils/lazyWithRetry';

/* A4-1: a stale hashed chunk is retried, then the page reloads once (never in a loop). */
describe('lazyWithRetry', () => {
  beforeEach(() => sessionStorage.clear());

  it('retries a failed import once and renders the screen', async () => {
    const Screen = () => <div>Loaded</div>;
    const load = vi.fn().mockRejectedValueOnce(new Error('chunk')).mockResolvedValue({ default: Screen });
    const Lazy = lazyWithRetry(load);
    render(
      <Suspense fallback="wait">
        <Lazy />
      </Suspense>
    );
    expect(await screen.findByText('Loaded')).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('reloads once, then lets the error through on the next failure', async () => {
    const reload = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', { configurable: true, value: { ...original, reload } });
    const load = vi.fn().mockRejectedValue(new Error('chunk'));
    const Lazy = lazyWithRetry(load);
    render(
      <Suspense fallback="wait">
        <Lazy />
      </Suspense>
    );
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem('tender-tracker:chunk-reload')).toBe('1');
    Object.defineProperty(window, 'location', { configurable: true, value: original });
  });
});
