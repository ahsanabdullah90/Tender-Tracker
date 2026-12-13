import React, { useEffect, useState } from 'react';
import { AlarmClock, Clock, RotateCw } from 'lucide-react';
import { HOUR_MS, SOON_WINDOW_MS, URGENT_WINDOW_MS } from '../utils/deadlineWindows';
export {
  useEscape,
  useModalFocusTrap,
  Dialog,
  DetailModal,
  SlideOver,
  Flyout,
  type MenuItemSpec,
  MenuButton,
  type PopoverTriggerProps,
  Popover
} from './overlays.js';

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

/** How close a deadline is: `urgent` under 24 hours, `soon` under 72 hours (`utils/deadlineWindows`). */
export function deadlineUrgency(closingDate: string | null, now = Date.now()): 'urgent' | 'soon' | null {
  if (!closingDate) return null;
  const left = new Date(closingDate).getTime() - now;
  if (!Number.isFinite(left) || left < 0) return null;
  return left < URGENT_WINDOW_MS ? 'urgent' : left < SOON_WINDOW_MS ? 'soon' : null;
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
