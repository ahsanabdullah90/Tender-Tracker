import { X } from 'lucide-react';
import type { DomainTrack } from '../../../shared/types';

export interface TrackQuickFiltersProps {
  tracks: DomainTrack[];
  selectedTrack: string;
  onSelectTrack: (name: string) => void;
  urgent48hCount: number;
  urgent48hOnly: boolean;
  onToggleUrgent48h: () => void;
  watchingCount: number;
  watchingOnly: boolean;
  onToggleWatching: () => void;
  selectedPortalId: string;
  selectedPortalName: string;
  onClearPortal: () => void;
  selectedRunwayDate: string | null;
  onClearRunwayDate: () => void;
  bookmarkedOnly: boolean;
  onToggleBookmarked: () => void;
  corrigendumOnly: boolean;
  onToggleCorrigendum: () => void;
  unreadOnly: boolean;
  onClearUnread: () => void;
  filtering: boolean;
  onClearAll: () => void;
}

const chip = (on: boolean) =>
  `cursor-pointer rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
    on ? 'bg-accent text-accent-ink' : 'border border-line bg-surface text-ink-muted hover:bg-surface-2 hover:text-ink'
  }`;

const removableChip = (tone: 'accent' | 'warn') =>
  `inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${
    tone === 'warn' ? 'bg-warn-soft text-warn' : 'bg-accent-soft text-accent'
  }`;

/** Domain track chips, urgent/watching toggles and removable chips for every active filter. */
export function TrackQuickFilters(props: TrackQuickFiltersProps) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-1.5" role="group" aria-label="Track quick filters">
      <button
        type="button"
        onClick={() => props.onSelectTrack('All')}
        aria-pressed={props.selectedTrack === 'All'}
        className={chip(props.selectedTrack === 'All')}
      >
        All domains
      </button>
      {props.tracks.map(track => (
        <button
          key={track.id}
          type="button"
          onClick={() => props.onSelectTrack(props.selectedTrack === track.name ? 'All' : track.name)}
          aria-pressed={props.selectedTrack === track.name}
          className={chip(props.selectedTrack === track.name)}
        >
          {track.name}
        </button>
      ))}

      {(props.urgent48hCount > 0 || props.urgent48hOnly) && (
        <button
          type="button"
          onClick={props.onToggleUrgent48h}
          aria-pressed={props.urgent48hOnly}
          className={`cursor-pointer rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
            props.urgent48hOnly
              ? 'bg-danger text-danger-ink'
              : 'border border-danger/30 bg-danger-soft text-danger hover:opacity-90'
          }`}
          title="Filter opportunities closing within the next 48 hours"
        >
          Closing ≤48h ({props.urgent48hCount})
        </button>
      )}

      {(props.watchingCount > 0 || props.watchingOnly) && (
        <button
          type="button"
          onClick={props.onToggleWatching}
          aria-pressed={props.watchingOnly}
          className={`cursor-pointer rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
            props.watchingOnly
              ? 'bg-warn text-warn-ink'
              : 'border border-warn/30 bg-warn-soft text-warn hover:opacity-90'
          }`}
          title="Filter opportunities watched for date extension"
        >
          Watching ({props.watchingCount})
        </button>
      )}

      {props.selectedPortalId !== 'All' && (
        <button type="button" onClick={props.onClearPortal} className={removableChip('accent')}>
          Portal: {props.selectedPortalName}
          <X className="h-3 w-3" />
        </button>
      )}

      {props.selectedRunwayDate !== null && (
        <button type="button" onClick={props.onClearRunwayDate} className={removableChip('accent')}>
          Runway: {props.selectedRunwayDate}
          <X className="h-3 w-3" />
        </button>
      )}

      {props.bookmarkedOnly && (
        <button type="button" onClick={props.onToggleBookmarked} className={removableChip('accent')}>
          Bookmarked <X className="h-3 w-3" />
        </button>
      )}
      {props.corrigendumOnly && (
        <button type="button" onClick={props.onToggleCorrigendum} className={removableChip('warn')}>
          Amended <X className="h-3 w-3" />
        </button>
      )}
      {props.unreadOnly && (
        <button type="button" onClick={props.onClearUnread} className={removableChip('accent')}>
          Unread <X className="h-3 w-3" />
        </button>
      )}
      {props.filtering && (
        <button
          type="button"
          onClick={props.onClearAll}
          className="ml-1 cursor-pointer text-xs font-semibold text-ink-muted underline hover:text-ink"
        >
          Clear all
        </button>
      )}
    </div>
  );
}
