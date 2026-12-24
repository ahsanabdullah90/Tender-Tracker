import { useState } from 'react';
import { Link2, Sparkles, Upload, X } from 'lucide-react';
import { Tender } from '../../../shared/types';
import { Button, Dialog, FIELD_INPUT_CLASS } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';
import type { FoundViaInput } from '../../utils/useClients';
import { FoundViaForm, type PortalOption } from '../sources/portals/FoundViaForm';
import { fileToBase64 } from '../../utils/format';
import { asErrorLike } from '../../../shared/errors.js';

interface AddTenderModalProps {
  open: boolean;
  onClose: () => void;
  onTenderCreated?: (tender: Tender) => void;
}

export function AddTenderModal({ open, onClose, onTenderCreated }: AddTenderModalProps) {
  const [intakeMode, setIntakeMode] = useState<'file' | 'url'>('file');
  const [pasteUrl, setPasteUrl] = useState('');
  const [extractingUrl, setExtractingUrl] = useState(false);
  const [creatingManual, setCreatingManual] = useState(false);
  const [extractingManualAi, setExtractingManualAi] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [portalOptions, setPortalOptions] = useState<PortalOption[]>([]);
  const [manualFile, setManualFile] = useState<{ filename: string; mimeType: string; dataBase64: string } | null>(null);
  const [manualForm, setManualForm] = useState({
    title: '',
    organization: '',
    reference_no: '',
    closing_date: '',
    estimated_value: '',
    portal_name: 'Manual Entry',
    direct_url: '',
    description: ''
  });

  const resetForm = () => {
    setIntakeMode('file');
    setPasteUrl('');
    setManualFile(null);
    setManualError(null);
    setManualForm({
      title: '',
      organization: '',
      reference_no: '',
      closing_date: '',
      estimated_value: '',
      portal_name: 'Manual Entry',
      direct_url: '',
      description: ''
    });
  };

  const handleClose = () => {
    resetForm();
    setCreatedId(null);
    onClose();
  };

  const saveFoundVia = async (input: FoundViaInput) => {
    try {
      await apiMutate('/api/clients/found-via', 'POST', input);
      return true;
    } catch {
      setManualError('Could not save the answer.');
      return false;
    }
  };

  const handleManualFilePicked = async (file: File) => {
    setManualError(null);
    try {
      const b64 = await fileToBase64(file);
      setManualFile({
        filename: file.name,
        mimeType: file.type || 'application/octet-stream',
        dataBase64: b64
      });
    } catch {
      setManualError('Could not read the uploaded file.');
    }
  };

  const handleAutoFillManualWithAi = async () => {
    if (!manualFile) return;
    setExtractingManualAi(true);
    setManualError(null);
    try {
      const data = await apiMutate<{
        extracted?: {
          title?: string;
          organization?: string;
          referenceNo?: string;
          closingDateISO?: string;
          closingDate?: string;
          estimatedValue?: string;
          summaryScope?: string;
        };
      }>('/api/ai/extract-file', 'POST', { dataBase64: manualFile.dataBase64, mimeType: manualFile.mimeType });
      if (data.extracted) {
        const ext = data.extracted;
        const aiClosing = ext.closingDateISO || ext.closingDate;
        setManualForm(prev => ({
          ...prev,
          title: ext.title || prev.title,
          organization: ext.organization || prev.organization,
          reference_no: ext.referenceNo || prev.reference_no,
          closing_date: aiClosing && /^\d{4}-\d{2}-\d{2}/.test(aiClosing) ? aiClosing.slice(0, 10) : prev.closing_date,
          estimated_value: ext.estimatedValue || prev.estimated_value,
          description: ext.summaryScope || prev.description
        }));
      } else {
        setManualError('Could not extract fields from file.');
      }
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setManualError(
        err?.message && !/^HTTP \d+$/.test(err.message) ? err.message : 'Failed to reach AI extraction service.'
      );
    } finally {
      setExtractingManualAi(false);
    }
  };

  const handleExtractFromUrl = async () => {
    const trimmed = pasteUrl.trim();
    if (!trimmed) return;
    setExtractingUrl(true);
    setManualError(null);
    try {
      const data = await apiMutate<{
        extracted?: {
          title?: string;
          organization?: string;
          referenceNo?: string | null;
          closingDateISO?: string | null;
          closingDate?: string | null;
          estimatedValue?: string | null;
          summaryScope?: string;
          directUrl?: string;
          portalName?: string;
        };
      }>('/api/tenders/extract-url', 'POST', { url: trimmed });

      if (data.extracted) {
        const ext = data.extracted;
        const aiClosing = ext.closingDateISO || ext.closingDate;
        setManualForm(prev => ({
          ...prev,
          title: ext.title || prev.title,
          organization: ext.organization || prev.organization,
          reference_no: ext.referenceNo || prev.reference_no,
          closing_date: aiClosing && /^\d{4}-\d{2}-\d{2}/.test(aiClosing) ? aiClosing.slice(0, 10) : prev.closing_date,
          estimated_value: ext.estimatedValue || prev.estimated_value,
          portal_name: ext.portalName || prev.portal_name,
          direct_url: ext.directUrl || trimmed,
          description: ext.summaryScope || prev.description
        }));
      } else {
        setManualError('Could not extract tender details from that URL.');
      }
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setManualError(err?.message && !/^HTTP \d+$/.test(err.message) ? err.message : 'Failed to fetch or extract URL.');
    } finally {
      setExtractingUrl(false);
    }
  };

  const handleCreateManualTender = async () => {
    if (!manualForm.title.trim()) return;
    setCreatingManual(true);
    setManualError(null);
    try {
      const data = await apiMutate<{ tender?: Tender }>('/api/tenders', 'POST', {
        ...manualForm,
        fileBase64: manualFile?.dataBase64,
        filename: manualFile?.filename,
        mimeType: manualFile?.mimeType
      });
      if (data.tender) {
        onTenderCreated?.(data.tender);
        resetForm();
        // Ask where it was found (EX-4a); a tender without a named client has nothing to teach the client list.
        if (data.tender.organization?.trim() && data.tender.organization !== 'Not Specified') {
          setCreatedId(data.tender.id);
          void apiJson<{ portal_id: string; portal_name: string }[]>('/api/portals')
            .then(list => Array.isArray(list) && setPortalOptions(list))
            .catch(() => undefined);
        } else {
          onClose();
        }
      } else {
        setManualError('Failed to create tender.');
      }
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setManualError(err?.message && !/^HTTP \d+$/.test(err.message) ? err.message : 'Failed to create tender.');
    } finally {
      setCreatingManual(false);
    }
  };

  if (createdId) {
    return (
      <Dialog open={open} size="md" onClose={handleClose} title="Tender added">
        {manualError && <div className="mb-3 rounded-lg bg-danger-soft p-3 text-xs text-danger">{manualError}</div>}
        <FoundViaForm tenderId={createdId} portals={portalOptions} onSave={saveFoundVia} onSkip={handleClose} />
      </Dialog>
    );
  }

  return (
    <Dialog open={open} size="lg" onClose={handleClose} title="Add tender">
      <div className="space-y-4">
        {manualError && <div className="rounded-lg bg-danger-soft p-3 text-xs text-danger">{manualError}</div>}

        <div className="flex gap-1 rounded-lg bg-surface-2 p-1" role="tablist" aria-label="Import source">
          <button
            type="button"
            role="tab"
            aria-selected={intakeMode === 'file'}
            onClick={() => setIntakeMode('file')}
            className={`flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              intakeMode === 'file' ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
            }`}
          >
            <Upload className="h-3.5 w-3.5" />
            Upload notice
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={intakeMode === 'url'}
            onClick={() => setIntakeMode('url')}
            className={`flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              intakeMode === 'url' ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'
            }`}
          >
            <Link2 className="h-3.5 w-3.5" />
            Paste URL
          </button>
        </div>

        {intakeMode === 'url' ? (
          <div className="flex gap-2 rounded-lg border border-line bg-surface-2 p-3">
            <input
              type="url"
              value={pasteUrl}
              onChange={e => setPasteUrl(e.target.value)}
              placeholder="https://example.org/tenders/rfp-notice"
              aria-label="Opportunity URL"
              className={FIELD_INPUT_CLASS}
            />
            <Button
              variant="primary"
              onClick={() => void handleExtractFromUrl()}
              disabled={extractingUrl || !pasteUrl.trim()}
            >
              <Sparkles className="h-3.5 w-3.5" />
              {extractingUrl ? 'Fetching…' : 'Fetch & Extract'}
            </Button>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-line p-4 text-center">
            <input
              type="file"
              accept="image/*,.pdf"
              id="manual-file-input"
              className="hidden"
              onChange={e => {
                const f = e.target.files?.[0];
                if (f) void handleManualFilePicked(f);
                e.target.value = '';
              }}
            />
            {manualFile ? (
              <div className="flex items-center justify-between">
                <span className="truncate text-xs font-medium">{manualFile.filename}</span>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => void handleAutoFillManualWithAi()}
                    disabled={extractingManualAi}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {extractingManualAi ? 'Extracting…' : 'Extract with AI'}
                  </Button>
                  <button
                    type="button"
                    onClick={() => setManualFile(null)}
                    className="cursor-pointer text-ink-muted hover:text-ink"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ) : (
              <label htmlFor="manual-file-input" className="cursor-pointer text-xs text-ink-muted hover:text-ink">
                Upload image or PDF to extract details with AI
              </label>
            )}
          </div>
        )}

        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-ink-muted">Title *</span>
          <input
            value={manualForm.title}
            onChange={e => setManualForm({ ...manualForm, title: e.target.value })}
            placeholder="e.g. Procurement of Solar PV System for DHQ Hospital"
            className={FIELD_INPUT_CLASS}
          />
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-muted">Organization *</span>
            <input
              value={manualForm.organization}
              onChange={e => setManualForm({ ...manualForm, organization: e.target.value })}
              placeholder="Procuring agency"
              className={FIELD_INPUT_CLASS}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-muted">Reference no.</span>
            <input
              value={manualForm.reference_no}
              onChange={e => setManualForm({ ...manualForm, reference_no: e.target.value })}
              placeholder="e.g. PPRA-2026-104"
              className={`${FIELD_INPUT_CLASS} font-mono`}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-muted">Closing date</span>
            <input
              type="date"
              value={manualForm.closing_date}
              onChange={e => setManualForm({ ...manualForm, closing_date: e.target.value })}
              className={`${FIELD_INPUT_CLASS} font-mono`}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink-muted">Estimated value</span>
            <input
              value={manualForm.estimated_value}
              onChange={e => setManualForm({ ...manualForm, estimated_value: e.target.value })}
              placeholder="e.g. PKR 25,000,000"
              className={FIELD_INPUT_CLASS}
            />
          </label>
        </div>

        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-ink-muted">Direct portal URL</span>
          <input
            value={manualForm.direct_url}
            onChange={e => setManualForm({ ...manualForm, direct_url: e.target.value })}
            placeholder="https://..."
            className={FIELD_INPUT_CLASS}
          />
        </label>

        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-ink-muted">Summary / Scope</span>
          <textarea
            rows={4}
            value={manualForm.description}
            onChange={e => setManualForm({ ...manualForm, description: e.target.value })}
            placeholder="Enter tender scope, requirements…"
            className={FIELD_INPUT_CLASS}
          />
        </label>

        <div className="flex justify-end gap-2">
          <Button onClick={handleClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={creatingManual || !manualForm.title.trim()}
            onClick={() => void handleCreateManualTender()}
          >
            {creatingManual ? 'Creating…' : 'Create tender'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
