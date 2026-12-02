/** Edit-portal dialog state: name/URL form, save, auto-find tender page (heal) and reset to default URL. */
import { useState } from 'react';
import type { PortalHealth } from '../../../../shared/types';
import { asErrorLike } from '../../../../shared/errors.js';
import { apiMutate } from '../../../utils/apiClient';
import type { SourcesScreenProps } from '../shared';
import { normalizeUrlInput } from './portalHelpers';

export interface PortalEditForm {
  portal_name: string;
  website_url: string;
}

export function usePortalEditor(
  onUpdatePortal: SourcesScreenProps['onUpdatePortal'],
  onPortalsChanged: SourcesScreenProps['onPortalsChanged']
) {
  const [editing, setEditing] = useState<PortalHealth | null>(null);
  const [form, setForm] = useState<PortalEditForm>({ portal_name: '', website_url: '' });
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [healing, setHealing] = useState(false);
  const [healMessage, setHealMessage] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);

  const startEdit = (p: PortalHealth) => {
    setEditing(p);
    setHealMessage(null);
    setEditError(null);
    setForm({
      portal_name: p.portal_name,
      website_url: p.tenders_url || p.base_url || ''
    });
  };

  const closeEdit = () => {
    setEditing(null);
    setEditError(null);
  };

  const runAutoHealInDialog = async () => {
    if (!editing) return;
    setHealing(true);
    setHealMessage(null);
    try {
      const normalizedUrl = normalizeUrlInput(form.website_url);
      if (normalizedUrl && normalizedUrl !== form.website_url) {
        setForm(prev => ({ ...prev, website_url: normalizedUrl }));
      }
      const data = await apiMutate<{ tendersUrl?: string; message?: string }>(
        `/api/portals/${editing.portal_id}/heal`,
        'POST',
        { baseUrl: normalizedUrl }
      );
      if (data.tendersUrl) {
        setForm(prev => ({ ...prev, website_url: data.tendersUrl! }));
        setHealMessage(data.message || `Found tender page: ${data.tendersUrl}`);
      } else {
        setHealMessage(data.message || 'Could not auto-detect tender page from this address.');
      }
    } catch (err) {
      const errData = (err as { data?: { message?: string } } | null)?.data;
      setHealMessage(
        errData !== undefined
          ? errData?.message || 'Could not auto-detect tender page from this address.'
          : 'Auto-discovery request failed.'
      );
    } finally {
      setHealing(false);
    }
  };

  const resetToDefaultUrl = async () => {
    if (!editing) return;
    setResetting(true);
    setHealMessage(null);
    setEditError(null);
    try {
      const data = await apiMutate<{
        portal_name?: string;
        tenders_url?: string;
        base_url?: string;
        status?: PortalHealth['status'];
        message?: string;
      }>(`/api/portals/${editing.portal_id}/reset-default`, 'POST');
      setForm({
        portal_name: data.portal_name || form.portal_name,
        website_url: data.tenders_url || form.website_url
      });
      setHealMessage(data.message || 'Restored official default URL.');
      onPortalsChanged?.();
    } catch (err) {
      const errData = (err as { data?: { message?: string } } | null)?.data;
      setHealMessage(
        errData !== undefined
          ? errData?.message || 'Could not reset portal to default URL.'
          : 'Failed to reset default URL.'
      );
    } finally {
      setResetting(false);
    }
  };

  const saveEdit = async () => {
    if (!editing || savingEdit) return;
    setSavingEdit(true);
    setEditError(null);
    const url = normalizeUrlInput(form.website_url);
    try {
      const payload: Partial<PortalHealth> = {
        portal_name: form.portal_name.trim()
      };
      if (url) {
        payload.tenders_url = url;
        payload.base_url = url;
      }
      const ok = await onUpdatePortal(editing.portal_id, payload);
      if (ok === false) {
        throw new Error('Failed to save portal changes');
      }
      setEditing(null);
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setEditError(err?.message || 'Failed to save portal changes');
    } finally {
      setSavingEdit(false);
    }
  };

  return {
    editing,
    form,
    setForm,
    savingEdit,
    editError,
    healing,
    healMessage,
    resetting,
    startEdit,
    closeEdit,
    runAutoHealInDialog,
    resetToDefaultUrl,
    saveEdit
  };
}

export type PortalEditor = ReturnType<typeof usePortalEditor>;
