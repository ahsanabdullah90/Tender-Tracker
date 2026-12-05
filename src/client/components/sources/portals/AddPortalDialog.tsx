/** Add-portal dialog: name, tenders address, category, access type, engine tier and optional login URL. */
import { useState } from 'react';
import { asErrorLike } from '../../../../shared/errors.js';
import { Button, Dialog, FIELD_INPUT_CLASS } from '../../../ui';
import { apiMutate } from '../../../utils/apiClient';
import { Field, type SourcesScreenProps } from '../shared';
import { normalizeUrlInput } from './portalHelpers';

const EMPTY_ADD_FORM = {
  portal_name: '',
  website_url: '',
  category: 'Provincial',
  tier: 'http',
  access_mode: 'public',
  login_url: ''
};

export interface AddPortalDialogProps {
  open: boolean;
  onClose: () => void;
  onAddPortal: SourcesScreenProps['onAddPortal'];
}

export function AddPortalDialog({ open, onClose, onAddPortal }: AddPortalDialogProps) {
  const [savingAdd, setSavingAdd] = useState(false);
  const [addForm, setAddForm] = useState(EMPTY_ADD_FORM);
  const [addError, setAddError] = useState<string | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setAddError(null);
  }

  const submit = async () => {
    if (savingAdd || !addForm.portal_name.trim() || !addForm.website_url.trim()) return;
    setSavingAdd(true);
    setAddError(null);
    const websiteUrl = normalizeUrlInput(addForm.website_url);
    const loginUrl = addForm.login_url.trim() ? normalizeUrlInput(addForm.login_url) : undefined;
    try {
      if (onAddPortal) {
        const ok = await onAddPortal({
          portal_name: addForm.portal_name.trim(),
          tenders_url: websiteUrl,
          base_url: websiteUrl,
          category: addForm.category,
          tier: addForm.tier,
          access_mode: addForm.access_mode,
          login_url: loginUrl
        });
        if (ok === false) {
          throw new Error('Failed to add portal');
        }
      } else {
        await apiMutate('/api/portals', 'POST', {
          portal_name: addForm.portal_name.trim(),
          tenders_url: websiteUrl,
          category: addForm.category,
          tier: addForm.tier,
          access_mode: addForm.access_mode,
          login_url: loginUrl
        });
      }
      onClose();
      setAddForm(EMPTY_ADD_FORM);
    } catch (errCaught) {
      const err = asErrorLike(errCaught);
      setAddError(err?.message || 'Failed to add portal');
    } finally {
      setSavingAdd(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!savingAdd) onClose();
      }}
      title="Add procurement portal"
      footer={
        <>
          <Button onClick={onClose} disabled={savingAdd}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={savingAdd || !addForm.portal_name.trim() || !addForm.website_url.trim()}
            onClick={() => void submit()}
          >
            {savingAdd ? 'Adding…' : 'Add portal'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Portal name">
          <input
            autoFocus
            value={addForm.portal_name}
            onChange={e => setAddForm({ ...addForm, portal_name: e.target.value })}
            className={FIELD_INPUT_CLASS}
            placeholder="e.g. Sindh Irrigation Department"
          />
        </Field>
        <Field label={addForm.access_mode === 'rss' ? 'RSS / Atom feed URL' : 'Tenders website address'}>
          <input
            value={addForm.website_url}
            onChange={e => setAddForm({ ...addForm, website_url: e.target.value })}
            className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
            placeholder={
              addForm.access_mode === 'rss'
                ? 'https://www.google.com/alerts/feeds/... or https://example.org/feed/'
                : 'https://example.gov.pk/tenders'
            }
          />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Category">
            <select
              value={addForm.category}
              onChange={e => setAddForm({ ...addForm, category: e.target.value })}
              className={FIELD_INPUT_CLASS}
            >
              <option value="Federal">Federal</option>
              <option value="Provincial">Provincial</option>
              <option value="Regulatory">Regulatory</option>
              <option value="Energy & Power">Energy & Power</option>
              <option value="Education & Skills">Education & Skills</option>
              <option value="Autonomous">Autonomous</option>
              <option value="Multilateral">Multilateral</option>
            </select>
          </Field>
          <Field label="Access type">
            <select
              value={addForm.access_mode}
              onChange={e =>
                setAddForm({
                  ...addForm,
                  access_mode: e.target.value,
                  tier:
                    e.target.value === 'cloudflare' ? 'playwright' : e.target.value === 'rss' ? 'http' : addForm.tier
                })
              }
              className={FIELD_INPUT_CLASS}
            >
              <option value="public">Public (open)</option>
              <option value="rss">RSS / Google Alerts feed</option>
              <option value="login_required">Login required</option>
              <option value="cloudflare">Cloudflare / CAPTCHA</option>
            </select>
          </Field>
          <Field label="Scraper engine tier">
            <select
              value={addForm.tier}
              onChange={e => setAddForm({ ...addForm, tier: e.target.value })}
              className={FIELD_INPUT_CLASS}
            >
              <option value="http">Fast (plain HTTP)</option>
              <option value="playwright">Full browser</option>
            </select>
          </Field>
        </div>
        {addForm.access_mode === 'login_required' && (
          <Field label="Login page URL (optional)">
            <input
              value={addForm.login_url}
              onChange={e => setAddForm({ ...addForm, login_url: e.target.value })}
              className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
              placeholder="https://example.gov.pk/login"
            />
          </Field>
        )}
        {addError && <div className="rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{addError}</div>}
      </div>
    </Dialog>
  );
}
