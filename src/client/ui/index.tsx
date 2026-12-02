import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { AlarmClock, Clock, RotateCw, X } from 'lucide-react';
import { useLatestRef } from '../utils/hooks';

/* Shared building blocks. Every screen uses these, so the look stays consistent. */

export { ToastProvider, useToast, errorMessageOf } from './toast';
export type { ToastAction, ToastApi, ToastOptions, ToastTone } from './toast';

/**
 * Gives a small icon button a 32x32px click target without changing its layout: an invisible,
 * centred ::after box takes the clicks. Use where the visible button must stay small.
 */
export const HIT_AREA_32_CLASS =
  "relative after:absolute after:left-1/2 after:top-1/2 after:h-8 after:w-8 after:-translate-x-1/2 after:-translate-y-1/2 after:content-['']";

export const FIELD_INPUT_CLASS =
  'w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm placeholder:text-ink-muted';

/** `link` and `link-danger` look like inline text links (for banners and card footers). */
type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'link' | 'link-danger';
/** `inline` has no fixed height or padding, for text-link buttons inside a sentence or banner. */
type ButtonSize = 'sm' | 'md' | 'inline';

const buttonStyles: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-accent-ink border-transparent hover:brightness-110',
  secondary: 'bg-surface text-ink border-line hover:bg-surface-2',
  ghost: 'bg-transparent text-ink-muted border-transparent hover:bg-surface-2 hover:text-ink',
  danger: 'bg-surface text-danger border-danger hover:bg-danger-soft',
  link: 'bg-transparent text-accent border-transparent hover:underline',
  'link-danger': 'bg-transparent text-danger border-transparent hover:underline'
};

const buttonSizes: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-body-sm',
  md: 'h-10 px-4',
  inline: 'px-0.5'
};

/** The class list shared by `Button` and `LinkButton`, so a link can look exactly like a button. */
export function buttonClasses(variant: ButtonVariant = 'secondary', size: ButtonSize = 'md', className = ''): string {
  return `inline-flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-lg border font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${buttonSizes[size]} ${buttonStyles[variant]} ${className}`;
}

export const Button = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: ButtonSize }
>(({ variant = 'secondary', size = 'md', className = '', type = 'button', ...rest }, ref) => (
  <button ref={ref} type={type} className={buttonClasses(variant, size, className)} {...rest} />
));
Button.displayName = 'Button';

/** A link (for example a download or export) styled as a button. */
export const LinkButton = React.forwardRef<
  HTMLAnchorElement,
  React.AnchorHTMLAttributes<HTMLAnchorElement> & { variant?: ButtonVariant; size?: ButtonSize }
>(({ variant = 'secondary', size = 'md', className = '', ...rest }, ref) => (
  <a ref={ref} className={buttonClasses(variant, size, className)} {...rest} />
));
LinkButton.displayName = 'LinkButton';

/**
 * A square button that shows only an icon. `label` is required and becomes the accessible name and
 * the tooltip. Sizes are 32px (`sm`) or 40px (`md`), so the click target is never smaller than 32px.
 */
export const IconButton = React.forwardRef<
  HTMLButtonElement,
  Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> & {
    label: string;
    variant?: Exclude<ButtonVariant, 'link' | 'link-danger'>;
    size?: 'sm' | 'md';
  }
>(({ label, variant = 'ghost', size = 'md', className = '', type = 'button', title, ...rest }, ref) => (
  <button
    ref={ref}
    type={type}
    aria-label={label}
    title={title ?? label}
    className={`inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg border transition disabled:cursor-not-allowed disabled:opacity-50 ${
      size === 'sm' ? 'h-8 w-8' : 'h-10 w-10'
    } ${buttonStyles[variant]} ${className}`}
    {...rest}
  />
));
IconButton.displayName = 'IconButton';

type ChipTone = 'neutral' | 'accent' | 'danger' | 'warn' | 'ok';

const chipTones: Record<ChipTone, string> = {
  neutral: 'bg-chip text-ink-muted',
  accent: 'bg-accent-soft text-accent',
  danger: 'bg-danger-soft text-danger',
  warn: 'bg-warn-soft text-warn',
  ok: 'bg-ok-soft text-ok'
};

export function Chip({
  tone = 'neutral',
  children,
  className = '',
  title
}: {
  tone?: ChipTone;
  children: React.ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={`relative inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${chipTones[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function DocStatusChip({
  kind,
  shortLabel,
  title,
  testId
}: {
  kind: 'processing' | 'queued' | 'failed' | 'complete' | 'listing_only';
  shortLabel: string;
  title: string;
  testId?: string;
}) {
  if (kind !== 'processing' && kind !== 'queued' && kind !== 'failed') return null;
  const toneClass =
    kind === 'processing'
      ? 'bg-accent-soft text-accent'
      : kind === 'failed'
        ? 'bg-warn-soft text-warn'
        : 'bg-surface-2 text-ink-muted';
  return (
    <span
      data-testid={testId}
      title={title}
      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs font-semibold ${toneClass}`}
    >
      {kind === 'processing' && <RotateCw aria-hidden="true" className="h-3 w-3 motion-safe:animate-spin" />}
      {shortLabel}
    </span>
  );
}

export function Panel({
  className = '',
  testId,
  children
}: {
  className?: string;
  testId?: string;
  children: React.ReactNode;
}) {
  return (
    <section data-testid={testId} className={`rounded-xl border border-line bg-surface ${className}`}>
      {children}
    </section>
  );
}

export function Tabs<T extends string>({
  items,
  value,
  onChange,
  label
}: {
  items: { id: T; label: string; count?: number; controls?: string }[];
  value: T;
  onChange: (id: T) => void;
  label: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="flex overflow-x-auto gap-6 border-b border-line"
      onKeyDown={e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        const idx = items.findIndex(item => item.id === value);
        if (idx === -1) return;
        const nextIdx = e.key === 'ArrowRight' ? (idx + 1) % items.length : (idx - 1 + items.length) % items.length;
        onChange(items[nextIdx].id);
      }}
    >
      {items.map(item => {
        const on = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={on}
            aria-controls={item.controls}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(item.id)}
            className="relative flex-none cursor-pointer whitespace-nowrap py-2.5 text-sm font-semibold text-ink-muted hover:text-ink aria-[selected=true]:text-ink after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:border-b-2 after:border-transparent aria-[selected=true]:after:border-accent forced-colors:aria-[selected=true]:after:border-[Highlight]"
          >
            {item.label}
            {item.count !== undefined && <span className="ml-2 font-mono text-xs text-ink-muted">{item.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** How close a deadline is: `urgent` under 24 hours, `soon` under 72 hours. */
const HOUR_MS = 3_600_000;

export function deadlineUrgency(closingDate: string | null, now = Date.now()): 'urgent' | 'soon' | null {
  if (!closingDate) return null;
  const hours = (new Date(closingDate).getTime() - now) / 3_600_000;
  if (!Number.isFinite(hours) || hours < 0) return null;
  return hours < 24 ? 'urgent' : hours < 72 ? 'soon' : null;
}

/**
 * Shows time left to close. Red with an alarm icon under 24 hours, amber with a clock under 72
 * hours; screen readers hear "Urgent" or "Soon" first, so the meaning never relies on colour.
 * Keeps itself current: it wakes once when its label next changes (the next whole hour under
 * 48 hours, the next whole day above), so lists never need to re-render on a timer for it.
 */
export function DeadlineChip({ closingDate, className = '' }: { closingDate: string | null; className?: string }) {
  const [now, setNow] = useState(() => Date.now());
  const targetMs = closingDate ? new Date(closingDate).getTime() : NaN;
  useEffect(() => {
    if (!Number.isFinite(targetMs)) return;
    const left = targetMs - Date.now();
    if (left < 0) return;
    // 24, 48 and 72 hours (the urgency and label boundaries) are whole hours and whole days.
    const step = left < 48 * HOUR_MS ? HOUR_MS : 24 * HOUR_MS;
    const timer = setTimeout(() => setNow(Date.now()), (left % step) + 1);
    return () => clearTimeout(timer);
  }, [targetMs, now]);

  if (!closingDate) return <Chip className={className}>No deadline stated</Chip>;
  if (!Number.isFinite(targetMs)) return <Chip className={className}>Date unclear</Chip>;
  const hours = (targetMs - now) / HOUR_MS;
  if (hours < 0) return <Chip className={className}>Closed</Chip>;
  const label =
    hours < 48 ? `Closes in ${Math.max(1, Math.floor(hours))}h` : `Closes in ${Math.floor(hours / 24)} days`;
  const urgency = deadlineUrgency(closingDate, now);
  if (!urgency) return <Chip className={className}>{label}</Chip>;
  const Icon = urgency === 'urgent' ? AlarmClock : Clock;
  return (
    <Chip
      tone={urgency === 'urgent' ? 'danger' : 'warn'}
      className={className}
      title={urgency === 'urgent' ? 'Closes within 24 hours' : 'Closes within 3 days'}
    >
      <Icon aria-hidden="true" className="h-3 w-3 shrink-0" />
      <span className="sr-only">{urgency === 'urgent' ? 'Urgent: ' : 'Soon: '}</span>
      {label}
    </Chip>
  );
}

/** Match score as a small bar plus the number, e.g. ▮▮▮▯ 72%. */
export function ScoreMeter({ score, className = '' }: { score: number; className?: string }) {
  const value = Math.max(0, Math.min(100, Math.round(score)));
  return (
    <span className={`relative inline-flex shrink-0 items-center gap-1 ${className}`} title={`Match score ${value}%`}>
      <span aria-hidden="true" className="h-1.5 w-8 overflow-hidden rounded-full bg-surface-2 forced-colors:border">
        <span className="block h-full rounded-full bg-accent" style={{ width: `${value}%` }} />
      </span>
      <span className="font-mono text-2xs font-semibold text-ink-muted">
        <span className="sr-only">Match </span>
        {value}%
      </span>
    </span>
  );
}

export function EmptyState({
  icon,
  title,
  body,
  action
}: {
  icon?: React.ReactNode;
  title: string;
  body?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
      {icon && <div className="mb-1 text-ink-muted">{icon}</div>}
      <div className="text-base font-semibold text-ink">{title}</div>
      {body && <p className="max-w-sm text-ink-muted">{body}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

/** Lifecycle of a screen's first data load. Background refreshes do not move it back to 'loading'. */
export type LoadState = 'idle' | 'loading' | 'loaded' | 'error';

/** Grey placeholder block shown while content loads. Pulses only when motion is allowed. */
export function Skeleton({ className = '' }: { className?: string }) {
  return <div aria-hidden="true" className={`rounded bg-chip motion-safe:animate-pulse ${className}`} />;
}

/** Wraps skeleton placeholders so assistive tech hears one "Loading …" message. */
export function LoadingRegion({
  label,
  className = '',
  children
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className={className}>
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}

const escapeModalStack: symbol[] = [];

/** Closes the top-most open modal on Escape. Exported for custom modals such as the command palette. */
export function useEscape(open: boolean, onClose: () => void) {
  const onCloseRef = useLatestRef(onClose);
  useEffect(() => {
    if (!open) return;
    const token = Symbol('modal');
    escapeModalStack.push(token);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && escapeModalStack[escapeModalStack.length - 1] === token) {
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      const idx = escapeModalStack.lastIndexOf(token);
      if (idx !== -1) escapeModalStack.splice(idx, 1);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onCloseRef]);
}

/** Moves focus into a modal, keeps Tab inside it, and returns focus when it closes. */
export function useModalFocusTrap(open: boolean, containerRef: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const prevFocus = document.activeElement as HTMLElement | null;
    const el = containerRef.current;
    if (el && !el.contains(document.activeElement)) {
      const firstFocusable = el.querySelector<HTMLElement>(
        'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      firstFocusable?.focus();
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !containerRef.current) return;
      const focusables = Array.from(
        containerRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter(node => node.offsetParent !== null || node === document.activeElement);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (prevFocus && typeof prevFocus.focus === 'function') {
        try {
          prevFocus.focus();
        } catch {
          /* the previously focused element may have been removed */
        }
      }
    };
  }, [open, containerRef]);
}

export function Dialog({
  open,
  onClose,
  title,
  subtitle,
  icon,
  children,
  footer
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useEscape(open, onClose);
  useModalFocusTrap(open, dialogRef);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-ink/40" onClick={onClose} aria-hidden="true" />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative w-full max-w-md rounded-xl border border-line bg-surface shadow-xl"
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <div className="flex items-center gap-3 min-w-0">
            {icon && <div className="shrink-0">{icon}</div>}
            <div className="min-w-0">
              <h2 id={titleId} className="text-base font-bold">
                {title}
              </h2>
              {subtitle && <p className="truncate text-xs text-ink-muted">{subtitle}</p>}
            </div>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-2"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="px-5 py-4">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

/** Panel that slides in from the right. Used for tender details. */
export function SlideOver({
  open,
  onClose,
  title,
  children
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLElement>(null);
  useEscape(open, onClose);
  useModalFocusTrap(open, panelRef);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div className="absolute inset-0 bg-ink/30" onClick={onClose} aria-hidden="true" />
      <aside
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative flex h-full w-full max-w-xl flex-col border-l border-line bg-surface shadow-xl"
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <h2 id={titleId} className="truncate text-base font-bold">
            {title}
          </h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-2"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </aside>
    </div>
  );
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Non-modal panel anchored to its own trigger button (notification centre, sidebar Activity).
 * The trigger reports aria-expanded; opening moves focus into the panel; Escape
 * closes it and returns focus to the trigger; an outside click or tabbing away
 * closes it. `keepMounted` leaves the closed panel in the DOM (hidden) so live
 * content inside it keeps its identity.
 */
export function Flyout({
  label,
  triggerContent,
  triggerLabel,
  triggerTitle,
  triggerClassName = '',
  triggerTestId,
  triggerDescribedBy,
  children,
  align = 'end',
  placement = 'below',
  panelClassName = 'w-80',
  className = '',
  keepMounted = false,
  panelTestId
}: {
  label: string;
  triggerContent: React.ReactNode;
  triggerLabel?: string;
  triggerTitle?: string;
  triggerClassName?: string;
  triggerTestId?: string;
  triggerDescribedBy?: string;
  children: (close: () => void) => React.ReactNode;
  align?: 'start' | 'end';
  placement?: 'below' | 'above';
  panelClassName?: string;
  className?: string;
  keepMounted?: boolean;
  panelTestId?: string;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerId = useId();

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    const first = panel?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    (first ?? panel)?.focus();
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Closing from an action inside the panel returns focus to the trigger (looked up by id, not ref).
  const closeAndReturn = useCallback(() => {
    setOpen(false);
    document.getElementById(triggerId)?.focus();
  }, [triggerId]);

  return (
    <div
      ref={wrapRef}
      className={`relative ${className}`}
      onBlur={e => {
        const next = e.relatedTarget as Node | null;
        if (open && next && !wrapRef.current?.contains(next)) setOpen(false);
      }}
    >
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        aria-expanded={open}
        aria-controls={open || keepMounted ? panelId : undefined}
        aria-haspopup="dialog"
        aria-label={triggerLabel}
        aria-describedby={triggerDescribedBy}
        title={triggerTitle}
        data-testid={triggerTestId}
        onClick={() => setOpen(o => !o)}
        className={triggerClassName}
      >
        {triggerContent}
      </button>
      {(open || keepMounted) && (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label={label}
          tabIndex={-1}
          hidden={!open}
          data-testid={panelTestId}
          className={`absolute z-40 rounded-xl border border-line bg-surface p-2 shadow-lg focus:outline-none ${
            placement === 'above' ? 'bottom-full mb-2' : 'top-full mt-2'
          } ${align === 'end' ? 'right-0' : 'left-0'} ${panelClassName}`}
        >
          {children(closeAndReturn)}
        </div>
      )}
    </div>
  );
}

export interface MenuItemSpec {
  id: string;
  label: React.ReactNode;
  icon?: React.ReactNode;
  /** Action for a button item. */
  onSelect?: () => void;
  /** Makes the item a link (e.g. a download). */
  href?: string;
  download?: boolean;
  disabled?: boolean;
  tone?: 'danger' | 'warn';
  title?: string;
}

const MENU_ITEM_SELECTOR = '[role="menuitem"]:not([aria-disabled="true"])';

/**
 * Menu button (WAI-ARIA menu button pattern): the trigger has aria-haspopup="menu"
 * and aria-expanded; Enter, Space or ArrowDown opens on the first item and ArrowUp
 * on the last; ArrowUp/ArrowDown/Home/End move between items; Escape closes and
 * returns focus to the trigger; Tab or an outside click closes it.
 */
export function MenuButton({
  label,
  triggerContent,
  triggerClassName = '',
  triggerTitle,
  items,
  align = 'end',
  menuClassName = 'min-w-56'
}: {
  /** Accessible name of the trigger and the menu. */
  label: string;
  triggerContent: React.ReactNode;
  triggerClassName?: string;
  triggerTitle?: string;
  items: MenuItemSpec[];
  align?: 'start' | 'end';
  menuClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [focusEdge, setFocusEdge] = useState<'first' | 'last'>('first');
  const triggerId = useId();
  const menuId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);

  const menuItems = () =>
    Array.from(document.getElementById(menuId)?.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR) ?? []);

  useEffect(() => {
    if (!open) return;
    const list = Array.from(document.getElementById(menuId)?.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR) ?? []);
    (focusEdge === 'last' ? list[list.length - 1] : list[0])?.focus();
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, focusEdge, menuId]);

  const close = (returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) document.getElementById(triggerId)?.focus();
  };

  const openAt = (edge: 'first' | 'last') => {
    setFocusEdge(edge);
    setOpen(true);
  };

  const onMenuKeyDown = (e: React.KeyboardEvent) => {
    const list = menuItems();
    const i = list.indexOf(document.activeElement as HTMLElement);
    const move = (to: number) => {
      e.preventDefault();
      list[(to + list.length) % list.length]?.focus();
    };
    if (e.key === 'ArrowDown') move(i + 1);
    else if (e.key === 'ArrowUp') move(i - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(list.length - 1);
    else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === 'Tab') close(false);
  };

  const itemClass = (item: MenuItemSpec) =>
    `flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm font-medium focus:outline-none aria-disabled:cursor-not-allowed aria-disabled:opacity-50 ${
      item.tone === 'danger'
        ? 'text-danger hover:bg-danger-soft focus:bg-danger-soft'
        : item.tone === 'warn'
          ? 'text-warn hover:bg-warn-soft focus:bg-warn-soft'
          : 'text-ink hover:bg-surface-2 focus:bg-surface-2'
    }`;

  return (
    <div ref={wrapRef} className="relative">
      <button
        id={triggerId}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={label}
        title={triggerTitle}
        onClick={() => (open ? close(false) : openAt('first'))}
        onKeyDown={e => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            openAt('first');
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            openAt('last');
          }
        }}
        className={triggerClassName}
      >
        {triggerContent}
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-labelledby={triggerId}
          onKeyDown={onMenuKeyDown}
          className={`absolute top-full z-40 mt-2 rounded-xl border border-line bg-surface p-1.5 shadow-lg ${
            align === 'end' ? 'right-0' : 'left-0'
          } ${menuClassName}`}
        >
          {items.map(item => {
            const content = (
              <>
                {item.icon && (
                  <span aria-hidden="true" className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
                    {item.icon}
                  </span>
                )}
                <span className="min-w-0 flex-1">{item.label}</span>
              </>
            );
            return item.href && !item.disabled ? (
              <a
                key={item.id}
                role="menuitem"
                tabIndex={-1}
                href={item.href}
                download={item.download || undefined}
                title={item.title}
                onClick={() => close(true)}
                className={itemClass(item)}
              >
                {content}
              </a>
            ) : (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                tabIndex={-1}
                aria-disabled={item.disabled || undefined}
                title={item.title}
                onClick={() => {
                  if (item.disabled) return;
                  close(true);
                  item.onSelect?.();
                }}
                className={itemClass(item)}
              >
                {content}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Small menu anchored to a button. Closes on outside click or Escape. */
/** ARIA attributes a Popover trigger button should spread onto itself. */
export interface PopoverTriggerProps {
  'aria-expanded': boolean;
  'aria-controls': string | undefined;
  'aria-haspopup': 'dialog';
}

/**
 * Small non-modal panel under a trigger (Inbox sort options). The trigger render prop receives
 * `triggerProps` (aria-expanded, aria-controls, aria-haspopup) to spread onto its button; the
 * panel is a labelled dialog; Escape closes it and returns focus to the trigger.
 */
export function Popover({
  trigger,
  children,
  align = 'start',
  panelClassName = 'min-w-56',
  label = 'Options'
}: {
  trigger: (p: { open: boolean; toggle: () => void; triggerProps: PopoverTriggerProps }) => React.ReactNode;
  children: (close: () => void) => React.ReactNode;
  align?: 'start' | 'end';
  panelClassName?: string;
  /** Accessible name of the panel. */
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      ref.current?.querySelector<HTMLElement>('[aria-haspopup]')?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative inline-block">
      {trigger({
        open,
        toggle: () => setOpen(o => !o),
        triggerProps: { 'aria-expanded': open, 'aria-controls': open ? panelId : undefined, 'aria-haspopup': 'dialog' }
      })}
      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label={label}
          className={`absolute z-40 mt-2 rounded-xl border border-line bg-surface p-2 shadow-lg ${panelClassName} ${align === 'end' ? 'right-0' : 'left-0'}`}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}
