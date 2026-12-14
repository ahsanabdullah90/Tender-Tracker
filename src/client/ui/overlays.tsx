import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useLatestRef } from '../utils/hooks';

/** Overlay primitives: Escape stack, focus trap, Dialog, DetailModal, SlideOver, Flyout, MenuButton and Popover. */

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

const DIALOG_SIZE_CLASS = {
  md: 'max-w-md',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl'
} as const;

export function Dialog({
  open,
  onClose,
  title,
  subtitle,
  icon,
  size = 'md',
  children,
  footer
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  size?: 'md' | 'lg' | 'xl';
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
        className={`relative flex max-h-[calc(100dvh-2rem)] w-full ${DIALOG_SIZE_CLASS[size]} flex-col overscroll-contain rounded-xl border border-line bg-surface shadow-xl`}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-line px-5 py-4">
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
        <div className="overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex shrink-0 justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

/** Panel that slides in from the right (Filtered out list). Tender details use DetailModal. */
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

/**
 * Large centred popup for a tender's details (Pipeline cards, Agency History, command palette).
 * It fills most of the window (up to 80rem wide) so the summary, tabs and chat have room to read.
 * The body has no padding or scroll of its own: the content (Detail) keeps its header fixed and
 * scrolls its own body.
 */
export function DetailModal({
  open,
  onClose,
  title,
  children,
  testId
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  testId?: string;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  useEscape(open, onClose);
  useModalFocusTrap(open, panelRef);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-4 lg:p-8">
      <div className="absolute inset-0 bg-ink/40" onClick={onClose} aria-hidden="true" />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid={testId}
        className="relative flex h-full max-h-[calc(100dvh-2rem)] w-full max-w-7xl flex-col overflow-hidden overscroll-contain rounded-xl border border-line bg-surface shadow-xl lg:max-h-[calc(100dvh-4rem)]"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-6 py-3">
          <h2 id={titleId} className="truncate text-base font-bold">
            {title}
          </h2>
          <button
            type="button"
            aria-label="Close"
            title="Close (Esc)"
            onClick={onClose}
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-2"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      </div>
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

export { MenuButton, Popover } from './menus.js';
