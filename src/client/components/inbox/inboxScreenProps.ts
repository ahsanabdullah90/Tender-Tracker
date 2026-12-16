import type React from 'react';
import type {
  CorrigendumLog,
  DocumentQueueStatus,
  DomainTrack,
  KpiStats,
  PortalHealth,
  Tender
} from '../../../shared/types';
import type { PriorityModelStatus } from '../../../shared/priorityModel';
import type { LoadState } from '../../ui';
import type { InboxStatusChange } from './useInboxTriage';

export interface InboxScreenProps {
  tenders: Tender[];
  /** First-load state of `tenders`. Defaults to 'loaded' (data supplied directly). */
  loadState?: LoadState;
  loadError?: string | null;
  onRetry?: () => void;
  tracks: DomainTrack[];
  corrigenda: CorrigendumLog[];
  selectedTrack: string;
  onSelectTrack: (name: string) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  bookmarkedOnly: boolean;
  onToggleBookmarked: () => void;
  corrigendumOnly: boolean;
  onToggleCorrigendum: () => void;
  onStatusChange: InboxStatusChange;
  onSaveNotes: (tenderId: string, notes: string) => Promise<void>;
  onSetResultDate?: (tenderId: string, date: string | null) => Promise<void> | void;
  onToggleBookmark: (tenderId: string) => void;
  onMarkViewed?: (tenderId: string) => void;
  focusId?: string | null;
  onFocusConsumed?: () => void;
  onTenderUpdated?: (tender: Tender) => void;
  onTenderCreated?: (tender: Tender) => void;
  onTenderDeleted?: (tenderId: string) => void;
  /** Opens any tender by id (Agency History links in the detail pane). */
  onOpenTender?: (tenderId: string) => void;
  onManageKeywords?: () => void;
  onOpenVault?: () => void;
  filteredOut?: KpiStats['filteredOut'];
  /** AI fit check state: whether unscored tenders are marked as waiting. */
  fitCheck?: KpiStats['fitCheck'];
  /** Learned priority ranking model from Track/Pass decisions. */
  priorityModel?: PriorityModelStatus | null;
  portals?: PortalHealth[];
  docQueue?: DocumentQueueStatus;
  /** Header-right controls supplied by App (notification bell). */
  headerActions?: React.ReactNode;
  /** True when `tenders` came from `fields=summary`: the open tender's brief and Summary load on demand (D4-1). */
  summaryList?: boolean;
  /** Open on the Top picks + categories home (App); off for the plain list (embedded use, tests). */
  startOnDashboard?: boolean;
}
