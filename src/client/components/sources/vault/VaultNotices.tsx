/** Firm Vault notices: status/error banner, statutory expiry warnings and the empty-vault get-started panel. */
import { Plus, ShieldAlert } from 'lucide-react';
import type { KnowledgeCard } from '../../../../shared/types';
import { Button, Panel } from '../../../ui';

const ERROR_MESSAGE_PATTERN = /fail|error|could not|exceeds|must|first|enter/i;

export function VaultMessageBanner({ message, onDismiss }: { message: string | null; onDismiss: () => void }) {
  if (!message) return null;
  return (
    <div
      role={ERROR_MESSAGE_PATTERN.test(message) ? 'alert' : 'status'}
      className={`flex items-center justify-between rounded-lg px-4 py-2.5 text-sm font-medium ${
        ERROR_MESSAGE_PATTERN.test(message) ? 'bg-danger-soft text-danger' : 'bg-accent-soft text-accent'
      }`}
    >
      <span>{message}</span>
      <button type="button" onClick={onDismiss} className="cursor-pointer text-xs font-semibold underline">
        Dismiss
      </button>
    </div>
  );
}

export function ExpiryWarningsBanner({ warnings }: { warnings: Array<KnowledgeCard & { is_expired: boolean }> }) {
  if (warnings.length === 0) return null;
  return (
    <div className="rounded-lg border border-warn/30 bg-warn-soft px-4 py-3 text-xs text-warn">
      <div className="flex items-center gap-2 font-semibold">
        <ShieldAlert className="h-4 w-4 shrink-0" />
        <span>{warnings.length} statutory certificate(s) expired or expiring within 30 days</span>
      </div>
      <ul className="mt-1 list-disc pl-6">
        {warnings.map(w => (
          <li key={w.id}>
            {w.title} ({w.is_expired ? 'Expired' : `Expires ${w.valid_until}`})
          </li>
        ))}
      </ul>
    </div>
  );
}

const START_STEPS = [
  {
    title: 'Add your company',
    body: 'Legal name, NTN, SECP and PEC/PSEB registrations, logo and letterhead. Add JV partners the same way.'
  },
  {
    title: 'Upload past proposals, CVs and certificates',
    body: 'Each file is read and indexed so Proposal Studio can reuse your own wording when it drafts.'
  },
  {
    title: 'Check the facts and verify them',
    body: 'Extract facts from a document or add them by hand. Only verified facts count in Gap analysis, which compares what a tender asks for with what your firm can prove.'
  }
];

export function VaultGetStarted({ onAddCompany }: { onAddCompany: () => void }) {
  return (
    <Panel className="p-6">
      <h2 className="text-lg font-bold">Start by adding your company</h2>
      <p className="mt-1 max-w-2xl text-ink-muted">
        The Firm Vault holds what your firm can prove. Gap analysis checks each tender against it, and Proposal Studio
        drafts from it.
      </p>
      <ol data-testid="vault-get-started" className="mt-5 grid gap-4 md:grid-cols-3">
        {START_STEPS.map((step, i) => (
          <li key={step.title} className="flex gap-3 rounded-lg border border-line bg-surface-2 p-4">
            <span
              aria-hidden="true"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft font-mono text-sm font-bold text-accent"
            >
              {i + 1}
            </span>
            <div>
              <div className="font-semibold text-ink">{step.title}</div>
              <p className="mt-1 text-body-sm text-ink-muted">{step.body}</p>
            </div>
          </li>
        ))}
      </ol>
      <Button variant="primary" className="mt-5" onClick={onAddCompany}>
        <Plus className="h-4 w-4" />
        Add company
      </Button>
    </Panel>
  );
}
