import { useCallback, useEffect, useState } from 'react';
import { FileSpreadsheet, FileText, Lock, RefreshCw, Sparkles } from 'lucide-react';
import type { BidPrepStepsSummary } from '../../../shared/aiUsageTypes';
import type {
  BidTeamMember,
  CompanyProfile,
  ProposalDraft,
  ProposalPackType,
  ProposalSnapshot,
  RfpPrescribedForm,
  StudioPreflightSummary,
  Tender
} from '../../../shared/types';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';
import {
  ProposalDraftsList,
  ProposalRedraftPanel,
  type PromoteCardType,
  type RedraftResult
} from './ProposalStudioPanels';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { useLatestRef } from '../../utils/hooks';
import { asErrorLike } from '../../../shared/errors.js';
import { SECTION_LABEL_CLASS } from '../../ui/panels';
import { ClaudeKeyNotice } from '../ClaudeKeyNotice';
import { StudioBidTeamBar } from '../studio/StudioBidTeamBar';
import { StudioPreflightStrip } from '../studio/StudioPreflightStrip';
import { StudioBestProjects } from '../studio/StudioBestProjects';
import { KeyPositionsPanel } from '../studio/KeyPositionsPanel';

interface ProposalStudioSectionProps {
  tender: Tender;
  onTenderUpdated?: (tender: Tender) => void;
}

const PACK_OPTIONS: Array<{ type: ProposalPackType; label: string }> = [
  { type: 'pack1_gonogo', label: 'Pack 1: Go/No-Go & Compliance' },
  { type: 'pack2_queries', label: 'Pack 2: Pre-Bid Queries' },
  { type: 'pack3_technical', label: 'Pack 3: Technical Proposal' },
  { type: 'pack4_declarations', label: 'Pack 4: Submission & Declarations' },
  { type: 'financial_framework', label: 'Financial framework (A4 Excel)' }
];

export function ProposalStudioSection({ tender, onTenderUpdated }: ProposalStudioSectionProps) {
  const [forms, setForms] = useState<RfpPrescribedForm[]>([]);
  const [drafts, setDrafts] = useState<ProposalDraft[]>([]);
  const [snapshots, setSnapshots] = useState<ProposalSnapshot[]>([]);
  const [bidTeam, setBidTeam] = useState<BidTeamMember[]>([]);
  const [companies, setCompanies] = useState<CompanyProfile[]>([]);
  const [preflight, setPreflight] = useState<StudioPreflightSummary | null>(null);
  const [busyPack, setBusyPack] = useState<string | null>(null);
  const [detectingForms, setDetectingForms] = useState(false);
  const [customTitle, setCustomTitle] = useState('');
  const [customTopic, setCustomTopic] = useState('');
  const [promoteCardType, setPromoteCardType] = useState<PromoteCardType>('methodology_block');
  const [redraftHeading, setRedraftHeading] = useState('Approach & Methodology');
  const [redraftInstructions, setRedraftInstructions] = useState('');
  const [redraftCurrentText, setRedraftCurrentText] = useState('');
  const [redraftResult, setRedraftResult] = useState<RedraftResult | null>(null);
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
          bidTeam?: BidTeamMember[];
          companies?: CompanyProfile[];
          preflight?: StudioPreflightSummary | null;
        }>(`/api/proposals/${expectedTenderId}`);
        if (activeTenderIdRef.current !== expectedTenderId) return;
        setForms(data.forms || []);
        setDrafts(data.drafts || []);
        setSnapshots(data.snapshots || []);
        if (data.bidTeam) setBidTeam(data.bidTeam);
        if (data.companies) setCompanies(data.companies);
        if (data.preflight !== undefined) setPreflight(data.preflight);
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
      const res = await apiMutate<{ forms: RfpPrescribedForm[]; mode?: string }>(
        `/api/proposals/${targetId}/forms/detect`,
        'POST'
      );
      if (activeTenderIdRef.current !== targetId) return;
      setForms(res.forms || []);
      setMessage(
        `Detected ${res.forms?.length || 0} prescribed RFP form(s)${res.mode === 'hybrid_ai' ? ' (AI + regex)' : ''}.`
      );
    } catch {
      if (activeTenderIdRef.current === targetId) setMessage('Could not scan for prescribed RFP forms.');
    } finally {
      if (activeTenderIdRef.current === targetId) setDetectingForms(false);
    }
  };

  const handlePrepareBid = async () => {
    const targetId = tender.id;
    setBusyPack('prepare_bid');
    setMessage(null);
    try {
      const res = await apiMutate<{
        tender: Tender;
        forms: RfpPrescribedForm[];
        drafts: ProposalDraft[];
        steps: BidPrepStepsSummary;
      }>(`/api/proposals/${targetId}/prepare-bid`, 'POST', {});
      if (activeTenderIdRef.current !== targetId) return;
      setForms(res.forms || []);
      setDrafts(res.drafts || []);
      onTenderUpdated?.(res.tender);
      void load(targetId);
      const doneSteps = [
        res.steps.leadAssigned ? 'Lead assigned' : null,
        res.steps.gapAnalysisRan ? 'Gap analysis ready' : null,
        res.steps.formsDetected ? `${res.forms?.length ?? 0} form(s) scanned` : null,
        res.steps.pack1Generated ? 'Pack 1 drafted' : null
      ].filter(Boolean);
      setMessage(
        doneSteps.length > 0
          ? `Bid workspace prepared: ${doneSteps.join(', ')}.`
          : 'Bid workspace is already prepared for this tender.'
      );
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      if (activeTenderIdRef.current === targetId) setMessage(err?.message || 'Could not prepare bid workspace.');
    } finally {
      if (activeTenderIdRef.current === targetId) setBusyPack(null);
    }
  };

  const handleGeneratePack = async (packType: ProposalPackType) => {
    const targetId = tender.id;
    setBusyPack(packType);
    setMessage(null);
    try {
      const res = await apiMutate<{ draft: ProposalDraft; reusedBlocks?: Array<{ title: string }> }>(
        `/api/proposals/${targetId}/generate`,
        'POST',
        { packType }
      );
      if (activeTenderIdRef.current !== targetId) return;
      const reused = res.reusedBlocks ?? [];
      setMessage(
        `Generated v${res.draft.version} of "${res.draft.title}".` +
          (reused.length > 0 ? ` Reused approved text: ${reused.map(b => b.title).join(', ')}.` : '')
      );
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
      const res = await apiMutate<{ card?: { title: string }; block?: { title: string } }>(
        `/api/proposals/drafts/${draft.id}/promote-to-vault`,
        'POST',
        { cardType: promoteCardType }
      );
      if (activeTenderIdRef.current !== targetId) return;
      setMessage(
        res.block
          ? `Saved "${res.block.title}" to the approved text library (not approved yet). Read it and approve it in Sources → Firm Vault.`
          : `Promoted "${res.card?.title}" to Firm Vault (unverified). Review and verify in Sources → Firm Vault.`
      );
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      if (activeTenderIdRef.current === targetId) {
        setMessage(err?.message || 'Could not promote proposal draft to Firm Vault.');
      }
    } finally {
      if (activeTenderIdRef.current === targetId) setBusyPack(null);
    }
  };

  const handleExportToOneDrive = async (draft: ProposalDraft) => {
    const targetId = tender.id;
    setBusyPack(`onedrive:${draft.id}`);
    try {
      const res = await apiMutate<{ folderPath: string; exported: Array<{ filename: string }> }>(
        `/api/proposals/drafts/${draft.id}/export-onedrive`,
        'POST'
      );
      if (activeTenderIdRef.current !== targetId) return;
      const names = res.exported.map(e => e.filename).join(', ');
      setMessage(`Saved ${names} to OneDrive bid folder (${res.folderPath}).`);
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      if (activeTenderIdRef.current === targetId) {
        setMessage(err?.message || 'Could not save pack to OneDrive folder.');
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
      const res = await apiMutate<RedraftResult>(`/api/proposals/${targetId}/redraft-section`, 'POST', {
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
      <ClaudeKeyNotice feature="Proposal Studio" />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-accent" />
          <h3 className={`${SECTION_LABEL_CLASS}`}>Proposal Studio: Word packs, A4 Excel and forms</h3>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="primary" onClick={() => void handlePrepareBid()} disabled={busyPack !== null}>
            <Sparkles className="h-3.5 w-3.5" />
            {busyPack === 'prepare_bid' ? 'Preparing bid…' : 'Prepare bid'}
          </Button>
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

      {(companies.length > 0 || preflight !== null) && (
        <div className="space-y-2">
          <StudioBidTeamBar
            tenderId={tender.id}
            companies={companies}
            bidTeam={bidTeam}
            hasPrimaryCompany={preflight?.hasPrimaryCompany ?? companies.some(c => c.firm_role === 'own_primary')}
            onSaved={({ bidTeam: nextTeam, preflight: nextPreflight }) => {
              setBidTeam(nextTeam);
              setPreflight(nextPreflight);
            }}
          />
          {preflight && <StudioPreflightStrip preflight={preflight} />}
          <StudioBestProjects tenderId={tender.id} bidTeamKey={bidTeam.map(m => m.company_id).join(',')} />
        </div>
      )}

      <KeyPositionsPanel tenderId={tender.id} />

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
        <ProposalDraftsList
          drafts={drafts}
          tender={tender}
          busyPack={busyPack}
          promoteCardType={promoteCardType}
          onPromoteCardTypeChange={setPromoteCardType}
          onApproveOutline={draft => void handleApproveOutline(draft)}
          onCreateWorkingCopy={draftId => void handleCreateWorkingCopy(draftId)}
          onExportOneDrive={draft => void handleExportToOneDrive(draft)}
          onPromote={draft => void handlePromoteDraft(draft)}
          onDraftDeleted={deletedMessage => {
            setMessage(deletedMessage);
            void load(tender.id);
          }}
        />
      )}

      {/* 5. Section-Level AI Redrafting & Paste-In Snippets */}
      <ProposalRedraftPanel
        tenderId={tender.id}
        busyPack={busyPack}
        heading={redraftHeading}
        onHeadingChange={setRedraftHeading}
        instructions={redraftInstructions}
        onInstructionsChange={setRedraftInstructions}
        currentText={redraftCurrentText}
        onCurrentTextChange={setRedraftCurrentText}
        result={redraftResult}
        copiedSnippet={copiedSnippet}
        onCopied={() => setCopiedSnippet(true)}
        onRedraft={() => void handleRedraftSection()}
      />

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
