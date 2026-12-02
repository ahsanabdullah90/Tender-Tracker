import { useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';

/**
 * Runs `onChange` during render when `value` changes (compared with Object.is), so derived state is
 * reset in the same render instead of an effect that renders twice. This is React's documented
 * "adjust state while rendering" pattern: `onChange` may only set state of the calling component.
 */
export function useResetOnChange<T>(value: T, onChange: (next: T) => void): void {
  const [prev, setPrev] = useState(value);
  if (!Object.is(prev, value)) {
    setPrev(value);
    onChange(value);
  }
}

/**
 * A ref that always holds the latest `value`, for callbacks that must not re-subscribe when the
 * value changes (timers, window listeners, long-lived async work). The ref is written in a layout
 * effect rather than during render, so rendering stays pure; event handlers and effects, which run
 * after commit, always see the current value.
 */
export function useLatestRef<T>(value: T): MutableRefObject<T> {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}
