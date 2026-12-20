import { Copy, Download, LifeBuoy } from 'lucide-react';
import {
  supportProblemSummary,
  supportReportText,
  type SupportDeskResponse,
  type SupportProblemPortal
} from '../../../../shared/supportDesk';
import { Button, useToast } from '../../../ui';

/** Copy / save for the Support Desk report (DR-6): `portalId` limits it to one portal, none means every portal. */
export function useSupportReportActions(desk: SupportDeskResponse) {
  const toast = useToast();
  const text = (portalId?: string) => supportReportText(desk.problems, desk.contact, new Date(), portalId);
  const copy = async (portalId?: string) => {
    try {
      await navigator.clipboard.writeText(text(portalId));
      toast.info(
        desk.contact
          ? `Details copied. Send them to: ${desk.contact}`
          : 'Details copied. Send them to the Support Desk.'
      );
    } catch {
      toast.error('Could not copy the details. Use Save problem report instead.');
    }
  };
  const save = (portalId?: string) => {
    const blob = new Blob([text(portalId)], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tender-tracker-problem-report${portalId ? `-${portalId}` : ''}-${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };
  return { copy, save };
}

/**
 * "Contact the Support Desk" notice (DR-6): the document problems the app could not fix, in plain words, with the
 * saved contact and buttons to copy or save the details. Shows nothing when there is no problem in its scope.
 */
export function SupportDeskNotice({ desk, portalId }: { desk: SupportDeskResponse; portalId?: string }) {
  const { copy, save } = useSupportReportActions(desk);
  const problems: SupportProblemPortal[] = portalId
    ? desk.problems.filter(p => p.portalId === portalId)
    : desk.problems;
  if (problems.length === 0) return null;
  return (
    <div
      role="group"
      aria-label="Contact the Support Desk"
      data-testid="support-desk-notice"
      className="mt-1.5 rounded-lg border border-danger/40 bg-danger-soft px-2.5 py-2 text-body-sm"
    >
      <p className="flex items-center gap-1.5 font-semibold text-danger">
        <LifeBuoy aria-hidden="true" className="h-4 w-4 shrink-0" />
        Contact the Support Desk
      </p>
      <ul className="mt-1 space-y-0.5 text-ink">
        {problems.map(p => (
          <li key={p.portalId}>{supportProblemSummary(p)}</li>
        ))}
      </ul>
      <p className="mt-1 text-xs text-ink-muted">
        {desk.contact ? `Support Desk: ${desk.contact}` : 'Add the Support Desk contact in Settings & data > General.'}
      </p>
      <div className="mt-1.5 flex flex-wrap gap-2">
        <Button size="sm" onClick={() => void copy(portalId)}>
          <Copy aria-hidden="true" className="h-3.5 w-3.5" />
          Copy details
        </Button>
        <Button size="sm" variant="ghost" onClick={() => save(portalId)}>
          <Download aria-hidden="true" className="h-3.5 w-3.5" />
          Save problem report
        </Button>
      </div>
    </div>
  );
}
