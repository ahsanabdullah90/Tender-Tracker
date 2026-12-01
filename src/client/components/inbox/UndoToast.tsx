import { Undo2 } from 'lucide-react';
import type { OpportunityStatus, Tender } from '../../../shared/types';

export interface UndoToastProps {
  item: { tender: Tender; status: OpportunityStatus };
  onUndo: () => void;
}

/** Floating 6-second "Moved to …" toast with an Undo action after Track/Pass/Watch. */
export function UndoToast({ item, onUndo }: UndoToastProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-full border border-line bg-surface px-4 py-2.5 shadow-2xl"
    >
      <span className="text-xs font-semibold text-ink">
        Moved to {item.status}: "{item.tender.title.slice(0, 32)}..."
      </span>
      <button
        type="button"
        onClick={onUndo}
        aria-label="Undo"
        className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-accent px-3 py-1 text-xs font-bold text-accent-ink hover:brightness-110 shadow-sm"
      >
        <Undo2 className="h-3 w-3" />
        Undo
      </button>
    </div>
  );
}
