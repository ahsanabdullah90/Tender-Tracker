import React from 'react';
import type { PriorityModelStatus } from '../../../shared/priorityModel';
import type { DomainTrack, PortalHealth } from '../../../shared/types';
import type { KeywordChangePreview, KeywordChangeRequest, KeywordGroupInput } from '../../../shared/keywordChangeTypes';
import { Panel } from '../../ui';

export type SourcesTab = 'keywords' | 'portals' | 'vault' | 'data' | 'settings';
export type SettingsSubTab = 'general' | 'appearance' | 'ai' | 'alerts' | 'onedrive' | 'storage' | 'danger';

export type {
  DigestAlertCounts,
  BackupEntry,
  BackupKind,
  BackupStatus,
  StorageSummary
} from '../../../shared/storageTypes';

/** A portal the operator adds by hand from the Portals tab. */
export interface NewPortalInput {
  portal_name: string;
  tenders_url: string;
  base_url?: string;
  category?: string;
  tier?: string;
  access_mode?: string;
  login_url?: string;
}

export interface SourcesScreenProps {
  initialTab?: SourcesTab;
  /** Header-right controls supplied by App (notification bell). */
  headerActions?: React.ReactNode;
  initialSettingsTab?: SettingsSubTab;
  onVaultWarningsChange?: (count: number) => void;
  tracks: DomainTrack[];
  portals: PortalHealth[];
  /** May reject; the Keywords dialog then stays open and shows the error inline. */
  onSaveTrack: (track: KeywordGroupInput) => Promise<void> | void;
  /** May reject; the delete dialog then stays open and shows the error inline. */
  onDeleteTrack: (id: string) => Promise<void> | void;
  /** What a keyword change would move; null when unknown (the change then saves without asking). */
  onPreviewTrackChange?: (changes: KeywordChangeRequest[]) => Promise<KeywordChangePreview | null>;
  /** Saves changes such as the common ignore list as one history entry. */
  onApplyKeywordChanges?: (changes: KeywordChangeRequest[]) => Promise<void>;
  /** Undoes one entry of the keyword change history. */
  onUndoKeywordChange?: (changeId: string) => Promise<void>;
  onUpdatePortal: (portalId: string, updates: Partial<PortalHealth>) => Promise<boolean> | void;
  onAddPortal?: (portal: NewPortalInput) => Promise<boolean> | void;
  onDeletePortal?: (portalId: string, options?: { removeUnreviewedTenders?: boolean }) => Promise<boolean> | void;
  onPortalsChanged?: () => void;
  onLaunchHitl: (portalId: string) => void;
  onVerifyHitl: (portalId: string) => void;
  onScanSinglePortal: (portalId: string) => void;
  onClearInbox: () => Promise<void> | void;
  onEraseAll: () => Promise<void> | void;
  onPriorityModelChange?: (model: PriorityModelStatus) => void;
}

/** Settings section stack: one column, two columns side by side at >=1920px (120rem). */
export const SETTINGS_SECTIONS_CLASS =
  'space-y-4 min-[120rem]:grid min-[120rem]:grid-cols-2 min-[120rem]:items-start min-[120rem]:gap-4 min-[120rem]:space-y-0';

/** A settings card that spans both columns of SETTINGS_SECTIONS_CLASS on wide screens. */
export const SETTINGS_WIDE_SECTION_CLASS = 'min-[120rem]:col-span-2';

export function DataSection({
  title,
  description,
  className,
  children
}: {
  title: string;
  description?: string;
  /** Extra classes, e.g. SETTINGS_WIDE_SECTION_CLASS to span both columns. */
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Panel className={className ? `p-5 ${className}` : 'p-5'}>
      <h2 className="text-base font-bold">{title}</h2>
      {description && <p className="mt-1 text-ink-muted">{description}</p>}
      <div className="mt-4">{children}</div>
    </Panel>
  );
}

export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-semibold text-ink-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-ink-muted">{hint}</span>}
    </label>
  );
}
