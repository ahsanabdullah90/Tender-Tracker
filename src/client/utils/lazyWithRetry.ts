import { lazy, type ComponentType } from 'react';

const RELOAD_FLAG = 'tender-tracker:chunk-reload';

/**
 * `lazy()` that survives a stale hashed chunk (the app was rebuilt while this tab stayed open).
 * A failed import is retried once; if it still fails the page reloads once to pick up the new
 * build. A sessionStorage flag stops that reload from looping; the next failure reaches the
 * error boundary as before.
 */
export function lazyWithRetry<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  return lazy<ComponentType<P>>(async () => {
    try {
      const mod = await load();
      sessionStorage.removeItem(RELOAD_FLAG);
      return mod;
    } catch (first) {
      try {
        const mod = await load();
        sessionStorage.removeItem(RELOAD_FLAG);
        return mod;
      } catch (err) {
        if (sessionStorage.getItem(RELOAD_FLAG) === null) {
          sessionStorage.setItem(RELOAD_FLAG, '1');
          window.location.reload();
          // Keep Suspense showing its fallback until the reload takes over.
          return new Promise<{ default: ComponentType<P> }>(() => undefined);
        }
        throw err ?? first;
      }
    }
  });
}
