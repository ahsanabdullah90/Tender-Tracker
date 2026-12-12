import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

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

  // The menu is placed with fixed viewport coordinates so a scrolling or clipping parent (the
  // tender popup, a Pipeline column) can never cut it off. It stays inside the window and opens
  // upwards when there is no room below.
  const [pos, setPos] = useState<React.CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    // place() runs before paint, so a position kept from an earlier opening never shows.
    const place = () => {
      const trigger = document.getElementById(triggerId);
      const menu = document.getElementById(menuId);
      if (!trigger || !menu) return;
      const t = trigger.getBoundingClientRect();
      const w = menu.offsetWidth;
      const h = menu.offsetHeight;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const gap = 8;
      const wantLeft = align === 'end' ? t.right - w : t.left;
      const left = Math.max(gap, Math.min(wantLeft, vw - w - gap));
      const below = t.bottom + gap;
      const top = below + h > vh - gap && t.top - gap - h >= gap ? t.top - gap - h : below;
      setPos({ position: 'fixed', top, left, maxHeight: vh - top - gap, overflowY: 'auto' });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, align, triggerId, menuId]);

  useEffect(() => {
    if (!open) return;
    const list = Array.from(document.getElementById(menuId)?.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR) ?? []);
    (focusEdge === 'last' ? list[list.length - 1] : list[0])?.focus({ preventScroll: true });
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
          style={pos ?? { position: 'fixed', top: 0, left: 0, opacity: 0 }}
          className={`z-[60] rounded-xl border border-line bg-surface p-1.5 shadow-lg ${menuClassName}`}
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
