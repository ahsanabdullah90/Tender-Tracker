import React, { useCallback, useEffect, useState } from 'react';
import {
  AI_PROVIDER_IDS,
  type AiConnectionSummary,
  type AiProviderId,
  type AiToolRoutingMap
} from '../../../shared/aiTools';
import { DataSection, StorageSummary, SETTINGS_SECTIONS_CLASS, SETTINGS_WIDE_SECTION_CLASS } from './shared';
import { AiConnectionCard, AiModelDatalists } from './AiConnectionCard';
import { ToolModelRoutingPanel } from './ToolModelRoutingPanel';
import { AiScanKeywordSection } from './AiScanKeywordSection';
import { IngestBudgetsSection } from './IngestBudgetsSection';
import { AiProcessingWindowsSection } from './AiProcessingWindowsSection';
import { AiUsageSection } from './AiUsageSection';
import type { PriorityModelStatus } from '../../../shared/priorityModel';
import { TenderFitSection } from './TenderFitSection';
import { PriorityModelSection } from './PriorityModelSection';
import { FitSpendSection } from './FitSpendSection';

interface AiSettingsPanelProps {
  storage: StorageSummary | null;
  onStorageChange: React.Dispatch<React.SetStateAction<StorageSummary | null>>;
  onMessage: (msg: string) => void;
  onReload: () => Promise<void>;
  /** Reports whether any field differs from what is saved, for the Settings section status. */
  onDirtyChange?: (dirty: boolean) => void;
  onPriorityModelChange?: (model: PriorityModelStatus) => void;
}

type SectionId = 'connections' | 'routing' | 'fit' | 'keywords' | 'budgets' | 'windows' | 'usage';

/** Settings & data > AI Tools: one card per AI connection, then which AI each feature uses, then limits. */
export function AiSettingsPanel({
  storage,
  onStorageChange,
  onMessage,
  onReload,
  onDirtyChange,
  onPriorityModelChange
}: AiSettingsPanelProps) {
  const [compatModels, setCompatModels] = useState<string[]>([]);
  const [connectionDirty, setConnectionDirty] = useState<Partial<Record<AiProviderId, boolean>>>({});
  const [sectionDirty, setSectionDirty] = useState<Partial<Record<SectionId, boolean>>>({});
  const dirty = Object.values(connectionDirty).some(Boolean) || Object.values(sectionDirty).some(Boolean);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const reportConnectionDirty = useCallback((provider: AiProviderId, value: boolean) => {
    setConnectionDirty(prev => (Boolean(prev[provider]) === value ? prev : { ...prev, [provider]: value }));
  }, []);
  const sectionReporters = React.useMemo(() => {
    const make = (id: SectionId) => (value: boolean) =>
      setSectionDirty(prev => (Boolean(prev[id]) === value ? prev : { ...prev, [id]: value }));
    return {
      routing: make('routing'),
      fit: make('fit'),
      keywords: make('keywords'),
      budgets: make('budgets'),
      windows: make('windows'),
      usage: make('usage')
    };
  }, []);

  const onConnectionSaved = (summary: AiConnectionSummary) => {
    onStorageChange(prev =>
      prev ? { ...prev, ai_connections: { ...prev.ai_connections!, [summary.provider]: summary } } : prev
    );
    // Vision readiness and feature defaults depend on which connections exist.
    void onReload().catch(() => {
      /* the saved card already shows the new state; the next reload refreshes the rest */
    });
  };

  const onToolModelsSaved = (toolModels: AiToolRoutingMap) => {
    onStorageChange(prev => (prev ? { ...prev, ai_tool_models: toolModels } : prev));
    void onReload().catch(() => {
      /* the table already shows the saved choices; the next reload refreshes vision status */
    });
  };

  return (
    <div className={`${SETTINGS_SECTIONS_CLASS} min-[120rem]:grid-flow-row-dense`}>
      <DataSection
        title="Connections"
        description="Connect the AI services you use, each with its own key. Which AI each feature uses is set below."
        className={SETTINGS_WIDE_SECTION_CLASS}
      >
        <AiModelDatalists compatModels={compatModels} />
        <div data-testid="ai-connections" className="grid gap-4 md:grid-cols-2 min-[160rem]:grid-cols-4">
          {AI_PROVIDER_IDS.map(provider => (
            <AiConnectionCard
              key={provider}
              provider={provider}
              summary={storage?.ai_connections?.[provider]}
              onSaved={onConnectionSaved}
              onMessage={onMessage}
              onModelsFetched={provider === 'openai_compat' ? setCompatModels : undefined}
              onDirtyChange={reportConnectionDirty}
            />
          ))}
        </div>
      </DataSection>

      <ToolModelRoutingPanel
        connections={storage?.ai_connections}
        savedToolModels={storage?.ai_tool_models ?? {}}
        onSaved={onToolModelsSaved}
        onMessage={onMessage}
        onDirtyChange={sectionReporters.routing}
        className={SETTINGS_WIDE_SECTION_CLASS}
      />

      <TenderFitSection
        status={storage?.ai_fit}
        onChange={ai_fit => onStorageChange(prev => (prev ? { ...prev, ai_fit } : prev))}
        onMessage={onMessage}
        onDirtyChange={sectionReporters.fit}
        className={SETTINGS_WIDE_SECTION_CLASS}
      />

      <PriorityModelSection
        initialModel={storage?.priority_model ?? null}
        onChanged={model => {
          onStorageChange(prev => (prev ? { ...prev, priority_model: model } : prev));
          onPriorityModelChange?.(model);
        }}
        onMessage={onMessage}
        className={SETTINGS_WIDE_SECTION_CLASS}
      />

      <FitSpendSection />

      <AiScanKeywordSection
        storage={storage}
        onMessage={onMessage}
        onReload={onReload}
        onDirtyChange={sectionReporters.keywords}
      />

      <IngestBudgetsSection
        budgets={storage?.ingest_budgets}
        onMessage={onMessage}
        onReload={onReload}
        onDirtyChange={sectionReporters.budgets}
      />

      <AiProcessingWindowsSection
        budgets={storage?.ingest_budgets}
        onMessage={onMessage}
        onReload={onReload}
        onDirtyChange={sectionReporters.windows}
      />

      <AiUsageSection
        usage={storage?.ai_usage}
        budgets={storage?.ingest_budgets}
        onMessage={onMessage}
        onReload={onReload}
        onDirtyChange={sectionReporters.usage}
      />
    </div>
  );
}
