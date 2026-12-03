import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useLatestRef } from '../utils/hooks';

/** Overlay primitives: Escape stack, focus trap, Dialog, SlideOver, Flyout, MenuButton and Popover. */

export const escapeModalStack: symbol[] = [];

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
        className="relative flex max-h-[calc(100dvh-2rem)] w-full max-w-md flex-col overscroll-contain rounded-xl border border-line bg-surface shadow-xl"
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

export const FOCUSABLE_SELECTOR =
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

export const MENU_ITEM_SELECTOR = '[role="menuitem"]:not([aria-disabled="true"])';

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
