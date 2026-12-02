import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  Lock,
  RefreshCw,
  Sparkles
} from 'lucide-react';
import type {
  ProposalDraft,
  ProposalPackType,
  ProposalSnapshot,
  RfpPrescribedForm,
  Tender
} from '../../../shared/types';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { useLatestRef } from '../../utils/hooks';
import { asErrorLike } from '../../../shared/errors.js';

interface ProposalStudioSectionProps {
  tender: Tender;
}

const PACK_OPTIONS: Array<{ type: ProposalPackType; label: string }> = [
  { type: 'pack1_gonogo', label: 'Pack 1: Go/No-Go & Compliance' },
  { type: 'pack2_queries', label: 'Pack 2: Pre-Bid Queries' },
  { type: 'pack3_technical', label: 'Pack 3: Technical Proposal' },
  { type: 'pack4_declarations', label: 'Pack 4: Submission & Declarations' },
  { type: 'financial_framework', label: 'Financial framework (A4 Excel)' }
];

export function ProposalStudioSection({ tender }: ProposalStudioSectionProps) {
  const [forms, setForms] = useState<RfpPrescribedForm[]>([]);
  const [drafts, setDrafts] = useState<ProposalDraft[]>([]);
  const [snapshots, setSnapshots] = useState<ProposalSnapshot[]>([]);
  const [busyPack, setBusyPack] = useState<string | null>(null);
  const [detectingForms, setDetectingForms] = useState(false);
  const [customTitle, setCustomTitle] = useState('');
  const [customTopic, setCustomTopic] = useState('');
  const [promoteCardType, setPromoteCardType] = useState<'methodology_block' | 'project_credential'>(
    'methodology_block'
  );
  const [redraftHeading, setRedraftHeading] = useState('Approach & Methodology');
  const [redraftInstructions, setRedraftInstructions] = useState('');
  const [redraftCurrentText, setRedraftCurrentText] = useState('');
  const [redraftResult, setRedraftResult] = useState<{
    sectionHeading: string;
    markdown: string;
    citations: string[];
    mode: 'ai' | 'deterministic';
    snippetFilename: string;
  } | null>(null);
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const activeTenderIdRef = useLatestRef(tender.id);

  const load = useCallback(
    async (expectedTenderId: string = tender.id) => {
      try {
        const data = await apiJson<{
          forms: RfpPrescribedForm[];
          drafts: ProposalDraft[];
          snapshots: ProposalSnapshot[];
        }>(`/api/proposals/${expectedTenderId}`);
        if (activeTenderIdRef.current !== expectedTenderId) return;
        setForms(data.forms || []);
        setDrafts(data.drafts || []);
        setSnapshots(data.snapshots || []);
      } catch {
        // Ignore initial load error
      }
    },
    [tender.id, activeTenderIdRef]
  );

  // Per-tender state starts empty: Detail remounts this section with key={tender.id}.
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
    void load(tender.id);
  }, [load, tender.id]);

  const handleDetectForms = async () => {
    const targetId = tender.id;
    setDetectingForms(true);
    setMessage(null);
    try {
      const res = await apiMutate<{ forms: RfpPrescribedForm[] }>(`/api/proposals/${targetId}/forms/detect`, 'POST');
      if (activeTenderIdRef.current !== targetId) return;
      setForms(res.forms || []);
      setMessage(`Detected ${res.forms?.length || 0} prescribed RFP form(s).`);
    } catch {
      if (activeTenderIdRef.current === targetId) setMessage('Could not scan for prescribed RFP forms.');
    } finally {
      if (activeTenderIdRef.current === targetId) setDetectingForms(false);
    }
  };

  const handleGeneratePack = async (packType: ProposalPackType) => {
    const targetId = tender.id;
    setBusyPack(packType);
    setMessage(null);
    try {
      const res = await apiMutate<{ draft: ProposalDraft }>(`/api/proposals/${targetId}/generate`, 'POST', {
        packType
      });
      if (activeTenderIdRef.current !== targetId) return;
      setMessage(`Generated v${res.draft.version} of "${res.draft.title}".`);
      await load(targetId);
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      if (activeTenderIdRef.current === targetId) setMessage(err?.message || 'Generation failed.');
    } finally {
      if (activeTenderIdRef.current === targetId) setBusyPack(null);
    }
  };

  const handleCreateWorkingCopy = async (draftId: string) => {
    const targetId = tender.id;
    try {
      const res = await apiMutate<{ created: boolean; draft: ProposalDraft }>(
        `/api/proposals/drafts/${draftId}/working-copy`,
        'POST'
      );
      if (activeTenderIdRef.current !== targetId) return;
      setMessage(
        res.created
          ? 'Created safe -WORKING.docx copy (future regenerations will never overwrite your Word edits).'
          : 'Existing -WORKING.docx preserved untouched.'
      );
      await load(targetId);
    } catch {
      if (activeTenderIdRef.current === targetId) setMessage('Could not create -WORKING.docx copy.');
    }
  };

  const handleCreateOutline = async () => {
    if (!customTitle.trim() || !customTopic.trim()) return;
    const targetId = tender.id;
    setBusyPack('custom_outline');
    try {
      await apiMutate(`/api/proposals/${targetId}/custom-outline`, 'POST', {
        title: customTitle.trim(),
        topic: customTopic.trim()
      });
      if (activeTenderIdRef.current !== targetId) return;
      setCustomTitle('');
      setCustomTopic('');
      setMessage('Custom document outline created. Approve outline to build .docx on letterhead.');
      await load(targetId);
    } catch {
      if (activeTenderIdRef.current === targetId) setMessage('Could not create custom outline.');
    } finally {
      if (activeTenderIdRef.current === targetId) setBusyPack(null);
    }
  };

  const handleApproveOutline = async (draft: ProposalDraft) => {
    const targetId = tender.id;
    setBusyPack(draft.id);
    try {
      await apiMutate(`/api/proposals/drafts/${draft.id}/approve-outline`, 'POST', {
        outline: draft.outline_json || []
      });
      if (activeTenderIdRef.current !== targetId) return;
      setMessage(`Built custom Word document "${draft.title}" on letterhead.`);
      await load(targetId);
    } catch {
      if (activeTenderIdRef.current === targetId) setMessage('Could not build custom document.');
    } finally {
      if (activeTenderIdRef.current === targetId) setBusyPack(null);
    }
  };

  const handleFreezeSnapshot = async () => {
    const targetId = tender.id;
    setBusyPack('snapshot');
    try {
      const res = await apiMutate<{ snapshot: ProposalSnapshot }>(`/api/proposals/${targetId}/snapshot`, 'POST');
      if (activeTenderIdRef.current !== targetId) return;
      setMessage(`Recorded immutable SHA-256 snapshot (${res.snapshot.files.length} file(s)).`);
      await load(targetId);
    } catch {
      if (activeTenderIdRef.current === targetId) setMessage('Could not freeze snapshot.');
    } finally {
      if (activeTenderIdRef.current === targetId) setBusyPack(null);
    }
  };

  const handlePromoteDraft = async (draft: ProposalDraft) => {
    const targetId = tender.id;
    setBusyPack(`promote:${draft.id}`);
    try {
      const res = await apiMutate<{ card: { title: string } }>(
        `/api/proposals/drafts/${draft.id}/promote-to-vault`,
        'POST',
        { cardType: promoteCardType }
      );
      if (activeTenderIdRef.current !== targetId) return;
      setMessage(`Promoted "${res.card.title}" to Firm Vault (unverified). Review and verify in Sources → Firm Vault.`);
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      if (activeTenderIdRef.current === targetId) {
        setMessage(err?.message || 'Could not promote proposal draft to Firm Vault.');
      }
    } finally {
      if (activeTenderIdRef.current === targetId) setBusyPack(null);
    }
  };

  const handleRedraftSection = async () => {
    if (!redraftHeading.trim() || !redraftInstructions.trim()) return;
    const targetId = tender.id;
    setBusyPack('redraft');
    setCopiedSnippet(false);
    try {
      const res = await apiMutate<{
        sectionHeading: string;
        markdown: string;
        citations: string[];
        mode: 'ai' | 'deterministic';
        snippetFilename: string;
      }>(`/api/proposals/${targetId}/redraft-section`, 'POST', {
        sectionHeading: redraftHeading.trim(),
        instructions: redraftInstructions.trim(),
        ...(redraftCurrentText.trim() ? { currentText: redraftCurrentText.trim() } : {})
      });
      if (activeTenderIdRef.current !== targetId) return;
      setRedraftResult(res);
      setMessage(`Redrafted "${res.sectionHeading}" as a paste-in snippet (${res.mode}).`);
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      if (activeTenderIdRef.current === targetId) {
        setMessage(err?.message || 'Could not redraft proposal section.');
      }
    } finally {
      if (activeTenderIdRef.current === targetId) setBusyPack(null);
    }
  };

  return (
    <div className="space-y-4 rounded-xl border border-line bg-surface-2 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-accent" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-ink-muted">
            Proposal Studio: Word packs, A4 Excel and forms
          </h3>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => void handleDetectForms()} disabled={detectingForms}>
            <RefreshCw
              aria-hidden="true"
              className={`h-3.5 w-3.5 ${detectingForms ? 'motion-safe:animate-spin' : ''}`}
            />
            {detectingForms ? 'Scanning forms…' : 'Detect RFP forms'}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void handleFreezeSnapshot()}
            disabled={busyPack === 'snapshot' || drafts.length === 0}
          >
            <Lock className="h-3.5 w-3.5" />
            Freeze submitted snapshot
          </Button>
        </div>
      </div>

      {message && (
        <div role="status" className="rounded bg-accent-soft px-3 py-2 text-xs font-medium text-accent">
          {message}
        </div>
      )}

      {/* 1. RFP Prescribed Forms Inventory */}
      {forms.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-xs font-semibold text-ink">RFP Prescribed Forms ({forms.length})</div>
          <div className="divide-y divide-line rounded-lg border border-line bg-surface">
            {forms.map(form => (
              <div key={form.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                <div>
                  <span className="font-mono font-bold">{form.form_code}</span> · {form.title}{' '}
                  <Chip>{form.fidelity}</Chip> <span className="text-ink-muted">({form.page_range})</span>
                </div>
                <select
                  value={form.status}
                  aria-label={`Status for ${form.form_code}`}
                  onChange={e => {
                    const targetId = tender.id;
                    void apiMutate(`/api/proposals/forms/${form.id}`, 'PATCH', { status: e.target.value })
                      .then(() => load(targetId))
                      .catch(() => {
                        if (activeTenderIdRef.current === targetId) {
                          setMessage('Could not update form status.');
                        }
                      });
                  }}
                  className="h-7 rounded border border-line bg-surface px-2 text-xs"
                >
                  <option value="include">Include</option>
                  <option value="skip">Skip</option>
                  <option value="manual">Attach manually</option>
                </select>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 2. Output Pack Generators */}
      <div className="flex flex-wrap gap-2">
        {PACK_OPTIONS.map(opt => (
          <Button
            key={opt.type}
            size="sm"
            variant="secondary"
            disabled={busyPack !== null}
            onClick={() => void handleGeneratePack(opt.type)}
          >
            {opt.type === 'financial_framework' ? (
              <FileSpreadsheet className="h-3.5 w-3.5 text-ok" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 text-accent" />
            )}
            {busyPack === opt.type ? 'Generating…' : opt.label}
          </Button>
        ))}
      </div>

      {/* 3. Outline-First Custom Document Builder */}
      <div className="grid gap-2 rounded-lg border border-line bg-surface p-3 sm:grid-cols-3">
        <input
          value={customTitle}
          onChange={e => setCustomTitle(e.target.value)}
          placeholder="Custom doc title (e.g. Post-Bid Clarification)"
          className={FIELD_INPUT_CLASS}
        />
        <input
          value={customTopic}
          onChange={e => setCustomTopic(e.target.value)}
          placeholder="Topic / instructions"
          className={FIELD_INPUT_CLASS}
        />
        <Button
          size="sm"
          variant="primary"
          disabled={busyPack !== null || !customTitle.trim() || !customTopic.trim()}
          onClick={() => void handleCreateOutline()}
        >
          Draft outline first
        </Button>
      </div>

      {/* 4. Generated Versions & Working Copy Hand-off */}
      {drafts.length > 0 && (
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
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={busyPack === d.id}
                      onClick={() => void handleApproveOutline(d)}
                    >
                      <Check className="h-3.5 w-3.5" />
                      Approve Outline & Build .docx
                    </Button>
                  )}
                  {d.docx_path && (
                    <>
                      <a
                        href={`/api/proposals/drafts/${d.id}/download?kind=docx`}
                        className="inline-flex h-7 items-center gap-1 rounded border border-line px-2 font-semibold hover:bg-surface-2"
                      >
                        <Download className="h-3 w-3" /> .docx
                      </a>
                      <Button size="sm" variant="secondary" onClick={() => void handleCreateWorkingCopy(d.id)}>
                        {d.working_docx_path ? 'Working copy ready' : 'Create -WORKING.docx'}
                      </Button>
                      {d.working_docx_path && (
                        <a
                          href={`/api/proposals/drafts/${d.id}/download?kind=working`}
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
                            onChange={e =>
                              setPromoteCardType(e.target.value as 'methodology_block' | 'project_credential')
                            }
                            className="h-7 rounded border border-line bg-surface px-1.5 text-xs text-ink"
                          >
                            <option value="methodology_block">Methodology block</option>
                            <option value="project_credential">Project credential</option>
                          </select>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={busyPack !== null}
                            onClick={() => void handlePromoteDraft(d)}
                          >
                            {busyPack === `promote:${d.id}` ? 'Promoting…' : 'Promote to Vault'}
                          </Button>
                        </>
                      )}
                    </>
                  )}
                  {d.xlsx_path && (
                    <a
                      href={`/api/proposals/drafts/${d.id}/download?kind=xlsx`}
                      className="inline-flex h-7 items-center gap-1 rounded border border-ok/40 bg-ok-soft px-2 font-semibold text-ok"
                    >
                      <Download className="h-3 w-3" /> A4 .xlsx
                    </a>
                  )}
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
      )}

      {/* 5. Section-Level AI Redrafting & Paste-In Snippets */}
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
            value={redraftHeading}
            onChange={e => setRedraftHeading(e.target.value)}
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
            value={redraftInstructions}
            onChange={e => setRedraftInstructions(e.target.value)}
            placeholder="Instructions (e.g. Emphasize solar O&M SLAs and JV capacity)"
            className={`${FIELD_INPUT_CLASS} sm:col-span-2`}
          />
        </div>

        <textarea
          aria-label="Existing section text (optional)"
          rows={2}
          value={redraftCurrentText}
          onChange={e => setRedraftCurrentText(e.target.value)}
          placeholder="Optional: paste existing section text to refine…"
          className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink outline-none focus:border-accent"
        />

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={busyPack !== null || !redraftHeading.trim() || !redraftInstructions.trim()}
            onClick={() => void handleRedraftSection()}
          >
            <Sparkles className="h-3.5 w-3.5 text-accent" />
            {busyPack === 'redraft' ? 'Redrafting…' : 'Redraft section'}
          </Button>
        </div>

        {redraftResult && (
          <div className="space-y-2 rounded-lg border border-line bg-surface-2/60 p-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-ink">
                <span>{redraftResult.sectionHeading}</span>
                <Chip>{redraftResult.mode}</Chip>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    void navigator.clipboard?.writeText?.(redraftResult.markdown);
                    setCopiedSnippet(true);
                  }}
                >
                  <Copy className="h-3 w-3" />
                  {copiedSnippet ? 'Copied' : 'Copy Markdown'}
                </Button>
                <a
                  href={`/api/proposals/${tender.id}/snippets/${encodeURIComponent(redraftResult.snippetFilename)}`}
                  className="inline-flex h-7 items-center gap-1 rounded border border-line bg-surface px-2 font-semibold hover:bg-surface-2"
                >
                  <Download className="h-3 w-3" /> Snippet .docx
                </a>
              </div>
            </div>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-line bg-surface p-2 font-mono text-2xs text-ink">
              {redraftResult.markdown}
            </pre>
          </div>
        )}
      </div>

      {/* 6. Frozen Snapshots */}
      {snapshots.length > 0 && (
        <div className="space-y-1 text-xs">
          <div className="font-semibold text-ink">Submitted snapshots ({snapshots.length})</div>
          {snapshots.map(snap => (
            <div key={snap.id} className="rounded border border-ok/30 bg-ok-soft px-3 py-2 text-ok">
              Frozen {snap.submitted_at} · {snap.files.length} file(s) hashed (SHA-256)
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
