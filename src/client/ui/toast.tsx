import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import { asErrorLike } from '../../shared/errors.js';

/*
  App-wide toasts. Success and info toasts sit in a polite live region
  (role="status"); errors use role="alert" so screen readers announce them
  straight away. Toasts stack bottom-right, auto-dismiss, pause while hovered
  or focused, and can be closed by hand. Without a provider every call is a
  safe no-op, so components can call useToast() in isolation (tests, stories).
*/

type ToastTone = 'success' | 'info' | 'error';

export interface ToastOptions {
  tone?: ToastTone;
  title: string;
  description?: string;
  /** Toasts with the same id replace each other instead of stacking (avoids repeats). */
  id?: string;
  /** Milliseconds before the toast closes itself. Defaults: 5s, errors 8s. */
  durationMs?: number;
  /** One inline action, such as Undo. Choosing it runs the callback and closes the toast. */
  action?: ToastAction;
}

interface ToastAction {
  label: string;
  onClick: () => void;
  /** Epoch ms after which the action is removed, even while the toast is paused by hover or focus. */
  expiresAt?: number;
}

interface ToastItem extends Required<Pick<ToastOptions, 'tone' | 'title'>> {
  key: string;
  description?: string;
  action?: ToastAction;
  durationMs: number;
  /** Bumped when a toast is replaced so its timer restarts. */
  version: number;
}

export interface ToastApi {
  notify: (opts: ToastOptions) => void;
  success: (title: string, description?: string, opts?: Omit<ToastOptions, 'title' | 'description' | 'tone'>) => void;
  info: (title: string, description?: string, opts?: Omit<ToastOptions, 'title' | 'description' | 'tone'>) => void;
  error: (title: string, description?: string, opts?: Omit<ToastOptions, 'title' | 'description' | 'tone'>) => void;
  dismiss: (id: string) => void;
}

export const TOAST_DEFAULT_MS = 5000;
export const TOAST_ERROR_MS = 8000;
export const TOAST_MAX_VISIBLE = 4;

const noop = () => {
  /* no provider mounted */
};
const NOOP_API: ToastApi = { notify: noop, success: noop, info: noop, error: noop, dismiss: noop };

const ToastContext = createContext<ToastApi>(NOOP_API);

export function useToast(): ToastApi {
  return useContext(ToastContext);
}

let autoKey = 0;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = useCallback((key: string) => {
    setItems(prev => prev.filter(t => t.key !== key));
  }, []);

  const notify = useCallback((opts: ToastOptions) => {
    const tone = opts.tone ?? 'info';
    const key = opts.id ?? `toast-${++autoKey}`;
    const durationMs = opts.durationMs ?? (tone === 'error' ? TOAST_ERROR_MS : TOAST_DEFAULT_MS);
    setItems(prev => {
      const existing = prev.find(t => t.key === key);
      const next: ToastItem = {
        key,
        tone,
        title: opts.title,
        description: opts.description,
        action: opts.action,
        durationMs,
        version: (existing?.version ?? 0) + 1
      };
      const rest = prev.filter(t => t.key !== key);
      return [...rest, next].slice(-TOAST_MAX_VISIBLE);
    });
  }, []);

  const api = useMemo<ToastApi>(
    () => ({
      notify,
      dismiss,
      success: (title, description, opts) => notify({ ...opts, tone: 'success', title, description }),
      info: (title, description, opts) => notify({ ...opts, tone: 'info', title, description }),
      error: (title, description, opts) => notify({ ...opts, tone: 'error', title, description })
    }),
    [notify, dismiss]
  );

  const polite = items.filter(t => t.tone !== 'error');
  const assertive = items.filter(t => t.tone === 'error');

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        data-testid="toast-viewport"
        className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-[min(24rem,calc(100vw-2rem))] flex-col items-stretch gap-2"
      >
        {/* Live regions are always mounted so additions are announced reliably. */}
        <div aria-live="assertive" className="flex flex-col gap-2">
          {assertive.map(t => (
            <ToastCard key={t.key} item={t} onDismiss={dismiss} />
          ))}
        </div>
        <div aria-live="polite" className="flex flex-col gap-2">
          {polite.map(t => (
            <ToastCard key={t.key} item={t} onDismiss={dismiss} />
          ))}
        </div>
      </div>
    </ToastContext.Provider>
  );
}

const toneStyles: Record<ToastTone, { icon: typeof Info; iconClass: string; border: string }> = {
  success: { icon: CircleCheck, iconClass: 'text-ok', border: 'border-l-ok' },
  info: { icon: Info, iconClass: 'text-accent', border: 'border-l-accent' },
  error: { icon: CircleAlert, iconClass: 'text-danger', border: 'border-l-danger' }
};

function ToastCard({ item, onDismiss }: { item: ToastItem; onDismiss: (key: string) => void }) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    timerRef.current = setTimeout(() => onDismiss(item.key), item.durationMs);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [paused, item.key, item.durationMs, item.version, onDismiss]);

  const expiresAt = item.action?.expiresAt;
  // Runs whatever the hover/focus pause state, so a paused toast cannot keep an expired action alive.
  const [expiredFor, setExpiredFor] = useState<number | null>(null);
  useEffect(() => {
    if (expiresAt === undefined) return;
    const t = setTimeout(() => setExpiredFor(expiresAt), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(t);
  }, [expiresAt, item.version]);
  const action = item.action && !(expiresAt !== undefined && expiredFor === expiresAt) ? item.action : undefined;

  const style = toneStyles[item.tone];
  const Icon = style.icon;

  return (
    <div
      role={item.tone === 'error' ? 'alert' : 'status'}
      data-testid="toast"
      data-tone={item.tone}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={`pointer-events-auto flex items-start gap-3 rounded-lg border border-l-4 border-line bg-surface px-3.5 py-3 text-sm text-ink shadow-lg motion-safe:animate-toast-in forced-colors:border-[CanvasText] ${style.border}`}
    >
      <Icon aria-hidden="true" className={`mt-0.5 h-4 w-4 shrink-0 ${style.iconClass}`} />
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{item.title}</div>
        {item.description && <div className="mt-0.5 break-words text-xs text-ink-muted">{item.description}</div>}
      </div>
      {action && (
        <button
          type="button"
          onClick={() => {
            action.onClick();
            onDismiss(item.key);
          }}
          className="-my-0.5 shrink-0 cursor-pointer rounded-md px-2 py-1 text-xs font-semibold text-accent hover:bg-accent-soft"
        >
          {action.label}
        </button>
      )}
      <button
        type="button"
        aria-label="Dismiss notification"
        onClick={() => onDismiss(item.key)}
        className="relative -mr-1 shrink-0 cursor-pointer rounded-md p-1 text-ink-muted after:absolute after:left-1/2 after:top-1/2 after:h-8 after:w-8 after:-translate-x-1/2 after:-translate-y-1/2 after:content-[''] hover:bg-surface-2 hover:text-ink"
      >
        <X aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/** Short, human message for an unknown thrown value. */
export function errorMessageOf(err: unknown, fallback = 'Something went wrong.'): string {
  if (err === null || err === undefined) return fallback;
  const msg = asErrorLike(err).message;
  return typeof msg === 'string' && msg.trim() && msg.trim() !== '{}' ? msg.trim() : fallback;
}
