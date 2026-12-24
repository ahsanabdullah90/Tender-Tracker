import { useCallback, useEffect, useState } from 'react';
import type {
  ComplianceMatrix,
  CoverageStatus,
  RequirementCategory,
  ScoringKind
} from '../../../../shared/requirementTypes';
import { asErrorLike } from '../../../../shared/errors.js';
import { apiJson, apiMutate } from '../../../utils/apiClient';
import type { ScoreRulesChange } from './CriterionScoring';

export type MatrixBusy = 'read' | 'export' | 'edit' | null;

function validMatrix(value: unknown): value is ComplianceMatrix {
  return Boolean(value) && typeof value === 'object' && Array.isArray((value as ComplianceMatrix).rows);
}

/** The compliance matrix of one tender (S1) with the read, edit, add, delete and Excel export actions. */
export function useComplianceMatrix(tenderId: string) {
  const [matrix, setMatrix] = useState<ComplianceMatrix | null>(null);
  const [busy, setBusy] = useState<MatrixBusy>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const apply = useCallback((next: unknown) => {
    if (validMatrix(next)) setMatrix(next);
  }, []);

  const load = useCallback(async () => {
    try {
      apply(await apiJson<ComplianceMatrix>(`/api/compliance/tender/${tenderId}`));
      setError(null);
    } catch (errCaught) {
      setError(asErrorLike(errCaught)?.message || 'Could not load the compliance matrix.');
    }
  }, [tenderId, apply]);

  // oxlint-disable-next-line react/set-state-in-effect -- async fetch syncs with the API; state is set after await
  useEffect(() => void load(), [load]);

  const run = async (kind: Exclude<MatrixBusy, null>, work: () => Promise<unknown>, failure: string) => {
    setBusy(kind);
    setNotice(null);
    try {
      apply(await work());
      setError(null);
    } catch (errCaught) {
      setError(asErrorLike(errCaught)?.message || failure);
    } finally {
      setBusy(null);
    }
  };

  const readFromRfp = (force: boolean) =>
    run(
      'read',
      () => apiMutate(`/api/compliance/tender/${tenderId}/extract`, 'POST', { force }),
      'Could not read the requirements from the RFP.'
    );

  const setStatus = (id: string, status: CoverageStatus | null) =>
    run(
      'edit',
      () => apiMutate(`/api/compliance/requirements/${id}`, 'PATCH', { status_override: status }),
      'Could not change the status.'
    );

  const setNote = (id: string, note: string) =>
    run('edit', () => apiMutate(`/api/compliance/requirements/${id}`, 'PATCH', { note }), 'Could not save the note.');

  const setScoring = (id: string, scoring: ScoringKind | null) =>
    run(
      'edit',
      () => apiMutate(`/api/compliance/requirements/${id}`, 'PATCH', { scoring }),
      'Could not change how this line is scored.'
    );

  const setRules = (id: string, change: ScoreRulesChange) =>
    run(
      'edit',
      () => apiMutate(`/api/compliance/requirements/${id}`, 'PATCH', change),
      'Could not save the marking bands.'
    );

  const remove = (id: string) =>
    run('edit', () => apiMutate(`/api/compliance/requirements/${id}`, 'DELETE'), 'Could not delete the line.');

  const add = (text: string, category: RequirementCategory) =>
    run(
      'edit',
      () => apiMutate(`/api/compliance/tender/${tenderId}/requirements`, 'POST', { text, category }),
      'Could not add the line.'
    );

  /** Downloads the Excel file; the server also saves a copy in the bid folder's 02 Internal Analysis when it can. */
  const exportExcel = async () => {
    setBusy('export');
    setNotice(null);
    try {
      const res = await fetch(`/api/compliance/tender/${tenderId}/export`, { method: 'POST' });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message || `HTTP ${res.status}`);
      }
      const saved = decodeURIComponent(res.headers.get('X-Saved-To') || '');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download =
        /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] ?? 'Compliance Matrix.xlsx';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice(
        saved
          ? `Saved to ${saved}`
          : 'Downloaded. Turn on OneDrive bid folders to also save it in 02 Internal Analysis.'
      );
      setError(null);
    } catch (errCaught) {
      setError(asErrorLike(errCaught)?.message || 'Could not export the matrix.');
    } finally {
      setBusy(null);
    }
  };

  return {
    matrix,
    busy,
    error,
    notice,
    readFromRfp,
    setStatus,
    setNote,
    setScoring,
    setRules,
    remove,
    add,
    exportExcel
  };
}
