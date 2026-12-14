import { useEffect } from 'react';
import type { OpportunityStatus, Tender } from '../../../shared/types';
import { isSafeHttpUrl } from '../../../shared/documentUtils';
import { useLatestRef } from '../../utils/hooks';
import { notifyEpadsOpen, resolvePortalLaunchUrl } from '../../utils/portalLinks';
import { useToast } from '../../ui';

export interface InboxKeyboardModel {
  /** True while a modal of the Inbox's own (Add tender) is open. */
  disabled: boolean;
  ordered: Tender[];
  selectedId: string | null;
  selected: Tender | null;
  onMove: (tender: Tender) => void;
  onAct: (tender: Tender, status: OpportunityStatus) => void;
  onToggleBookmark: (tenderId: string) => void;
  onFocusSearch: () => void;
  onOpenShortcuts: () => void;
}

/**
 * Inbox keyboard model: / search, ? shortcuts, j/k or arrows move, t track, p pass,
 * b bookmark, o open on the portal. One window listener always runs the latest handler;
 * keys are ignored inside dialogs and text fields and with Ctrl, Alt or Cmd held.
 */
export function useInboxKeyboard(model: InboxKeyboardModel) {
  const toast = useToast();
  const handleGlobalKey = (e: KeyboardEvent) => {
    const { disabled, ordered, selectedId, selected } = model;
    if (disabled || e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (
      (target instanceof Element && target.closest('[role="dialog"]')) ||
      document.querySelector('[role="dialog"][aria-modal="true"]')
    )
      return;
    const tag = target?.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;

    if (e.key === '/') {
      e.preventDefault();
      model.onFocusSearch();
      return;
    }

    if (e.key === '?') {
      e.preventDefault();
      model.onOpenShortcuts();
      return;
    }

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'j' || e.key === 'k') {
      e.preventDefault();
      const isDown = e.key === 'ArrowDown' || e.key === 'j';
      const i = ordered.findIndex(t => t.id === selectedId);
      const next = ordered[isDown ? i + 1 : i - 1];
      if (next) {
        model.onMove(next);
        const rowEl = document.querySelector(`[data-tender-id="${next.id}"]`) as HTMLElement | null;
        rowEl?.scrollIntoView?.({ block: 'nearest' });
      }
      return;
    }

    if (!selected) return;

    if (e.key === 't' || e.key === 'T') {
      e.preventDefault();
      model.onAct(selected, 'Under Review');
    } else if (e.key === 'p' || e.key === 'P') {
      e.preventDefault();
      model.onAct(selected, 'Passed');
    } else if (e.key === 'b' || e.key === 'B') {
      e.preventDefault();
      model.onToggleBookmark(selected.id);
    } else if ((e.key === 'o' || e.key === 'O') && isSafeHttpUrl(selected.direct_url)) {
      e.preventDefault();
      notifyEpadsOpen(selected.direct_url, selected.reference_no, toast);
      window.open(resolvePortalLaunchUrl(selected.direct_url), '_blank', 'noopener,noreferrer');
    }
  };
  const handleGlobalKeyRef = useLatestRef(handleGlobalKey);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => handleGlobalKeyRef.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleGlobalKeyRef]);
}
