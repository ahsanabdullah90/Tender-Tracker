import React from 'react';
import { RotateCw, TriangleAlert } from 'lucide-react';
import { Button, EmptyState, Panel } from './index';

/** The empty value every stat tile shows when there is nothing to count or value yet. */
export const EMPTY_VALUE = '—';

/**
 * One figure with a label and an optional hint line, used by Today and Pipeline so both show
 * figures the same way. With `onClick` the whole tile is a button.
 */
export function StatTile({
  label,
  value,
  hint,
  hintTitle,
  tone,
  onClick,
  valueTestId,
  hintTestId,
  compactValue = false
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  hintTitle?: string;
  tone?: 'danger' | 'warn';
  onClick?: () => void;
  valueTestId?: string;
  hintTestId?: string;
  /** Smaller, truncated value for words rather than numbers (e.g. a group name). */
  compactValue?: boolean;
}) {
  const toneClass = tone === 'danger' ? 'text-danger' : tone === 'warn' ? 'text-warn' : '';
  const body = (
    <>
      <div className="text-xs font-semibold text-ink-muted">{label}</div>
      <div
        className={`mt-1 ${compactValue ? 'truncate text-sm' : 'font-mono text-lg'} font-bold ${toneClass}`}
        data-testid={valueTestId}
      >
        {value}
      </div>
      {hint !== undefined && (
        <div className="text-2xs text-ink-muted" title={hintTitle} data-testid={hintTestId}>
          {hint}
        </div>
      )}
    </>
  );
  return onClick ? (
    <button
      type="button"
      onClick={onClick}
      className="min-w-0 cursor-pointer rounded-lg border border-line bg-surface p-3 text-left hover:bg-surface-2"
    >
      {body}
    </button>
  ) : (
    <div className="min-w-0 rounded-lg border border-line bg-surface p-3">{body}</div>
  );
}

/** "Couldn't load …" with a Retry button, shared by Today, Inbox and Pipeline. */
export function LoadErrorPanel({
  title,
  message,
  onRetry
}: {
  title: string;
  message?: string | null;
  onRetry?: () => void;
}) {
  const hint = 'Check that Tender Tracker is still running, then try again.';
  return (
    <Panel>
      <EmptyState
        icon={<TriangleAlert className="h-8 w-8 text-danger" />}
        title={title}
        body={message ? `${message} ${hint}` : hint}
        action={
          onRetry ? (
            <Button variant="primary" onClick={onRetry}>
              <RotateCw className="h-4 w-4" />
              Retry
            </Button>
          ) : undefined
        }
      />
    </Panel>
  );
}

/**
 * An inline message box: `danger` for errors (role alert), `info` and `ok` for confirmations
 * (role status). With `onDismiss` it gets a Dismiss button. Use it instead of hand-written
 * `bg-danger-soft` blocks so every notice looks and reads the same.
 */
export function Notice({
  tone = 'info',
  children,
  onDismiss,
  className = '',
  testId
}: {
  tone?: 'danger' | 'warn' | 'info' | 'ok';
  children: React.ReactNode;
  onDismiss?: () => void;
  className?: string;
  testId?: string;
}) {
  const toneClass =
    tone === 'danger'
      ? 'bg-danger-soft text-danger'
      : tone === 'warn'
        ? 'bg-warn-soft text-warn'
        : tone === 'ok'
          ? 'bg-ok-soft text-ok'
          : 'bg-accent-soft text-accent';
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      data-testid={testId}
      className={`flex items-center justify-between gap-3 rounded-lg px-4 py-3 text-sm font-medium ${toneClass} ${className}`}
    >
      <span className="min-w-0">{children}</span>
      {onDismiss && (
        <button type="button" onClick={onDismiss} className="shrink-0 cursor-pointer text-sm font-semibold underline">
          Dismiss
        </button>
      )}
    </div>
  );
}

/**
 * The one style for small section labels inside panels, lists and menus (sentence case, not
 * all caps). Use it instead of pasting the classes, so every label changes together.
 */
export const SECTION_LABEL_CLASS = 'text-xs font-semibold text-ink-muted';
