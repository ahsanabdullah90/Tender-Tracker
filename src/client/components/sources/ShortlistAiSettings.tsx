import { useCallback, useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { ShortlistRunReport, ShortlistStatusResponse } from '../../../shared/shortlistTypes';
import { asErrorLike } from '../../../shared/errors.js';
import { Button, Chip, FIELD_INPUT_CLASS } from '../../ui';
import { apiJson, apiMutate } from '../../utils/apiClient';
import { DataSection, Field, type StorageSummary } from './shared';

interface ShortlistAiSettingsProps {
  storage: StorageSummary | null;
  onMessage: (msg: string) => void;
  onReload: () => Promise<void>;
}

/** Settings card for local BGE/reranker shortlisting and optional free-tier Groq batch AI triage. */
export function ShortlistAiSettings({ storage, onMessage, onReload }: ShortlistAiSettingsProps) {
  const [statusOverride, setStatusOverride] = useState<ShortlistStatusResponse | null>(null);
  const [groqKeyInput, setGroqKeyInput] = useState('');
  const [groqModelDraft, setGroqModelDraft] = useState<string | null>(null);
  const [savingGroq, setSavingGroq] = useState(false);
  const [runningShortlist, setRunningShortlist] = useState(false);

  const status = statusOverride ?? storage?.shortlist ?? null;
  const groqModel = groqModelDraft ?? status?.aiProvider?.groqModel ?? storage?.groq_model ?? 'llama-3.3-70b-versatile';

  const refreshStatus = useCallback(async () => {
    try {
      const data = await apiJson<ShortlistStatusResponse>('/api/shortlist/status');
      if (data && typeof data === 'object' && data.embedding) setStatusOverride(data);
    } catch {
      // Status refresh is optional
    }
  }, []);

  const groqConfigured = status?.aiProvider?.groqConfigured ?? Boolean(storage?.groq_configured);
  const groqMasked = status?.aiProvider?.groqMaskedKey ?? storage?.groq_masked_key ?? null;

  const saveGroqConfig = async (opts: { clearKey?: boolean } = {}) => {
    setSavingGroq(true);
    try {
      const payload = opts.clearKey
        ? { apiKey: '' }
        : {
            model: groqModel.trim() || 'llama-3.3-70b-versatile',
            ...(groqKeyInput.trim() ? { apiKey: groqKeyInput.trim() } : {})
          };
      const res = await apiMutate<{ message?: string }>('/api/ai/groq-config', 'POST', payload);
      setGroqKeyInput('');
      setGroqModelDraft(null);
      onMessage(res.message || 'Groq shortlisting settings saved.');
      await refreshStatus();
      void onReload();
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      onMessage(err?.message || 'Could not save Groq settings.');
    } finally {
      setSavingGroq(false);
    }
  };

  const runShortlistNow = async () => {
    setRunningShortlist(true);
    try {
      const res = await apiMutate<{ report: ShortlistRunReport; status: ShortlistStatusResponse }>(
        '/api/shortlist/run',
        'POST',
        { mode: 'auto', limit: 60 }
      );
      setStatusOverride(res.status);
      const r = res.report;
      onMessage(
        r.scored > 0
          ? `Shortlisted ${r.scored} Inbox tender(s)${r.aiProvider ? ` (with ${r.aiProvider})` : ''}.`
          : 'No tenders scored yet. Track/bookmark at least 2 tenders or add a Groq/Gemini key.'
      );
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      onMessage(err?.message || 'Could not run Inbox shortlisting.');
    } finally {
      setRunningShortlist(false);
    }
  };

  return (
    <DataSection
      title="Smart shortlisting (local ML & free Groq triage)"
      description="Ranks open Inbox tenders using your Tracked/Passed history, local ONNX embeddings & cross-encoder reranker, and optional free-tier Groq batch AI for public notices."
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Chip tone={status?.embedding?.onnxPipelineLoaded ? 'ok' : 'neutral'}>
            Embeddings: {status?.embedding?.modelId || 'Xenova/bge-small-en-v1.5'}
          </Chip>
          <Chip tone={status?.reranker?.loaded ? 'ok' : 'neutral'}>
            Reranker: {status?.reranker?.loaded ? 'Loaded' : 'Loads on demand'} (ms-marco-MiniLM-L-6-v2)
          </Chip>
          <Chip tone={status?.personalTraining?.ready ? 'ok' : 'neutral'}>
            History: {status?.personalTraining?.positiveCount ?? 0} tracked ·{' '}
            {status?.personalTraining?.negativeCount ?? 0} passed
          </Chip>
          {typeof status?.inboxTotalCount === 'number' && (
            <Chip tone="neutral">
              Inbox scored: {status?.inboxScoredCount ?? 0}/{status.inboxTotalCount}
            </Chip>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-ink-muted">Groq free-tier status:</span>
          {groqConfigured ? (
            <Chip tone="ok">
              Connected ({groqMasked || 'Active'}) · {groqModel}
            </Chip>
          ) : (
            <Chip>Not configured (optional; falls back to Gemini/local ML)</Chip>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Groq model">
            <input
              value={groqModel}
              onChange={e => setGroqModelDraft(e.target.value)}
              placeholder="llama-3.3-70b-versatile"
              className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
            />
          </Field>
          <Field label="Groq API key (console.groq.com)">
            <input
              type="password"
              autoComplete="off"
              value={groqKeyInput}
              onChange={e => setGroqKeyInput(e.target.value)}
              placeholder={groqConfigured ? 'Enter a new key to replace…' : 'Paste gsk_… free key'}
              className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
            />
          </Field>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            disabled={savingGroq || (!groqKeyInput.trim() && !groqConfigured)}
            onClick={() => void saveGroqConfig()}
          >
            {savingGroq ? 'Saving…' : 'Save Groq settings'}
          </Button>
          {groqConfigured && (
            <Button disabled={savingGroq} onClick={() => void saveGroqConfig({ clearKey: true })}>
              Remove Groq key
            </Button>
          )}
          <Button variant="secondary" disabled={runningShortlist} onClick={() => void runShortlistNow()}>
            <Sparkles aria-hidden="true" className="h-3.5 w-3.5 text-accent" />
            {runningShortlist ? 'Shortlisting…' : 'Run shortlist now'}
          </Button>
        </div>
      </div>
    </DataSection>
  );
}
