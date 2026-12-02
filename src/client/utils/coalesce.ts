/**
 * Leading-edge throttle for refreshes driven by bursts of server events.
 * The first call runs straight away; further calls within `ms` are folded into one run at the
 * end of the window (which opens a new window), so a burst of N events costs at most two runs
 * per window instead of N.
 */
export interface Coalescer {
  call: () => void;
  /** Drops any pending run and closes the window (e.g. when a full refresh supersedes it). */
  cancel: () => void;
}

export function createCoalescer(fn: () => void, ms: number): Coalescer {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending = false;

  const windowEnd = () => {
    timer = null;
    if (!pending) return;
    pending = false;
    fn();
    timer = setTimeout(windowEnd, ms);
  };

  return {
    call() {
      if (timer) {
        pending = true;
        return;
      }
      fn();
      timer = setTimeout(windowEnd, ms);
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = false;
    }
  };
}
