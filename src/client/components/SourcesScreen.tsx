import { DataTab } from './sources/DataTab';
import { KeywordsTab } from './sources/KeywordsTab';
import { PortalsTab } from './sources/PortalsTab';
import { VaultTab } from './sources/VaultTab';
import type { SourcesScreenProps, SourcesTab } from './sources/shared';

const PAGE_HEADERS: Record<Exclude<SourcesTab, 'data'>, { title: string; subtitle?: string }> = {
  keywords: { title: 'Keywords & domain tracks' },
  portals: { title: 'Portals' },
  vault: {
    title: 'Firm Vault',
    subtitle:
      'Company profiles, JV partners, past proposals, and verified statutory proofs for Gap Analysis & Proposal Studio.'
  },
  settings: {
    title: 'Settings & data',
    subtitle: 'AI tools and budgets, daily closing alerts, backups, and storage retention.'
  }
};

export function SourcesScreen(props: SourcesScreenProps) {
  const rawTab = props.initialTab || 'keywords';
  const activeView: Exclude<SourcesTab, 'data'> = rawTab === 'data' ? 'settings' : rawTab;
  const header = PAGE_HEADERS[activeView];

  return (
    <div
      className={`mx-auto w-full max-w-4xl space-y-5 p-6 ${
        // Settings sections sit two to a row at >=1920px, so that page gets the extra width.
        activeView === 'settings' ? 'min-[120rem]:max-w-[100rem]' : 'min-[120rem]:max-w-6xl'
      }`}
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold">{header.title}</h1>
          {header.subtitle && <p className="mt-1 text-sm text-ink-muted">{header.subtitle}</p>}
        </div>
        {props.headerActions && <div className="flex shrink-0 items-center gap-2">{props.headerActions}</div>}
      </div>
      {activeView === 'keywords' && (
        <KeywordsTab
          tracks={props.tracks}
          onSaveTrack={props.onSaveTrack}
          onDeleteTrack={props.onDeleteTrack}
          onPreviewTrackChange={props.onPreviewTrackChange}
          onApplyKeywordChanges={props.onApplyKeywordChanges}
          onUndoKeywordChange={props.onUndoKeywordChange}
          showHealth
        />
      )}
      {activeView === 'portals' && (
        <PortalsTab
          portals={props.portals}
          onUpdatePortal={props.onUpdatePortal}
          onAddPortal={props.onAddPortal}
          onDeletePortal={props.onDeletePortal}
          onPortalsChanged={props.onPortalsChanged}
          onLaunchHitl={props.onLaunchHitl}
          onVerifyHitl={props.onVerifyHitl}
          onScanSinglePortal={props.onScanSinglePortal}
        />
      )}
      {activeView === 'vault' && <VaultTab onWarningsChange={props.onVaultWarningsChange} />}
      {activeView === 'settings' && (
        <DataTab
          initialSubTab={props.initialSettingsTab}
          onClearInbox={props.onClearInbox}
          onEraseAll={props.onEraseAll}
          onPriorityModelChange={props.onPriorityModelChange}
        />
      )}
    </div>
  );
}
