import { useCallback, useEffect, useState } from 'react';
import type {
  CompanyProfile,
  CustomRegistrationType,
  DuplicateCardPair,
  KnowledgeBaseItem,
  KnowledgeCard,
  VaultDocumentKind,
  VaultReadinessReport
} from '../../../shared/types';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { fileToBase64 } from '../../utils/format';
import { useLatestRef } from '../../utils/hooks';
import { useProfiles } from '../shell/profile/ProfileProvider';
import { DuplicateCardsReview } from './vault/DuplicateCardsReview';
import { VerifiedFactsPanel } from './vault/VerifiedFactsPanel';

export { expiryStatus } from './vault/VerifiedFactsPanel';
import {
  CompanyFormDialog,
  EMPTY_COMPANY_FORM,
  MAX_VAULT_UPLOAD_BYTES,
  type CompanyFormValues,
  type FileUpload
} from './vault/CompanyFormDialog';
import {
  AddCardDialog,
  ConfirmDeleteDialog,
  UploadDocumentsDialog,
  type CardFormValues,
  type VaultDeleteTarget
} from './vault/VaultDialogs';
import { CompaniesPanel, ReferenceDocumentsPanel } from './vault/VaultListPanels';
import { VaultReadinessSection } from './vault/VaultReadinessSection';
import { ProjectsRegisterPanel } from './vault/projects/ProjectsRegisterPanel';
import { ContentBlocksPanel } from './vault/blocks/ContentBlocksPanel';
import { PersonnelSection } from './vault/personnel/PersonnelSection';
import { FactRegisterPanel } from './vault/facts/FactRegisterPanel';
import { useVaultImport } from './vault/useVaultImport';
import { ExpiryWarningsBanner, VaultGetStarted, VaultMessageBanner } from './vault/VaultNotices';
import { inferUploadMimeType } from './vault/uploadMime';
import { asErrorLike } from '../../../shared/errors.js';
import { ClaudeKeyNotice } from '../ClaudeKeyNotice';

export function VaultTab({ onWarningsChange }: { onWarningsChange?: (count: number) => void } = {}) {
  const [companies, setCompanies] = useState<CompanyProfile[]>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');
  const [documents, setDocuments] = useState<KnowledgeBaseItem[]>([]);
  const [cards, setCards] = useState<KnowledgeCard[]>([]);
  const [warnings, setWarnings] = useState<Array<KnowledgeCard & { is_expired: boolean }>>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [duplicatePairs, setDuplicatePairs] = useState<DuplicateCardPair[]>([]);
  const [mergingId, setMergingId] = useState<string | null>(null);
  const [readiness, setReadiness] = useState<VaultReadinessReport | null>(null);
  const [customRegTypes, setCustomRegTypes] = useState<CustomRegistrationType[]>([]);

  // Company form
  const [showCompanyForm, setShowCompanyForm] = useState(false);
  const [docDialogOpen, setDocDialogOpen] = useState(false);
  const [cardDialogOpen, setCardDialogOpen] = useState(false);
  const [editingCompanyId, setEditingCompanyId] = useState<string | null>(null);
  const [companyForm, setCompanyForm] = useState<CompanyFormValues>(EMPTY_COMPANY_FORM);
  const [logoUpload, setLogoUpload] = useState<FileUpload | null>(null);
  const [letterheadUpload, setLetterheadUpload] = useState<FileUpload | null>(null);
  const [savingCompany, setSavingCompany] = useState(false);

  // Document upload form
  const [docTitle, setDocTitle] = useState('');
  const [docKind, setDocKind] = useState<VaultDocumentKind>('past_proposal');
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [extractingDocId, setExtractingDocId] = useState<string | null>(null);

  // Knowledge card form
  const [cardForm, setCardForm] = useState<CardFormValues>({
    cardType: 'statutory_proof',
    title: '',
    validUntil: '',
    notes: ''
  });
  const [savingCard, setSavingCard] = useState(false);
  const [busyDeleteId, setBusyDeleteId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<VaultDeleteTarget | null>(null);

  const onWarningsChangeRef = useLatestRef(onWarningsChange);
  const loadAll = useCallback(async () => {
    try {
      const [comps, docs, allCards, warnRes, dupRes, readyRes, regTypesRes] = await Promise.all([
        apiJson<CompanyProfile[]>('/api/vault/companies'),
        apiJson<KnowledgeBaseItem[]>('/api/vault/documents'),
        apiJson<KnowledgeCard[]>('/api/vault/cards'),
        apiJson<{ expiringStatutoryCards: Array<KnowledgeCard & { is_expired: boolean }> }>('/api/vault/warnings'),
        // Duplicate review & readiness are advisory: a failure here must not hide the rest of the Vault.
        apiJson<{ pairs?: DuplicateCardPair[] }>('/api/vault/cards/duplicates').catch(() => ({ pairs: [] })),
        apiJson<VaultReadinessReport>('/api/vault/readiness').catch(() => null),
        apiJson<CustomRegistrationType[]>('/api/vault/registration-types').catch(() => [])
      ]);
      setCompanies(comps);
      setDocuments(docs);
      setCards(allCards);
      setDuplicatePairs(Array.isArray(dupRes?.pairs) ? dupRes.pairs : []);
      setReadiness(readyRes && Array.isArray(readyRes.pillars) ? readyRes : null);
      setCustomRegTypes(Array.isArray(regTypesRes) ? regTypesRes : []);
      const nextWarnings = warnRes.expiringStatutoryCards || [];
      setWarnings(nextWarnings);
      onWarningsChangeRef.current?.(nextWarnings.length);
      if (comps.length > 0) {
        setSelectedCompanyId(prev => prev || comps[0].id);
      }
    } catch {
      setMessage('Could not load Firm Vault data.');
    }
    // The callback is read through a ref so a new parent function never re-runs this load (CL-1).
  }, [onWarningsChangeRef]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
    void loadAll();
  }, [loadAll]);

  const resetCompanyForm = () => {
    setEditingCompanyId(null);
    setLogoUpload(null);
    setLetterheadUpload(null);
    setCompanyForm(EMPTY_COMPANY_FORM);
  };

  const openEditCompany = (c: CompanyProfile) => {
    setEditingCompanyId(c.id);
    setLogoUpload(null);
    setLetterheadUpload(null);
    setCompanyForm({
      legal_name: c.legal_name || '',
      short_name: c.short_name || '',
      firm_role: c.firm_role ?? 'own_primary',
      entity_type: c.entity_type ?? '',
      registrations: c.registrations ? [...c.registrations] : [],
      annual_turnover_pkr: c.annual_turnover_pkr || '',
      authorized_signatory_name: c.authorized_signatory_name || '',
      authorized_signatory_designation: c.authorized_signatory_designation || '',
      registered_address: c.registered_address || ''
    });
    setShowCompanyForm(true);
  };

  const handleAddCustomRegType = async (label: string): Promise<CustomRegistrationType | null> => {
    try {
      const res = await apiMutate<{ type: CustomRegistrationType; types: CustomRegistrationType[] }>(
        '/api/vault/registration-types',
        'POST',
        { label }
      );
      if (Array.isArray(res.types)) setCustomRegTypes(res.types);
      return res.type ?? null;
    } catch {
      return null;
    }
  };

  const handleSaveCompany = async () => {
    if (!companyForm.legal_name.trim() || !companyForm.short_name.trim()) return;
    setSavingCompany(true);
    try {
      const payload: Record<string, unknown> = {
        ...companyForm,
        entity_type: companyForm.entity_type || null,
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

  // A JV partner can also be used in another profile (P-4b); an own firm stays with one profile.
  const { profiles, activeId } = useProfiles();
  const otherProfiles = profiles.filter(p => p.id !== activeId).map(p => ({ id: p.id, name: p.name }));
  const handleShareCompany = async (company: CompanyProfile, profileId: string) => {
    try {
      await apiMutate(`/api/vault/companies/${company.id}/share`, 'POST', { profile_id: profileId });
      const target = otherProfiles.find(p => p.id === profileId)?.name ?? 'the other profile';
      setMessage(`"${company.short_name}" is now also used in ${target}.`);
    } catch {
      setMessage('Could not share that company with the other profile.');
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
    if (!selectedCompanyId || !cardForm.title.trim()) return;
    setSavingCard(true);
    try {
      await apiMutate('/api/vault/cards', 'POST', {
        company_id: selectedCompanyId,
        card_type: cardForm.cardType,
        title: cardForm.title.trim(),
        valid_until: cardForm.validUntil.trim() || null,
        verified: false,
        fields: cardForm.notes.trim() ? { summary: cardForm.notes.trim() } : {}
      });
      setCardForm(prev => ({ ...prev, title: '', validUntil: '', notes: '' }));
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

  const vaultImport = useVaultImport(job => {
    void loadAll();
    if (job.result) {
      setMessage(
        `Imported ${job.result.importedFiles} document(s) and extracted ${job.result.extractedCards} card(s) to Review & Confirm.`
      );
    }
  });

  const openNewCompany = () => {
    resetCompanyForm();
    setShowCompanyForm(true);
  };

  return (
    <div className="space-y-4">
      <ClaudeKeyNotice feature="Reading Firm Vault documents and scans" />
      <VaultMessageBanner message={message} onDismiss={() => setMessage(null)} />

      <ExpiryWarningsBanner warnings={warnings} />

      {companies.length === 0 ? (
        <VaultGetStarted onAddCompany={openNewCompany} />
      ) : (
        <>
          <VaultReadinessSection
            readiness={readiness}
            selectedCompanyId={selectedCompanyId}
            vaultImport={vaultImport}
          />

          {/* 1. Companies Registry */}
          <CompaniesPanel
            companies={companies}
            selectedCompanyId={selectedCompanyId}
            busyDeleteId={busyDeleteId}
            onAdd={openNewCompany}
            onSelect={setSelectedCompanyId}
            onEdit={openEditCompany}
            onDelete={c => setConfirmDelete({ kind: 'company', id: c.id, label: c.short_name || c.legal_name })}
            otherProfiles={otherProfiles}
            onShare={handleShareCompany}
          />

          {/* 2. Reference Documents (Layer 1 & RAG Chunks) */}
          <ReferenceDocumentsPanel
            documents={filteredDocs}
            canUpload={Boolean(selectedCompanyId)}
            extractingDocId={extractingDocId}
            busyDeleteId={busyDeleteId}
            onUpload={() => setDocDialogOpen(true)}
            onExtract={doc => void handleExtractCards(doc)}
            onDelete={doc => setConfirmDelete({ kind: 'document', id: doc.id, label: doc.title })}
          />

          {/* 3. Typed Knowledge Cards (Layer 2A Verification Gate) */}
          <DuplicateCardsReview
            pairs={visiblePairs}
            mergingId={mergingId}
            onMerge={pair => void handleMergePair(pair)}
          />

          <VerifiedFactsPanel
            cards={filteredCards}
            canAdd={Boolean(selectedCompanyId)}
            busyDeleteId={busyDeleteId}
            onAdd={() => setCardDialogOpen(true)}
            onToggleVerify={card => void handleToggleVerify(card)}
            onDelete={card => setConfirmDelete({ kind: 'card', id: card.id, label: card.title })}
          />

          {/* 4. Projects register (V1): confirmed past projects */}
          <ProjectsRegisterPanel companies={companies} documents={documents} selectedCompanyId={selectedCompanyId} />
          <FactRegisterPanel companies={companies} documents={documents} selectedCompanyId={selectedCompanyId} />
          {selectedCompanyId && <PersonnelSection companyId={selectedCompanyId} documents={documents} />}
          {/* 5. Approved text library (S4): reviewed wording the drafting reuses first */}
          <ContentBlocksPanel />
        </>
      )}

      <CompanyFormDialog
        open={showCompanyForm}
        editing={Boolean(editingCompanyId)}
        saving={savingCompany}
        form={companyForm}
        customRegTypes={customRegTypes}
        onAddCustomRegType={handleAddCustomRegType}
        onFormChange={setCompanyForm}
        logoUpload={logoUpload}
        onLogoUpload={setLogoUpload}
        letterheadUpload={letterheadUpload}
        onLetterheadUpload={setLetterheadUpload}
        onError={setMessage}
        onCancel={() => {
          setShowCompanyForm(false);
          resetCompanyForm();
        }}
        onSave={() => void handleSaveCompany()}
      />

      <UploadDocumentsDialog
        open={docDialogOpen}
        uploading={uploadingDoc}
        canUpload={Boolean(selectedCompanyId)}
        title={docTitle}
        onTitleChange={setDocTitle}
        kind={docKind}
        onKindChange={setDocKind}
        onClose={() => setDocDialogOpen(false)}
        onFiles={files => void handleUploadDocuments(files)}
      />

      <AddCardDialog
        open={cardDialogOpen}
        saving={savingCard}
        canSave={Boolean(selectedCompanyId)}
        values={cardForm}
        onChange={patch => setCardForm(prev => ({ ...prev, ...patch }))}
        onClose={() => setCardDialogOpen(false)}
        onSave={() => void handleCreateCard()}
      />

      <ConfirmDeleteDialog
        target={confirmDelete}
        busy={Boolean(busyDeleteId)}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => void handleExecuteDelete()}
      />
    </div>
  );
}
