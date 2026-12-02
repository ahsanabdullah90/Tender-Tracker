import { useCallback, useEffect, useState } from 'react';
import { Building2, CheckCircle2, Copy, FileText, Pencil, Plus, ShieldAlert, Trash2, Upload } from 'lucide-react';
import type {
  CompanyProfile,
  DuplicateCardPair,
  KnowledgeBaseItem,
  KnowledgeCard,
  KnowledgeCardType,
  VaultDocumentKind
} from '../../../shared/types';
import { KNOWLEDGE_CARD_TYPES, VAULT_DOCUMENT_KINDS } from '../../../shared/types';
import { Button, Chip, Dialog, FIELD_INPUT_CLASS, Panel } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { fileToBase64, formatBytes, humanizeCode } from '../../utils/format';
import { Field } from './shared';
import { asErrorLike } from '../../../shared/errors.js';

const MAX_VAULT_UPLOAD_BYTES = 10 * 1024 * 1024;

function inferUploadMimeType(file: File): string {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.txt')) return 'text/plain';
  if (lower.endsWith('.md')) return 'text/markdown';
  if (lower.endsWith('.csv')) return 'text/csv';
  if (lower.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (lower.endsWith('.doc')) return 'application/msword';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return file.type || 'application/octet-stream';
}

const DAY_MS = 86_400_000;

/** Expiry state of a dated card, for its status chip. */
export function expiryStatus(
  validUntil: string | null | undefined,
  now = Date.now()
): { tone: 'danger' | 'warn' | 'neutral'; label: string } | null {
  if (!validUntil) return null;
  const end = new Date(`${validUntil.slice(0, 10)}T23:59:59`).getTime();
  if (Number.isNaN(end)) return null;
  const days = Math.floor((end - now) / DAY_MS);
  const date = new Date(end).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  if (end < now) return { tone: 'danger', label: `Expired ${date}` };
  if (days <= 30) return { tone: 'warn', label: days === 0 ? 'Expires today' : `Expires in ${days} days` };
  return { tone: 'neutral', label: `Valid until ${date}` };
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

export function VaultTab({ onWarningsChange }: { onWarningsChange?: (count: number) => void } = {}) {
  const [companies, setCompanies] = useState<CompanyProfile[]>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');
  const [documents, setDocuments] = useState<KnowledgeBaseItem[]>([]);
  const [cards, setCards] = useState<KnowledgeCard[]>([]);
  const [warnings, setWarnings] = useState<Array<KnowledgeCard & { is_expired: boolean }>>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [duplicatePairs, setDuplicatePairs] = useState<DuplicateCardPair[]>([]);
  const [mergingId, setMergingId] = useState<string | null>(null);

  // Company form
  const [showCompanyForm, setShowCompanyForm] = useState(false);
  const [docDialogOpen, setDocDialogOpen] = useState(false);
  const [cardDialogOpen, setCardDialogOpen] = useState(false);
  const [editingCompanyId, setEditingCompanyId] = useState<string | null>(null);
  const [companyForm, setCompanyForm] = useState({
    legal_name: '',
    short_name: '',
    ntn: '',
    sales_tax_regs: '',
    secp_no: '',
    pec_pseb_regs: '',
    annual_turnover_pkr: '',
    authorized_signatory_name: '',
    authorized_signatory_designation: '',
    registered_address: ''
  });
  const [logoUpload, setLogoUpload] = useState<{ filename: string; base64: string } | null>(null);
  const [letterheadUpload, setLetterheadUpload] = useState<{ filename: string; base64: string } | null>(null);
  const [savingCompany, setSavingCompany] = useState(false);

  // Document upload form
  const [docTitle, setDocTitle] = useState('');
  const [docKind, setDocKind] = useState<VaultDocumentKind>('past_proposal');
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [extractingDocId, setExtractingDocId] = useState<string | null>(null);

  // Knowledge card form
  const [cardType, setCardType] = useState<KnowledgeCardType>('statutory_proof');
  const [cardTitle, setCardTitle] = useState('');
  const [cardValidUntil, setCardValidUntil] = useState('');
  const [cardNotes, setCardNotes] = useState('');
  const [savingCard, setSavingCard] = useState(false);
  const [busyDeleteId, setBusyDeleteId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{
    kind: 'company' | 'document' | 'card';
    id: string;
    label: string;
  } | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [comps, docs, allCards, warnRes, dupRes] = await Promise.all([
        apiJson<CompanyProfile[]>('/api/vault/companies'),
        apiJson<KnowledgeBaseItem[]>('/api/vault/documents'),
        apiJson<KnowledgeCard[]>('/api/vault/cards'),
        apiJson<{ expiringStatutoryCards: Array<KnowledgeCard & { is_expired: boolean }> }>('/api/vault/warnings'),
        // Duplicate review is advisory: a failure here must not hide the rest of the Vault.
        apiJson<{ pairs?: DuplicateCardPair[] }>('/api/vault/cards/duplicates').catch(() => ({ pairs: [] }))
      ]);
      setCompanies(comps);
      setDocuments(docs);
      setCards(allCards);
      setDuplicatePairs(Array.isArray(dupRes?.pairs) ? dupRes.pairs : []);
      const nextWarnings = warnRes.expiringStatutoryCards || [];
      setWarnings(nextWarnings);
      onWarningsChange?.(nextWarnings.length);
      if (comps.length > 0) {
        setSelectedCompanyId(prev => prev || comps[0].id);
      }
    } catch {
      setMessage('Could not load Firm Vault data.');
    }
  }, [onWarningsChange]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const resetCompanyForm = () => {
    setEditingCompanyId(null);
    setLogoUpload(null);
    setLetterheadUpload(null);
    setCompanyForm({
      legal_name: '',
      short_name: '',
      ntn: '',
      sales_tax_regs: '',
      secp_no: '',
      pec_pseb_regs: '',
      annual_turnover_pkr: '',
      authorized_signatory_name: '',
      authorized_signatory_designation: '',
      registered_address: ''
    });
  };

  const openEditCompany = (c: CompanyProfile) => {
    setEditingCompanyId(c.id);
    setLogoUpload(null);
    setLetterheadUpload(null);
    setCompanyForm({
      legal_name: c.legal_name || '',
      short_name: c.short_name || '',
      ntn: c.ntn || '',
      sales_tax_regs: c.sales_tax_regs || '',
      secp_no: c.secp_no || '',
      pec_pseb_regs: c.pec_pseb_regs || '',
      annual_turnover_pkr: c.annual_turnover_pkr || '',
      authorized_signatory_name: c.authorized_signatory_name || '',
      authorized_signatory_designation: c.authorized_signatory_designation || '',
      registered_address: c.registered_address || ''
    });
    setShowCompanyForm(true);
  };

  const handleSaveCompany = async () => {
    if (!companyForm.legal_name.trim() || !companyForm.short_name.trim()) return;
    setSavingCompany(true);
    try {
      const payload: Record<string, unknown> = {
        ...companyForm,
        ...(editingCompanyId ? { id: editingCompanyId } : {}),
        ...(logoUpload ? { logo_base64: logoUpload.base64, logo_filename: logoUpload.filename } : {}),
        ...(letterheadUpload
          ? { letterhead_base64: letterheadUpload.base64, letterhead_filename: letterheadUpload.filename }
          : {})
      };
      const res = await apiMutate<{ company: CompanyProfile }>('/api/vault/companies', 'POST', payload);
      setSelectedCompanyId(res.company.id);
      setShowCompanyForm(false);
      resetCompanyForm();
      setMessage(`Saved company "${res.company.legal_name}".`);
      await loadAll();
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setMessage(err?.message || 'Could not save company.');
    } finally {
      setSavingCompany(false);
    }
  };

  const handleExecuteDelete = async () => {
    if (!confirmDelete) return;
    const target = confirmDelete;
    setBusyDeleteId(target.id);
    try {
      if (target.kind === 'company') {
        await apiMutate(`/api/vault/companies/${target.id}`, 'DELETE');
        if (selectedCompanyId === target.id) setSelectedCompanyId('');
        setMessage('Company deleted from Firm Vault.');
      } else if (target.kind === 'document') {
        await apiMutate(`/api/vault/documents/${target.id}`, 'DELETE');
        setMessage(`Removed "${target.label}" from Firm Vault.`);
      } else {
        await apiMutate(`/api/vault/cards/${target.id}`, 'DELETE');
        setMessage(`Removed knowledge card "${target.label}".`);
      }
      setConfirmDelete(null);
      await loadAll();
    } catch {
      setMessage(`Could not delete ${target.kind}.`);
    } finally {
      setBusyDeleteId(null);
    }
  };

  const handleUploadDocuments = async (files: File[]) => {
    if (!selectedCompanyId) {
      setMessage('Create or select a company first.');
      return;
    }
    if (files.length === 0) return;

    const oversized = files.filter(f => f.size > MAX_VAULT_UPLOAD_BYTES);
    const validFiles = files.filter(f => f.size <= MAX_VAULT_UPLOAD_BYTES);
    if (oversized.length > 0 && validFiles.length === 0) {
      setMessage(`"${oversized[0].name}" exceeds the 10 MB Firm Vault upload limit.`);
      return;
    }

    setUploadingDoc(true);
    let indexedCount = 0;
    let totalChunks = 0;
    let lastTitle = '';
    try {
      for (const file of validFiles) {
        const base64Data = await fileToBase64(file);
        const res = await apiMutate<{ document: KnowledgeBaseItem }>('/api/vault/documents', 'POST', {
          company_id: selectedCompanyId,
          title: validFiles.length === 1 && docTitle.trim() ? docTitle.trim() : file.name,
          doc_kind: docKind,
          filename: file.name,
          mimeType: inferUploadMimeType(file),
          base64Data
        });
        indexedCount++;
        totalChunks += res.document.chunk_count;
        lastTitle = res.document.title;
      }
      setDocTitle('');
      setDocDialogOpen(false);
      if (validFiles.length === 1 && oversized.length === 0) {
        setMessage(`Indexed "${lastTitle}" (${totalChunks} search chunks).`);
      } else {
        const skippedNote = oversized.length > 0 ? ` (${oversized.length} over 10 MB skipped)` : '';
        setMessage(`Indexed ${indexedCount} document(s) (${totalChunks} search chunks total)${skippedNote}.`);
      }
      await loadAll();
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setMessage(err?.message || 'Document upload failed.');
    } finally {
      setUploadingDoc(false);
    }
  };

  const handleExtractCards = async (doc: KnowledgeBaseItem) => {
    setExtractingDocId(doc.id);
    try {
      const res = await apiMutate<{
        cards: KnowledgeCard[];
        method: 'ai' | 'deterministic';
        skippedDuplicates: number;
      }>(`/api/vault/documents/${doc.id}/extract-cards`, 'POST');
      const dupNote = res.skippedDuplicates > 0 ? ` (${res.skippedDuplicates} duplicate(s) skipped)` : '';
      setMessage(
        `Extracted ${res.cards.length} unverified card(s) from "${doc.title}"${dupNote}. Click Verify to enable them.`
      );
      await loadAll();
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setMessage(err?.message || `Could not extract cards from "${doc.title}".`);
    } finally {
      setExtractingDocId(null);
    }
  };

  const handleCreateCard = async () => {
    if (!selectedCompanyId || !cardTitle.trim()) return;
    setSavingCard(true);
    try {
      await apiMutate('/api/vault/cards', 'POST', {
        company_id: selectedCompanyId,
        card_type: cardType,
        title: cardTitle.trim(),
        valid_until: cardValidUntil.trim() || null,
        verified: false,
        fields: cardNotes.trim() ? { summary: cardNotes.trim() } : {}
      });
      setCardTitle('');
      setCardValidUntil('');
      setCardNotes('');
      setCardDialogOpen(false);
      setMessage('Card added (unverified). Verify it to use it in Gap analysis.');
      await loadAll();
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setMessage(err?.message || 'Could not save knowledge card.');
    } finally {
      setSavingCard(false);
    }
  };

  const handleToggleVerify = async (card: KnowledgeCard) => {
    try {
      await apiMutate(`/api/vault/cards/${card.id}/verify`, 'PATCH', { verified: !card.verified });
      await loadAll();
    } catch {
      setMessage('Could not update verification status.');
    }
  };

  const handleMergePair = async (pair: DuplicateCardPair) => {
    setMergingId(pair.duplicate.id);
    try {
      await apiMutate('/api/vault/cards/merge', 'POST', {
        primaryId: pair.primary.id,
        duplicateId: pair.duplicate.id
      });
      setMessage(`Merged "${pair.duplicate.title}" into "${pair.primary.title}".`);
      await loadAll();
    } catch (errCaught) {
      setMessage(asErrorLike(errCaught)?.message || 'Could not merge the cards.');
    } finally {
      setMergingId(null);
    }
  };

  const visiblePairs = selectedCompanyId
    ? duplicatePairs.filter(p => p.primary.company_id === selectedCompanyId)
    : duplicatePairs;

  const filteredDocs = selectedCompanyId ? documents.filter(d => d.company_id === selectedCompanyId) : documents;
  const filteredCards = selectedCompanyId ? cards.filter(c => c.company_id === selectedCompanyId) : cards;

  return (
    <div className="space-y-4">
      {message && (
        <div
          role={/fail|error|could not|exceeds|must|first|enter/i.test(message) ? 'alert' : 'status'}
          className={`flex items-center justify-between rounded-lg px-4 py-2.5 text-sm font-medium ${
            /fail|error|could not|exceeds|must|first|enter/i.test(message)
              ? 'bg-danger-soft text-danger'
              : 'bg-accent-soft text-accent'
          }`}
        >
          <span>{message}</span>
          <button
            type="button"
            onClick={() => setMessage(null)}
            className="cursor-pointer text-xs font-semibold underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {warnings.length > 0 && (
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
      )}

      {companies.length === 0 ? (
        <Panel className="p-6">
          <h2 className="text-lg font-bold">Start by adding your company</h2>
          <p className="mt-1 max-w-2xl text-ink-muted">
            The Firm Vault holds what your firm can prove. Gap analysis checks each tender against it, and Proposal
            Studio drafts from it.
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
          <Button
            variant="primary"
            className="mt-5"
            onClick={() => {
              resetCompanyForm();
              setShowCompanyForm(true);
            }}
          >
            <Plus className="h-4 w-4" />
            Add company
          </Button>
        </Panel>
      ) : (
        <>
          {/* 1. Companies Registry */}
          <Panel className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Building2 className="h-4 w-4 text-accent" />
                <h2 className="text-sm font-bold">Companies (lead and JV partners)</h2>
              </div>
              <Button
                size="sm"
                onClick={() => {
                  resetCompanyForm();
                  setShowCompanyForm(true);
                }}
              >
                <Plus className="h-3.5 w-3.5" />
                Add Company
              </Button>
            </div>
            <div className="flex flex-wrap gap-2">
              {companies.map(c => (
                <div
                  key={c.id}
                  className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs transition-colors ${
                    selectedCompanyId === c.id
                      ? 'border-accent bg-accent-soft text-accent'
                      : 'border-line bg-surface hover:bg-surface-2'
                  }`}
                >
                  <button
                    type="button"
                    aria-pressed={selectedCompanyId === c.id}
                    onClick={() => setSelectedCompanyId(c.id)}
                    className="cursor-pointer text-left"
                  >
                    <div className="font-bold">{c.short_name}</div>
                    <div className="text-2xs text-ink-muted">
                      {c.legal_name}
                      {c.ntn ? ` · NTN ${c.ntn}` : ''}
                    </div>
                    {(c.logo_path || c.letterhead_path) && (
                      <div className="mt-1 flex gap-1">
                        {c.logo_path && <Chip tone="ok">Logo</Chip>}
                        {c.letterhead_path && <Chip tone="ok">Letterhead</Chip>}
                      </div>
                    )}
                  </button>
                  <div className="flex items-center gap-1 pt-0.5">
                    <button
                      type="button"
                      aria-label={`Edit ${c.short_name}`}
                      onClick={() => openEditCompany(c)}
                      className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-ink"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${c.short_name}`}
                      disabled={busyDeleteId === c.id}
                      onClick={() =>
                        setConfirmDelete({ kind: 'company', id: c.id, label: c.short_name || c.legal_name })
                      }
                      className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-danger disabled:opacity-50"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </Panel>

          {/* 2. Reference Documents (Layer 1 & RAG Chunks) */}
          <Panel className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-accent" />
                <h2 className="text-sm font-bold">Reference documents</h2>
              </div>
              <Button size="sm" disabled={!selectedCompanyId} onClick={() => setDocDialogOpen(true)}>
                <Upload className="h-3.5 w-3.5" />
                Upload documents
              </Button>
            </div>

            {filteredDocs.length === 0 ? (
              <p className="text-xs text-ink-muted">
                No documents yet. Upload past proposals, CVs, work orders or certificates.
              </p>
            ) : (
              <ul className="divide-y divide-line rounded-lg border border-line">
                {filteredDocs.map(doc => (
                  <li key={doc.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
                    <div className="min-w-0">
                      <div className="truncate font-semibold">{doc.title}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-ink-muted">
                        <Chip>{humanizeCode(doc.doc_kind)}</Chip>
                        <span>
                          {formatBytes(doc.size_bytes)} · {doc.chunk_count} chunks
                        </span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={extractingDocId === doc.id || busyDeleteId === doc.id}
                        onClick={() => void handleExtractCards(doc)}
                      >
                        {extractingDocId === doc.id ? 'Extracting…' : 'Extract cards'}
                      </Button>
                      <button
                        type="button"
                        aria-label={`Delete ${doc.title}`}
                        disabled={busyDeleteId === doc.id}
                        onClick={() => setConfirmDelete({ kind: 'document', id: doc.id, label: doc.title })}
                        className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-danger disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          {/* 3. Typed Knowledge Cards (Layer 2A Verification Gate) */}
          {visiblePairs.length > 0 && (
            <section
              aria-label="Potential duplicate cards"
              className="space-y-3 rounded-lg border border-warn/30 bg-warn-soft px-4 py-3 text-xs"
            >
              <div className="flex items-center gap-2 font-semibold text-warn">
                <Copy className="h-4 w-4 shrink-0" aria-hidden="true" />
                <h2>Potential duplicate cards ({visiblePairs.length})</h2>
              </div>
              <p className="text-ink-muted">
                These cards look like the same project or person extracted from different documents. Merging keeps the
                primary card, fills its empty fields from the duplicate, keeps the later expiry date and deletes the
                duplicate.
              </p>
              <ul className="space-y-2">
                {visiblePairs.map(pair => (
                  <li
                    key={`${pair.primary.id}:${pair.duplicate.id}`}
                    className="grid gap-2 rounded-lg border border-line bg-surface p-3 sm:grid-cols-[1fr_1fr_auto] sm:items-center"
                  >
                    {(['primary', 'duplicate'] as const).map(side => {
                      const c = pair[side];
                      return (
                        <div key={side} className="min-w-0" data-testid={`dup-${side}`}>
                          <div className="text-2xs uppercase tracking-wide text-ink-muted">
                            {side === 'primary' ? 'Primary (kept)' : 'Duplicate (removed)'}
                          </div>
                          <div className="truncate font-semibold">{c.title}</div>
                          <div className="mt-0.5 flex flex-wrap gap-1">
                            <Chip>{humanizeCode(c.card_type)}</Chip>
                            <Chip tone={c.verified ? 'ok' : 'warn'}>{c.verified ? 'Verified' : 'Unverified'}</Chip>
                            <Chip>{Object.keys(c.fields || {}).length} fields</Chip>
                          </div>
                        </div>
                      );
                    })}
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={mergingId !== null}
                      aria-label={`Merge "${pair.duplicate.title}" into "${pair.primary.title}"`}
                      onClick={() => void handleMergePair(pair)}
                    >
                      {mergingId === pair.duplicate.id ? 'Merging…' : 'Merge into Primary'}
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <Panel className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-accent" />
                <h2 className="text-sm font-bold">Verified facts</h2>
              </div>
              <Button size="sm" disabled={!selectedCompanyId} onClick={() => setCardDialogOpen(true)}>
                <Plus className="h-3.5 w-3.5" />
                Add card
              </Button>
            </div>

            {filteredCards.length === 0 ? (
              <p className="text-xs text-ink-muted">
                No facts yet. Extract them from a document above or add one by hand.
              </p>
            ) : (
              <ul className="divide-y divide-line rounded-lg border border-line">
                {filteredCards.map(card => {
                  const expiry = expiryStatus(card.valid_until);
                  return (
                    <li key={card.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
                      <div className="min-w-0 space-y-1">
                        <div className="truncate font-semibold">{card.title}</div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Chip>{humanizeCode(card.card_type)}</Chip>
                          <Chip tone={card.verified ? 'ok' : 'warn'}>{card.verified ? 'Verified' : 'Unverified'}</Chip>
                          {expiry && (
                            <span data-testid="card-expiry">
                              <Chip tone={expiry.tone}>{expiry.label}</Chip>
                            </span>
                          )}
                        </div>
                        {card.fields?.summary && <div className="text-ink-muted">{card.fields.summary}</div>}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Button size="sm" variant="secondary" onClick={() => void handleToggleVerify(card)}>
                          {card.verified ? 'Unverify' : 'Verify'}
                        </Button>
                        <button
                          type="button"
                          aria-label={`Delete card ${card.title}`}
                          disabled={busyDeleteId === card.id}
                          onClick={() => setConfirmDelete({ kind: 'card', id: card.id, label: card.title })}
                          className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-danger disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        </>
      )}

      <Dialog
        open={showCompanyForm}
        onClose={() => {
          if (savingCompany) return;
          setShowCompanyForm(false);
          resetCompanyForm();
        }}
        title={editingCompanyId ? 'Edit company' : 'Add company'}
        footer={
          <>
            <Button
              onClick={() => {
                setShowCompanyForm(false);
                resetCompanyForm();
              }}
              disabled={savingCompany}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={savingCompany || !companyForm.legal_name.trim() || !companyForm.short_name.trim()}
              onClick={() => void handleSaveCompany()}
            >
              {savingCompany ? 'Saving…' : editingCompanyId ? 'Update company' : 'Save company'}
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Legal name *">
            <input
              value={companyForm.legal_name}
              onChange={e => setCompanyForm({ ...companyForm, legal_name: e.target.value })}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Field label="Short name *">
            <input
              value={companyForm.short_name}
              onChange={e => setCompanyForm({ ...companyForm, short_name: e.target.value })}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Field label="NTN">
            <input
              value={companyForm.ntn}
              onChange={e => setCompanyForm({ ...companyForm, ntn: e.target.value })}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Field label="Sales tax registrations (GST, PST, SRB, KPRA)">
            <input
              value={companyForm.sales_tax_regs}
              onChange={e => setCompanyForm({ ...companyForm, sales_tax_regs: e.target.value })}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Field label="SECP No">
            <input
              value={companyForm.secp_no}
              onChange={e => setCompanyForm({ ...companyForm, secp_no: e.target.value })}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Field label="PEC / PSEB Registrations">
            <input
              value={companyForm.pec_pseb_regs}
              onChange={e => setCompanyForm({ ...companyForm, pec_pseb_regs: e.target.value })}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Field label="Annual turnover (PKR)">
            <input
              value={companyForm.annual_turnover_pkr}
              onChange={e => setCompanyForm({ ...companyForm, annual_turnover_pkr: e.target.value })}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Field label="Authorized signatory name">
            <input
              value={companyForm.authorized_signatory_name}
              onChange={e => setCompanyForm({ ...companyForm, authorized_signatory_name: e.target.value })}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Field label="Signatory designation">
            <input
              value={companyForm.authorized_signatory_designation}
              onChange={e => setCompanyForm({ ...companyForm, authorized_signatory_designation: e.target.value })}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Field label="Registered address">
            <input
              value={companyForm.registered_address}
              onChange={e => setCompanyForm({ ...companyForm, registered_address: e.target.value })}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Field label="Company logo (.png or .jpg)">
            <input
              type="file"
              accept=".png,.jpg,.jpeg"
              aria-label="Upload company logo"
              className="block w-full text-xs text-ink-muted"
              onChange={async e => {
                const f = e.target.files?.[0];
                if (!f) return;
                if (f.size > MAX_VAULT_UPLOAD_BYTES) {
                  setMessage(`"${f.name}" exceeds the 10 MB limit.`);
                  return;
                }
                try {
                  setLogoUpload({ filename: f.name, base64: await fileToBase64(f) });
                } catch {
                  setMessage('Could not read logo file.');
                }
              }}
            />
            {logoUpload && <span className="mt-1 block text-2xs text-ok">Selected: {logoUpload.filename}</span>}
          </Field>
          <Field label="Letterhead template (.docx or .png)">
            <input
              type="file"
              accept=".docx,.png,.jpg,.jpeg"
              aria-label="Upload letterhead"
              className="block w-full text-xs text-ink-muted"
              onChange={async e => {
                const f = e.target.files?.[0];
                if (!f) return;
                if (f.size > MAX_VAULT_UPLOAD_BYTES) {
                  setMessage(`"${f.name}" exceeds the 10 MB limit.`);
                  return;
                }
                try {
                  setLetterheadUpload({ filename: f.name, base64: await fileToBase64(f) });
                } catch {
                  setMessage('Could not read letterhead file.');
                }
              }}
            />
            {letterheadUpload && (
              <span className="mt-1 block text-2xs text-ok">Selected: {letterheadUpload.filename}</span>
            )}
          </Field>
        </div>
      </Dialog>

      <Dialog
        open={docDialogOpen}
        onClose={() => {
          if (!uploadingDoc) setDocDialogOpen(false);
        }}
        title="Upload documents"
        subtitle="PDF, Word (.docx), text or Markdown, up to 10 MB each. Choose several files at once if you like."
        footer={
          <Button onClick={() => setDocDialogOpen(false)} disabled={uploadingDoc}>
            Done
          </Button>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Document title">
            <input
              value={docTitle}
              onChange={e => setDocTitle(e.target.value)}
              placeholder="e.g. 2025 Solar Proposal"
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Field label="Document kind">
            <select
              value={docKind}
              onChange={e => setDocKind(e.target.value as VaultDocumentKind)}
              className={FIELD_INPUT_CLASS}
            >
              {VAULT_DOCUMENT_KINDS.map(k => (
                <option key={k} value={k}>
                  {humanizeCode(k)}
                </option>
              ))}
            </select>
          </Field>
          <label
            tabIndex={0}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                (e.currentTarget.querySelector('input[type="file"]') as HTMLInputElement | null)?.click();
              }
            }}
            className="inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-lg border border-line bg-surface-2 px-3 text-xs font-semibold hover:bg-surface focus:outline-none focus:ring-2 focus:ring-accent sm:col-span-2"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>{uploadingDoc ? 'Indexing…' : 'Upload PDF / DOCX'}</span>
            <input
              type="file"
              multiple
              accept=".pdf,.docx,.txt,.md"
              className="sr-only"
              tabIndex={-1}
              disabled={uploadingDoc || !selectedCompanyId}
              onChange={e => {
                const list = e.target.files ? Array.from(e.target.files) : [];
                if (list.length > 0) void handleUploadDocuments(list);
                e.target.value = '';
              }}
            />
          </label>
        </div>
      </Dialog>

      <Dialog
        open={cardDialogOpen}
        onClose={() => {
          if (!savingCard) setCardDialogOpen(false);
        }}
        title="Add card"
        subtitle="New cards start unverified. Verify a card to use it in Gap analysis."
        footer={
          <>
            <Button onClick={() => setCardDialogOpen(false)} disabled={savingCard}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={savingCard || !selectedCompanyId || !cardTitle.trim()}
              onClick={() => void handleCreateCard()}
            >
              {savingCard ? 'Adding…' : 'Add card'}
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Card type">
            <select
              value={cardType}
              onChange={e => setCardType(e.target.value as KnowledgeCardType)}
              className={FIELD_INPUT_CLASS}
            >
              {KNOWLEDGE_CARD_TYPES.map(t => (
                <option key={t} value={t}>
                  {humanizeCode(t)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Title or credential *">
            <input
              value={cardTitle}
              onChange={e => setCardTitle(e.target.value)}
              placeholder="e.g. PEC C4 Registration"
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Field label="Valid until (optional)">
            <input
              type="date"
              value={cardValidUntil}
              onChange={e => setCardValidUntil(e.target.value)}
              className={FIELD_INPUT_CLASS}
            />
          </Field>
          <Field label="Summary or metric (optional)">
            <input
              value={cardNotes}
              onChange={e => setCardNotes(e.target.value)}
              placeholder="Contract value, client, experience years, or certificate number"
              className={FIELD_INPUT_CLASS}
            />
          </Field>
        </div>
      </Dialog>

      <Dialog
        open={Boolean(confirmDelete)}
        onClose={() => {
          if (!busyDeleteId) setConfirmDelete(null);
        }}
        title={`Delete ${confirmDelete?.kind || 'item'}?`}
        footer={
          <>
            <Button onClick={() => setConfirmDelete(null)} disabled={Boolean(busyDeleteId)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void handleExecuteDelete()} disabled={Boolean(busyDeleteId)}>
              {busyDeleteId ? 'Deleting…' : 'Delete'}
            </Button>
          </>
        }
      >
        <p className="text-xs text-ink-muted">
          Are you sure you want to delete <strong className="text-ink">{confirmDelete?.label}</strong> from Firm Vault?
        </p>
      </Dialog>
    </div>
  );
}
