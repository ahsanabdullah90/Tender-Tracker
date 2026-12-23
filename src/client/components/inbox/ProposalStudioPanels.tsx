import { AlertTriangle, Check, Copy, Download, FolderUp, Sparkles } from 'lucide-react';
import type { ProposalDraft, Tender } from '../../../shared/types';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';
import { ProposalDraftActions } from './ProposalDraftActions';
import { withProfileQuery } from '../../utils/profileContext';

export type PromoteCardType = 'methodology_block' | 'project_credential' | 'text_block';

export interface RedraftResult {
  sectionHeading: string;
  markdown: string;
  citations: string[];
  mode: 'ai' | 'deterministic';
  snippetFilename: string;
}

interface ProposalDraftsListProps {
  drafts: ProposalDraft[];
  tender: Tender;
  busyPack: string | null;
  promoteCardType: PromoteCardType;
  onPromoteCardTypeChange: (value: PromoteCardType) => void;
  onApproveOutline: (draft: ProposalDraft) => void;
  onCreateWorkingCopy: (draftId: string) => void;
  onExportOneDrive?: (draft: ProposalDraft) => void;
  onPromote: (draft: ProposalDraft) => void;
  onDraftDeleted: (message: string) => void;
}

/** Generated versions list with outline approval, download links, working-copy hand-off and vault promotion. */
export function ProposalDraftsList({
  drafts,
  tender,
  busyPack,
  promoteCardType,
  onPromoteCardTypeChange,
  onApproveOutline,
  onCreateWorkingCopy,
  onExportOneDrive,
  onPromote,
  onDraftDeleted
}: ProposalDraftsListProps) {
  return (
    <div className="divide-y divide-line rounded-lg border border-line bg-surface">
      {drafts.map(d => (
        <div key={d.id} className="space-y-1.5 px-3 py-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-bold text-ink">{d.title}</span>
              <Chip>v{d.version}</Chip>
              <Chip tone={d.status === 'submitted' ? 'ok' : 'neutral'}>{d.status}</Chip>
              {Boolean(d.is_stale) && (
                <Chip tone="warn">
                  <AlertTriangle className="h-3 w-3" /> Stale{d.stale_reason ? `: ${d.stale_reason}` : ''}
                </Chip>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {!d.outline_approved && d.pack_type === 'custom_document' && (
                <Button size="sm" variant="primary" disabled={busyPack === d.id} onClick={() => onApproveOutline(d)}>
                  <Check className="h-3.5 w-3.5" />
                  Approve Outline & Build .docx
                </Button>
              )}
              {d.docx_path && (
                <>
                  <a
                    href={withProfileQuery(`/api/proposals/drafts/${d.id}/download?kind=docx`)}
                    className="inline-flex h-7 items-center gap-1 rounded border border-line px-2 font-semibold hover:bg-surface-2"
                  >
                    <Download className="h-3 w-3" /> .docx
                  </a>
                  <Button size="sm" variant="secondary" onClick={() => onCreateWorkingCopy(d.id)}>
                    {d.working_docx_path ? 'Working copy ready' : 'Create -WORKING.docx'}
                  </Button>
                  {d.working_docx_path && (
                    <a
                      href={withProfileQuery(`/api/proposals/drafts/${d.id}/download?kind=working`)}
                      className="inline-flex h-7 items-center gap-1 rounded border border-accent/40 bg-accent-soft px-2 font-semibold text-accent"
                    >
                      <Download className="h-3 w-3" /> -WORKING.docx
                    </a>
                  )}
                  {(tender.pipeline_status === 'Won' || tender.pipeline_status === 'Submitted') && (
                    <>
                      <select
                        aria-label="Promote card type"
                        value={promoteCardType}
                        onChange={e => onPromoteCardTypeChange(e.target.value as PromoteCardType)}
                        className="h-7 rounded border border-line bg-surface px-1.5 text-xs text-ink"
                      >
                        <option value="methodology_block">Methodology block</option>
                        <option value="project_credential">Project credential</option>
                        <option value="text_block">Approved text (library)</option>
                      </select>
                      <Button size="sm" variant="secondary" disabled={busyPack !== null} onClick={() => onPromote(d)}>
                        {busyPack === `promote:${d.id}` ? 'Promoting…' : 'Promote to Vault'}
                      </Button>
                    </>
                  )}
                </>
              )}
              {d.xlsx_path && (
                <a
                  href={withProfileQuery(`/api/proposals/drafts/${d.id}/download?kind=xlsx`)}
                  className="inline-flex h-7 items-center gap-1 rounded border border-ok/40 bg-ok-soft px-2 font-semibold text-ok"
                >
                  <Download className="h-3 w-3" /> A4 .xlsx
                </a>
              )}
              {onExportOneDrive && (d.docx_path || d.xlsx_path) && (
                <Button size="sm" variant="secondary" disabled={busyPack !== null} onClick={() => onExportOneDrive(d)}>
                  <FolderUp className="h-3 w-3" />
                  {busyPack === `onedrive:${d.id}` ? 'Saving…' : 'Save Pack to OneDrive Folder'}
                </Button>
              )}
              <ProposalDraftActions draft={d} onDeleted={onDraftDeleted} />
            </div>
          </div>
          {!d.outline_approved && d.outline_json && (
            <ul className="list-disc pl-5 text-ink-muted">
              {d.outline_json.map((sec, idx) => (
                <li key={idx}>
                  <strong>{sec.heading}:</strong> {sec.notes}
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}

interface ProposalRedraftPanelProps {
  tenderId: string;
  busyPack: string | null;
  heading: string;
  onHeadingChange: (value: string) => void;
  instructions: string;
  onInstructionsChange: (value: string) => void;
  currentText: string;
  onCurrentTextChange: (value: string) => void;
  result: RedraftResult | null;
  copiedSnippet: boolean;
  onCopied: () => void;
  onRedraft: () => void;
}

/** Section-level AI redrafting form with the paste-in Markdown snippet result and its copy/download actions. */
export function ProposalRedraftPanel({
  tenderId,
  busyPack,
  heading,
  onHeadingChange,
  instructions,
  onInstructionsChange,
  currentText,
  onCurrentTextChange,
  result,
  copiedSnippet,
  onCopied,
  onRedraft
}: ProposalRedraftPanelProps) {
  return (
    <div className="space-y-2.5 rounded-lg border border-line bg-surface p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-ink">
          <Sparkles className="h-3.5 w-3.5 text-accent" />
          <span>Redraft a section to paste in</span>
        </div>
        <span className="text-2xs text-ink-muted">Never modifies -WORKING.docx</span>
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        <input
          aria-label="Section heading"
          list="proposal-section-presets"
          value={heading}
          onChange={e => onHeadingChange(e.target.value)}
          placeholder="Section heading"
          className={FIELD_INPUT_CLASS}
        />
        <datalist id="proposal-section-presets">
          <option value="Approach & Methodology" />
          <option value="Executive Summary" />
          <option value="Team Composition & Key Experts" />
          <option value="Quality & HSE Management" />
          <option value="Risk Mitigation Plan" />
        </datalist>
        <input
          aria-label="Redraft instructions"
          value={instructions}
          onChange={e => onInstructionsChange(e.target.value)}
          placeholder="Instructions (e.g. Emphasize solar O&M SLAs and JV capacity)"
          className={`${FIELD_INPUT_CLASS} sm:col-span-2`}
        />
      </div>

      <textarea
        aria-label="Existing section text (optional)"
        rows={2}
        value={currentText}
        onChange={e => onCurrentTextChange(e.target.value)}
        placeholder="Optional: paste existing section text to refine…"
        className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink outline-none focus:border-accent"
      />

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          disabled={busyPack !== null || !heading.trim() || !instructions.trim()}
          onClick={onRedraft}
        >
          <Sparkles className="h-3.5 w-3.5 text-accent" />
          {busyPack === 'redraft' ? 'Redrafting…' : 'Redraft section'}
        </Button>
      </div>

      {result && (
        <div className="space-y-2 rounded-lg border border-line bg-surface-2/60 p-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-ink">
              <span>{result.sectionHeading}</span>
              <Chip>{result.mode}</Chip>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  void navigator.clipboard?.writeText?.(result.markdown);
                  onCopied();
                }}
              >
                <Copy className="h-3 w-3" />
                {copiedSnippet ? 'Copied' : 'Copy Markdown'}
              </Button>
              <a
                href={withProfileQuery(
                  `/api/proposals/${tenderId}/snippets/${encodeURIComponent(result.snippetFilename)}`
                )}
                className="inline-flex h-7 items-center gap-1 rounded border border-line bg-surface px-2 font-semibold hover:bg-surface-2"
              >
                <Download className="h-3 w-3" /> Snippet .docx
              </a>
            </div>
          </div>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-line bg-surface p-2 font-mono text-2xs text-ink">
            {result.markdown}
          </pre>
        </div>
      )}
    </div>
  );
}
