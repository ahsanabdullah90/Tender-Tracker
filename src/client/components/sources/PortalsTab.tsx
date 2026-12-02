import { useState } from 'react';
import { ExternalLink, KeyRound, Pencil, Plus, Search, Trash2, TriangleAlert } from 'lucide-react';
import type { PortalHealth } from '../../../shared/types';
import { isSafeHttpUrl } from '../../../shared/documentUtils';
import { Button, Chip, Dialog, EmptyState, FIELD_INPUT_CLASS, Panel, Tabs } from '../../ui';
import { apiMutate } from '../../utils/apiClient';
import { formatRelativeAge, isPortalOffline } from '../../utils/format';
import { friendlyPortalError, portalErrorDetail } from '../../utils/portalErrors';
import { PortalCredentialsModal } from '../PortalCredentialsModal';
import { Field, SourcesScreenProps } from './shared';
import { asErrorLike } from '../../../shared/errors.js';

type PortalState = 'working' | 'verify' | 'offline';

function portalState(p: PortalHealth): PortalState {
  if (p.status === 'hitl_required') return 'verify';
  if (isPortalOffline(p)) return 'offline';
  return 'working';
}

function normalizeUrlInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

export function PortalsTab(
  props: Pick<
    SourcesScreenProps,
    | 'portals'
    | 'onUpdatePortal'
    | 'onAddPortal'
    | 'onDeletePortal'
    | 'onPortalsChanged'
    | 'onLaunchHitl'
    | 'onVerifyHitl'
    | 'onScanSinglePortal'
  >
) {
  const { portals } = props;
  const [editing, setEditing] = useState<PortalHealth | null>(null);
  const [form, setForm] = useState({ portal_name: '', website_url: '' });
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [savingAdd, setSavingAdd] = useState(false);
  const [addForm, setAddForm] = useState({
    portal_name: '',
    website_url: '',
    category: 'Provincial',
    tier: 'http',
    access_mode: 'public',
    login_url: ''
  });
  const [addError, setAddError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<PortalHealth | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [removeUnreviewedOnDelete, setRemoveUnreviewedOnDelete] = useState(false);
  const [credentialsFor, setCredentialsFor] = useState<PortalHealth | null>(null);
  const [verifyingIds, setVerifyingIds] = useState<Set<string>>(() => new Set());
  const [healing, setHealing] = useState(false);
  const [healMessage, setHealMessage] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [view, setView] = useState<'all' | 'attention' | 'working'>('all');
  const [query, setQuery] = useState('');

  const working = portals.filter(p => portalState(p) === 'working').length;

  const startEdit = (p: PortalHealth) => {
    setEditing(p);
    setHealMessage(null);
    setEditError(null);
    setForm({
      portal_name: p.portal_name,
      website_url: p.tenders_url || p.base_url || ''
    });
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
      props.onPortalsChanged?.();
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

  const attentionCount = portals.filter(p => portalState(p) !== 'working').length;
  const latestSuccess = portals
    .map(p => p.last_success_at)
    .filter((x): x is string => Boolean(x))
    .sort()
    .reverse()[0];

  const q = query.trim().toLowerCase();
  const visible = portals.filter(p => {
    const state = portalState(p);
    if (view === 'attention' && state === 'working') return false;
    if (view === 'working' && state !== 'working') return false;
    if (!q) return true;
    return [p.portal_name, p.category, p.tenders_url, p.base_url, p.portal_id]
      .filter(Boolean)
      .some(s => String(s).toLowerCase().includes(q));
  });
  const groups = new Map<string, PortalHealth[]>();
  for (const p of visible) {
    const key = p.category || 'Other';
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const orderedGroups = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const stateOrder: PortalState[] = ['verify', 'offline', 'working'];

  const renderRow = (p: PortalHealth) => {
    const state = portalState(p);
    const website = p.tenders_url || p.base_url;
    const isAutoHealed = Boolean(p.verified_status && p.verified_status.startsWith('Auto-healed'));
    const errorText = friendlyPortalError(p.last_error_code, p.last_error_message);
    return (
      <li
        key={p.portal_id}
        className="flex items-center justify-between gap-4 border-b border-line px-5 py-3.5 last:border-b-0"
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-semibold">{p.portal_name}</span>
            {isAutoHealed && <Chip tone="accent">Auto-healed</Chip>}
            {p.consecutive_zero_yields > 0 && p.status === 'online' && <Chip tone="warn">0 tenders — check URL</Chip>}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-body-sm">
            {isSafeHttpUrl(website) ? (
              <a
                href={website}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-mono text-caption text-accent hover:underline"
                onClick={e => e.stopPropagation()}
              >
                <span className="truncate max-w-[280px] sm:max-w-[420px]">{website}</span>
                <ExternalLink className="h-3 w-3 shrink-0 opacity-70" />
              </a>
            ) : website ? (
              <span className="inline-flex items-center gap-1 font-mono text-caption text-ink-muted">
                <span className="truncate max-w-[280px] sm:max-w-[420px]">{website}</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 font-mono text-caption font-medium text-danger">
                <TriangleAlert aria-hidden="true" className="h-3 w-3" />
                Missing website address
              </span>
            )}
            <span className="text-ink-muted">
              · {formatRelativeAge(p.last_scan_at, { prefix: 'Checked', empty: 'Never checked' })}
              {p.last_items_found > 0 ? ` · ${p.last_items_found} matched` : ''}
            </span>
          </div>
          {errorText && (
            <div
              data-testid="portal-error"
              title={portalErrorDetail(p.last_error_code, p.last_error_message) || undefined}
              className={`mt-1 flex items-center gap-1.5 text-caption ${state === 'working' ? 'text-warn' : 'text-danger'}`}
            >
              <span className="font-semibold">{state === 'working' ? 'Notice:' : 'Problem:'}</span>
              <span className="truncate max-w-[500px]">{errorText}</span>
              {p.last_error_code && <span className="sr-only">(error code {p.last_error_code})</span>}
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {p.status === 'scanning' ? (
            <Chip tone="accent">Scanning…</Chip>
          ) : (
            <>
              {state === 'working' && <Chip tone="ok">Working</Chip>}
              {state === 'verify' && <Chip tone="warn">Needs verification</Chip>}
              {state === 'offline' && <Chip tone="danger">Offline</Chip>}
            </>
          )}

          {state === 'verify' && !verifyingIds.has(p.portal_id) && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                props.onLaunchHitl(p.portal_id);
                setVerifyingIds(prev => new Set(prev).add(p.portal_id));
              }}
            >
              Verify now
            </Button>
          )}
          {state === 'verify' && verifyingIds.has(p.portal_id) && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                props.onVerifyHitl(p.portal_id);
                setVerifyingIds(prev => {
                  const next = new Set(prev);
                  next.delete(p.portal_id);
                  return next;
                });
              }}
            >
              I've finished
            </Button>
          )}
          {state === 'offline' && (
            <Button size="sm" onClick={() => props.onScanSinglePortal(p.portal_id)}>
              Retry
            </Button>
          )}
          {state === 'working' && p.status !== 'scanning' && (
            <Button size="sm" variant="ghost" onClick={() => props.onScanSinglePortal(p.portal_id)}>
              Scan
            </Button>
          )}
          <Button size="sm" variant="ghost" aria-label={`Edit ${p.portal_name}`} onClick={() => startEdit(p)}>
            <Pencil className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            title={`Delete ${p.portal_name}`}
            aria-label={`Delete ${p.portal_name}`}
            className="text-ink-muted hover:bg-danger-soft hover:text-danger"
            onClick={() => {
              setRemoveUnreviewedOnDelete(false);
              setDeleting(p);
            }}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      </li>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-xl border border-line bg-surface p-4">
        <div>
          <h2 className="text-base font-bold text-ink flex items-center gap-2">
            Procurement portals
            <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs font-semibold text-ink-muted">
              {portals.length}
            </span>
          </h2>
          <p className="text-xs text-ink-muted mt-0.5" data-testid="portals-summary">
            <span className="font-semibold text-ink">
              {working} of {portals.length} portals are working.
            </span>
            {latestSuccess && <> {formatRelativeAge(latestSuccess, { prefix: 'Last success' })}.</>} Add or remove
            provincial and federal portals at any time.
          </p>
        </div>
        <Button
          variant="primary"
          className="shrink-0"
          onClick={() => {
            setAdding(true);
            setAddError(null);
          }}
        >
          <Plus className="h-4 w-4" /> Add portal
        </Button>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <Tabs
          label="Show portals"
          value={view}
          onChange={setView}
          items={[
            { id: 'all', label: 'All', count: portals.length, controls: 'portal-list' },
            { id: 'attention', label: 'Needs attention', count: attentionCount, controls: 'portal-list' },
            { id: 'working', label: 'Working', count: working, controls: 'portal-list' }
          ]}
        />
        <label className="relative mb-1 block w-full sm:w-72">
          <span className="sr-only">Search portals</span>
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
          />
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search by name, category or address"
            className={`${FIELD_INPUT_CLASS} pl-9`}
          />
        </label>
      </div>

      <div id="portal-list" role="tabpanel" aria-label="Portals" className="space-y-4">
        {orderedGroups.length === 0 ? (
          <Panel>
            <EmptyState
              title={
                q
                  ? 'No portals match your search'
                  : view === 'attention'
                    ? 'Every portal is working'
                    : 'No portals here'
              }
              body={q ? 'Try a different name, category or web address.' : undefined}
            />
          </Panel>
        ) : (
          orderedGroups.map(([category, list]) => (
            <section key={category} aria-labelledby={`portal-group-${category}`}>
              <h3
                id={`portal-group-${category}`}
                className="mb-1.5 flex items-center gap-2 px-1 text-xs font-semibold uppercase tracking-wider text-ink-muted"
              >
                {category} <span className="font-mono normal-case">{list.length}</span>
              </h3>
              <Panel>
                <ul>
                  {[...list]
                    .sort((a, b) => stateOrder.indexOf(portalState(a)) - stateOrder.indexOf(portalState(b)))
                    .map(renderRow)}
                </ul>
              </Panel>
            </section>
          ))
        )}
      </div>
      <Dialog
        open={Boolean(editing)}
        onClose={() => {
          setEditing(null);
          setEditError(null);
        }}
        title={editing ? `Edit ${editing.portal_name}` : ''}
        footer={
          <div className="flex w-full items-center justify-between">
            <Button
              variant="danger"
              onClick={() => {
                const toDel = editing;
                setEditing(null);
                setEditError(null);
                setRemoveUnreviewedOnDelete(false);
                setDeleting(toDel);
              }}
            >
              <Trash2 className="h-4 w-4" /> Delete portal
            </Button>
            <div className="flex items-center gap-2">
              <Button
                onClick={() => {
                  setEditing(null);
                  setEditError(null);
                }}
                disabled={savingEdit}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={
                  savingEdit ||
                  !form.portal_name.trim() ||
                  (Boolean(editing?.tenders_url || editing?.base_url) && !form.website_url.trim())
                }
                onClick={async () => {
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
                    const ok = await props.onUpdatePortal(editing.portal_id, payload);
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
                }}
              >
                {savingEdit ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          <Field label="Portal name">
            <input
              value={form.portal_name}
              onChange={e => setForm({ ...form, portal_name: e.target.value })}
              className={FIELD_INPUT_CLASS}
              placeholder="e.g. Punjab PPRA"
            />
          </Field>
          <Field label="Website address">
            <input
              value={form.website_url}
              onChange={e => setForm({ ...form, website_url: e.target.value })}
              className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
              placeholder="https://..."
            />
          </Field>
          {healMessage && <div className="rounded-lg bg-surface-2 px-3 py-2 text-xs text-ink-muted">{healMessage}</div>}
          {editError && <div className="rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{editError}</div>}
          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={healing || !form.website_url.trim()} onClick={() => void runAutoHealInDialog()}>
              {healing ? 'Searching website…' : 'Auto-find tender page'}
            </Button>
            {editing?.is_builtin !== false && editing?.verified_status !== 'User-added portal' && (
              <Button disabled={resetting} variant="ghost" onClick={() => void resetToDefaultUrl()}>
                {resetting ? 'Resetting…' : 'Reset to default URL'}
              </Button>
            )}
            <Button
              onClick={() => {
                setCredentialsFor(editing);
                setEditing(null);
                setEditError(null);
              }}
            >
              <KeyRound className="h-4 w-4" /> Login details
            </Button>
          </div>
        </div>
      </Dialog>

      <PortalCredentialsModal
        portal={credentialsFor}
        isOpen={Boolean(credentialsFor)}
        onClose={() => setCredentialsFor(null)}
        onSuccess={() => {
          if (credentialsFor) {
            void Promise.resolve(props.onUpdatePortal(credentialsFor.portal_id, { status: 'online' })).catch(() => {});
          }
        }}
      />

      <Dialog
        open={adding}
        onClose={() => {
          if (!savingAdd) setAdding(false);
        }}
        title="Add procurement portal"
        footer={
          <>
            <Button onClick={() => setAdding(false)} disabled={savingAdd}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={savingAdd || !addForm.portal_name.trim() || !addForm.website_url.trim()}
              onClick={async () => {
                if (savingAdd || !addForm.portal_name.trim() || !addForm.website_url.trim()) return;
                setSavingAdd(true);
                setAddError(null);
                const websiteUrl = normalizeUrlInput(addForm.website_url);
                const loginUrl = addForm.login_url.trim() ? normalizeUrlInput(addForm.login_url) : undefined;
                try {
                  if (props.onAddPortal) {
                    const ok = await props.onAddPortal({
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
                  setAdding(false);
                  setAddForm({
                    portal_name: '',
                    website_url: '',
                    category: 'Provincial',
                    tier: 'http',
                    access_mode: 'public',
                    login_url: ''
                  });
                } catch (errCaught) {
                  const err = asErrorLike(errCaught);
                  setAddError(err?.message || 'Failed to add portal');
                } finally {
                  setSavingAdd(false);
                }
              }}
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
          <Field label="Tenders website address">
            <input
              value={addForm.website_url}
              onChange={e => setAddForm({ ...addForm, website_url: e.target.value })}
              className={`${FIELD_INPUT_CLASS} font-mono text-body-sm`}
              placeholder="https://example.gov.pk/tenders"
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
                    tier: e.target.value === 'cloudflare' ? 'playwright' : addForm.tier
                  })
                }
                className={FIELD_INPUT_CLASS}
              >
                <option value="public">Public (open)</option>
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

      <Dialog
        open={Boolean(deleting)}
        onClose={() => {
          if (!deletingBusy) {
            setDeleting(null);
            setDeleteError(null);
            setRemoveUnreviewedOnDelete(false);
          }
        }}
        title="Delete this portal?"
        footer={
          <>
            <Button
              onClick={() => {
                setDeleting(null);
                setDeleteError(null);
                setRemoveUnreviewedOnDelete(false);
              }}
              disabled={deletingBusy}
            >
              Keep it
            </Button>
            <Button
              variant="danger"
              disabled={deletingBusy}
              onClick={async () => {
                if (!deleting || deletingBusy) return;
                setDeletingBusy(true);
                setDeleteError(null);
                try {
                  if (props.onDeletePortal) {
                    const ok = removeUnreviewedOnDelete
                      ? await props.onDeletePortal(deleting.portal_id, { removeUnreviewedTenders: true })
                      : await props.onDeletePortal(deleting.portal_id);
                    if (ok === false) {
                      throw new Error('Could not delete portal');
                    }
                  } else if (removeUnreviewedOnDelete) {
                    await apiMutate(`/api/portals/${deleting.portal_id}`, 'DELETE', { removeUnreviewedTenders: true });
                  } else {
                    await apiMutate(`/api/portals/${deleting.portal_id}`, 'DELETE');
                  }
                  setDeleting(null);
                  setRemoveUnreviewedOnDelete(false);
                } catch (errCaught) {
                  const err = asErrorLike(errCaught);
                  setDeleteError(err?.message || 'Could not delete portal');
                } finally {
                  setDeletingBusy(false);
                }
              }}
            >
              {deletingBusy ? 'Deleting…' : 'Delete'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <p className="text-ink-muted">
            Are you sure you want to remove <span className="font-semibold text-ink">{deleting?.portal_name}</span>?
            This will exclude it from future scans and crawler runs.
          </p>
          {deleteError && (
            <div role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">
              {deleteError}
            </div>
          )}
          <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-xs">
            <input
              type="checkbox"
              checked={removeUnreviewedOnDelete}
              onChange={e => setRemoveUnreviewedOnDelete(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
            />
            <span className="text-ink">
              Also remove unreviewed inbox tenders from this portal
              <span className="mt-0.5 block text-2xs text-ink-muted">
                (Bookmarked tenders and active pipeline bids are always preserved.)
              </span>
            </span>
          </label>
        </div>
      </Dialog>
    </div>
  );
}
