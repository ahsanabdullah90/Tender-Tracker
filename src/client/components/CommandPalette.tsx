import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Building2,
  FileText,
  Globe,
  HeartPulse,
  Inbox,
  Kanban,
  LayoutDashboard,
  Monitor,
  Moon,
  RefreshCw,
  ScanSearch,
  Search,
  Settings,
  SlidersHorizontal,
  Sun,
  Type
} from 'lucide-react';
import type { Tender } from '../../shared/types';
import { DISPLAY_SIZES, type DisplaySize, setDisplaySize } from '../displaySize';
import type { ThemePref } from '../theme';
import { useEscape, useModalFocusTrap } from '../ui';
import { apiJson } from '../utils/apiClient';
import type { Section } from './AppShell';
import { SECTION_LABEL_CLASS } from '../ui/panels';

/** One action in the palette. `keywords` are extra words that should find it. */
export interface PaletteCommand {
  id: string;
  group: 'Go to' | 'Scan' | 'Appearance';
  label: string;
  keywords?: string;
  icon: ReactNode;
  run: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (section: Section) => void;
  onRunScan: () => void;
  onRunDeepScan: () => void;
  onThemePref: (pref: ThemePref) => void;
  onOpenTender: (id: string) => void;
  scanning?: boolean;
}

const iconClass = 'h-4 w-4 shrink-0';

/** Sections, scans, theme and display size, in the order they are listed. */
export function buildCommands(p: Omit<CommandPaletteProps, 'open' | 'onClose' | 'onOpenTender'>): PaletteCommand[] {
  const go = (section: Section, label: string, icon: ReactNode, keywords = ''): PaletteCommand => ({
    id: `go-${section}`,
    group: 'Go to',
    label,
    keywords,
    icon,
    run: () => p.onNavigate(section)
  });
  const commands: PaletteCommand[] = [
    go('today', 'Today', <LayoutDashboard className={iconClass} />, 'home dashboard start'),
    go('inbox', 'Inbox', <Inbox className={iconClass} />, 'new tenders unread'),
    go('pipeline', 'Pipeline', <Kanban className={iconClass} />, 'board gantt bids'),
    go('studio', 'Proposal Studio', <FileText className={iconClass} />, 'proposal draft word excel bid workspace'),
    go('vault', 'Firm Vault', <Building2 className={iconClass} />, 'company documents certificates'),
    go('portals', 'Portals', <Globe className={iconClass} />, 'sources websites'),
    go('keywords', 'Keywords', <SlidersHorizontal className={iconClass} />, 'domains tracks words'),
    go('health', 'Health', <HeartPulse className={iconClass} />, 'status working problems disk database check'),
    go('tasks', 'Background tasks', <Activity className={iconClass} />, 'jobs worker progress sync'),
    go(
      'settings',
      'Settings & data',
      <Settings className={iconClass} />,
      'preferences backup export ai tools claude deepseek gemini'
    ),
    {
      id: 'scan-now',
      group: 'Scan',
      label: p.scanning ? 'Scan now (a scan is running)' : 'Scan now',
      keywords: 'refresh check portals',
      icon: <RefreshCw className={iconClass} />,
      run: p.onRunScan
    },
    {
      id: 'scan-deep',
      group: 'Scan',
      label: 'Deep scan',
      keywords: 'archive older pages',
      icon: <ScanSearch className={iconClass} />,
      run: p.onRunDeepScan
    }
  ];
  const themes: { pref: ThemePref; label: string; icon: ReactNode }[] = [
    { pref: 'system', label: 'Theme: System', icon: <Monitor className={iconClass} /> },
    { pref: 'light', label: 'Theme: Light', icon: <Sun className={iconClass} /> },
    { pref: 'dark', label: 'Theme: Dark', icon: <Moon className={iconClass} /> }
  ];
  for (const t of themes) {
    commands.push({
      id: `theme-${t.pref}`,
      group: 'Appearance',
      label: t.label,
      keywords: 'colour color mode',
      icon: t.icon,
      run: () => p.onThemePref(t.pref)
    });
  }
  for (const s of DISPLAY_SIZES) {
    commands.push({
      id: `size-${s.id}`,
      group: 'Appearance',
      label: `Display size: ${s.label}`,
      keywords: `text zoom bigger smaller ${s.hint}`,
      icon: <Type className={iconClass} />,
      run: () => setDisplaySize(s.id as DisplaySize)
    });
  }
  return commands;
}

/** Every word typed must appear in the label or keywords (case-insensitive). */
export function filterCommands(commands: PaletteCommand[], query: string): PaletteCommand[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return commands;
  return commands.filter(c => {
    const hay = `${c.group} ${c.label} ${c.keywords ?? ''}`.toLowerCase();
    return words.every(w => hay.includes(w));
  });
}

export const TENDER_RESULT_LIMIT = 8;
const MIN_TENDER_QUERY = 2;

interface Option {
  id: string;
  group: string;
  label: string;
  detail?: string;
  icon: ReactNode;
  run: () => void;
}

/**
 * Ctrl+K command palette. A combobox (the search box) controls a listbox of commands and matching
 * tenders; arrow keys move the active option, Enter runs it, Escape closes and returns focus.
 */
export function CommandPalette(props: CommandPaletteProps) {
  const { open, onClose } = props;
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [tenders, setTenders] = useState<Tender[]>([]);
  const [searching, setSearching] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const baseId = useId();
  const listId = `${baseId}-list`;
  useEscape(open, onClose);
  useModalFocusTrap(open, dialogRef);

  const trimmed = query.trim();
  const tenderQuery = trimmed.length >= MIN_TENDER_QUERY ? trimmed : '';

  // Tender search: debounced, aborts stale requests, keeps the first few matches.
  useEffect(() => {
    if (!open || !tenderQuery) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setSearching(true);
      apiJson<Tender[]>(
        `/api/tenders?search=${encodeURIComponent(tenderQuery)}&limit=${TENDER_RESULT_LIMIT}&fields=summary`,
        { signal: controller.signal }
      )
        .then(rows => setTenders(Array.isArray(rows) ? rows.slice(0, TENDER_RESULT_LIMIT) : []))
        .catch(() => {
          /* aborted or offline: the commands still work */
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, tenderQuery]);

  const { onNavigate, onRunScan, onRunDeepScan, onThemePref, onOpenTender, scanning } = props;
  const commands = useMemo(
    () => buildCommands({ onNavigate, onRunScan, onRunDeepScan, onThemePref, scanning }),
    [onNavigate, onRunScan, onRunDeepScan, onThemePref, scanning]
  );

  const options: Option[] = useMemo(() => {
    const cmd = filterCommands(commands, query).map(c => ({ ...c }));
    const found = tenderQuery
      ? tenders.map(t => ({
          id: `tender-${t.id}`,
          group: 'Tenders',
          label: t.title,
          detail: [t.reference_no, t.organization].filter(Boolean).join(' · '),
          icon: <FileText className={iconClass} />,
          run: () => onOpenTender(t.id)
        }))
      : [];
    return [...cmd, ...found];
  }, [commands, query, tenderQuery, tenders, onOpenTender]);

  const activeIndex = options.length === 0 ? -1 : Math.min(active, options.length - 1);
  const activeId = activeIndex >= 0 ? `${baseId}-opt-${activeIndex}` : undefined;

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId]);

  if (!open) return null;

  const runOption = (o: Option) => {
    onClose();
    o.run();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (options.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((activeIndex + 1) % options.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((activeIndex - 1 + options.length) % options.length);
    } else if (e.key === 'Home' && e.ctrlKey) {
      e.preventDefault();
      setActive(0);
    } else if (e.key === 'End' && e.ctrlKey) {
      e.preventDefault();
      setActive(options.length - 1);
    } else if (e.key === 'Enter' && activeIndex >= 0) {
      e.preventDefault();
      runOption(options[activeIndex]);
    }
  };

  const groups: { name: string; items: { option: Option; index: number }[] }[] = [];
  options.forEach((option, index) => {
    const g = groups.find(x => x.name === option.group);
    if (g) g.items.push({ option, index });
    else groups.push({ name: option.group, items: [{ option, index }] });
  });

  const status = !trimmed
    ? `${options.length} commands`
    : tenderQuery && searching
      ? 'Searching tenders…'
      : `${options.length} result${options.length === 1 ? '' : 's'}`;

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center p-4 pt-[12vh]">
      <div className="absolute inset-0 bg-ink/40" onClick={onClose} aria-hidden="true" />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="relative flex max-h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-xl"
      >
        <div className="flex items-center gap-2 border-b border-line px-4">
          <Search aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-muted" />
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeId}
            aria-label="Type a command or search tenders"
            placeholder="Type a command, or a tender title or reference…"
            value={query}
            onChange={e => {
              setQuery(e.target.value);
              setActive(0);
              if (e.target.value.trim().length < MIN_TENDER_QUERY) setTenders([]);
            }}
            onKeyDown={onKeyDown}
            className="h-12 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-ink-muted"
          />
          <kbd className="rounded border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-2xs text-ink-muted">
            Esc
          </kbd>
        </div>

        <ul id={listId} role="listbox" aria-label="Commands and tenders" className="overflow-y-auto p-2">
          {groups.map(g => (
            <li key={g.name} role="presentation">
              <div
                id={`${baseId}-group-${g.name.replace(/\W+/g, '')}`}
                className={`px-2 pb-1 pt-2 ${SECTION_LABEL_CLASS}`}
                aria-hidden="true"
              >
                {g.name}
              </div>
              <ul role="group" aria-labelledby={`${baseId}-group-${g.name.replace(/\W+/g, '')}`}>
                {g.items.map(({ option, index }) => {
                  const on = index === activeIndex;
                  return (
                    <li
                      key={option.id}
                      id={`${baseId}-opt-${index}`}
                      role="option"
                      aria-selected={on}
                      onMouseMove={() => {
                        if (!on) setActive(index);
                      }}
                      onClick={() => runOption(option)}
                      className={`flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-sm ${
                        on ? 'bg-accent-soft text-accent' : 'text-ink'
                      }`}
                    >
                      <span aria-hidden="true" className={on ? 'text-accent' : 'text-ink-muted'}>
                        {option.icon}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{option.label}</span>
                        {option.detail && (
                          <span className="block truncate font-mono text-2xs text-ink-muted">{option.detail}</span>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ul>
        {options.length === 0 && (
          <p className="px-4 pb-6 pt-4 text-center text-sm text-ink-muted">
            {searching ? 'Searching tenders…' : 'Nothing matches. Try a different word.'}
          </p>
        )}
        <div className="border-t border-line px-4 py-2 text-2xs text-ink-muted">
          <span role="status" aria-live="polite">
            {status}
          </span>
          <span aria-hidden="true"> · ↑↓ to move · Enter to run</span>
        </div>
      </div>
    </div>
  );
}
