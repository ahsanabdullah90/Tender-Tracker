import { Keyboard } from 'lucide-react';
import { Button, Dialog } from '../../ui';

/** Inbox keyboard shortcuts. Every key listed here is handled in InboxScreen, except Ctrl+K (App, on every screen). */
export const INBOX_SHORTCUTS: { keys: string[]; action: string }[] = [
  { keys: ['J', '↓'], action: 'Next tender' },
  { keys: ['K', '↑'], action: 'Previous tender' },
  { keys: ['T'], action: 'Track this bid' },
  { keys: ['P'], action: 'Pass' },
  { keys: ['B'], action: 'Bookmark or remove bookmark' },
  { keys: ['O'], action: 'Open on portal' },
  { keys: ['/'], action: 'Search tenders' },
  { keys: ['Ctrl', 'K'], action: 'Open the command palette (any screen)' },
  { keys: ['?'], action: 'Show these shortcuts' },
  { keys: ['Esc'], action: 'Close a dialog, menu or the search box' }
];

const kbdClass = 'rounded border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-xs';

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Keyboard shortcuts"
      subtitle="Inbox"
      icon={
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent-soft text-accent">
          <Keyboard aria-hidden="true" className="h-5 w-5" />
        </div>
      }
      footer={
        <Button autoFocus onClick={onClose}>
          Done
        </Button>
      }
    >
      <table className="w-full text-left">
        <caption className="sr-only">Inbox keyboard shortcuts</caption>
        <thead>
          <tr className="text-xs text-ink-muted">
            <th scope="col" className="pb-2 font-semibold">
              Key
            </th>
            <th scope="col" className="pb-2 font-semibold">
              Action
            </th>
          </tr>
        </thead>
        <tbody>
          {INBOX_SHORTCUTS.map(s => (
            <tr key={s.action} className="border-t border-line">
              <td className="py-1.5 pr-4">
                <span className="flex gap-1">
                  {s.keys.map(k => (
                    <kbd key={k} className={kbdClass}>
                      {k}
                    </kbd>
                  ))}
                </span>
              </td>
              <td className="py-1.5">{s.action}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-3 text-xs text-ink-muted">Shortcuts pause while you type in a box or a dialog is open.</p>
    </Dialog>
  );
}
