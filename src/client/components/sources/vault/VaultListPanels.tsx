/** Firm Vault list panels: the companies registry (lead and JV partners) and the reference documents list. */
import { Building2, FileText, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import type { CompanyProfile, FirmRole, KnowledgeBaseItem } from '../../../../shared/types';
import { Button, Chip, Panel } from '../../../ui';
import { formatBytes, humanizeCode } from '../../../utils/format';

const ROLE_BADGE: Record<FirmRole, { label: string; tone: 'ok' | 'accent' | 'neutral' }> = {
  own_primary: { label: 'Primary', tone: 'ok' },
  own_sister: { label: 'Sister', tone: 'accent' },
  jv_partner: { label: 'JV Partner', tone: 'neutral' }
};

export interface CompaniesPanelProps {
  companies: CompanyProfile[];
  selectedCompanyId: string;
  busyDeleteId: string | null;
  onAdd: () => void;
  onSelect: (id: string) => void;
  onEdit: (company: CompanyProfile) => void;
  onDelete: (company: CompanyProfile) => void;
  /** The other profiles a JV partner can also be used in (P-4b); empty with one profile. */
  otherProfiles?: Array<{ id: string; name: string }>;
  onShare?: (company: CompanyProfile, profileId: string) => void;
}

export function CompaniesPanel({
  companies,
  selectedCompanyId,
  busyDeleteId,
  onAdd,
  onSelect,
  onEdit,
  onDelete,
  otherProfiles = [],
  onShare
}: CompaniesPanelProps) {
  return (
    <Panel className="p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Building2 className="h-4 w-4 text-accent" />
          <h2 className="text-sm font-bold">Companies (lead and JV partners)</h2>
        </div>
        <Button size="sm" onClick={onAdd}>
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
              onClick={() => onSelect(c.id)}
              className="cursor-pointer text-left"
            >
              <div className="flex flex-wrap items-center gap-1.5 font-bold">
                <span>{c.short_name}</span>
                {(() => {
                  const badge = ROLE_BADGE[c.firm_role ?? 'own_primary'];
                  return <Chip tone={badge.tone}>{badge.label}</Chip>;
                })()}
              </div>
              <div className="text-2xs text-ink-muted">
                {c.legal_name}
                {c.ntn ? ` · NTN ${c.ntn}` : ''}
              </div>
              {((c.registrations && c.registrations.length > 0) || c.logo_path || c.letterhead_path) && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {(c.registrations ?? []).map(r => {
                    const today = new Date().toISOString().slice(0, 10);
                    const expired = Boolean(r.validUntil && r.validUntil.slice(0, 10) < today);
                    const label =
                      r.authorityKey === 'pec' && r.pecCategory
                        ? `PEC ${r.pecCategory}`
                        : r.regNo
                          ? `${r.authorityLabel} ${r.regNo}`
                          : r.authorityLabel;
                    return (
                      <Chip key={r.id} tone={expired ? 'warn' : 'neutral'}>
                        {label}
                        {expired ? ' (Expired)' : ''}
                      </Chip>
                    );
                  })}
                  {c.logo_path && <Chip tone="ok">Logo</Chip>}
                  {c.letterhead_path && <Chip tone="ok">Letterhead</Chip>}
                </div>
              )}
            </button>
            <div className="flex items-center gap-1 pt-0.5">
              <button
                type="button"
                aria-label={`Edit ${c.short_name}`}
                onClick={() => onEdit(c)}
                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-ink"
              >
                <Pencil className="h-3 w-3" />
              </button>
              <button
                type="button"
                aria-label={`Delete ${c.short_name}`}
                disabled={busyDeleteId === c.id}
                onClick={() => onDelete(c)}
                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-danger disabled:opacity-50"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
            {c.firm_role === 'jv_partner' &&
              onShare &&
              otherProfiles.map(p => (
                <Button key={p.id} size="sm" variant="ghost" onClick={() => onShare(c, p.id)}>
                  Also use in {p.name}
                </Button>
              ))}
          </div>
        ))}
      </div>
    </Panel>
  );
}

export interface ReferenceDocumentsPanelProps {
  documents: KnowledgeBaseItem[];
  canUpload: boolean;
  extractingDocId: string | null;
  busyDeleteId: string | null;
  onUpload: () => void;
  onExtract: (doc: KnowledgeBaseItem) => void;
  onDelete: (doc: KnowledgeBaseItem) => void;
}

export function ReferenceDocumentsPanel({
  documents,
  canUpload,
  extractingDocId,
  busyDeleteId,
  onUpload,
  onExtract,
  onDelete
}: ReferenceDocumentsPanelProps) {
  return (
    <Panel className="p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-accent" />
          <h2 className="text-sm font-bold">Reference documents</h2>
        </div>
        <Button size="sm" disabled={!canUpload} onClick={onUpload}>
          <Upload className="h-3.5 w-3.5" />
          Upload documents
        </Button>
      </div>

      {documents.length === 0 ? (
        <p className="text-xs text-ink-muted">
          No documents yet. Upload past proposals, CVs, work orders or certificates.
        </p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {documents.map(doc => (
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
                  onClick={() => onExtract(doc)}
                >
                  {extractingDocId === doc.id ? 'Extracting…' : 'Extract cards'}
                </Button>
                <button
                  type="button"
                  aria-label={`Delete ${doc.title}`}
                  disabled={busyDeleteId === doc.id}
                  onClick={() => onDelete(doc)}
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
  );
}
