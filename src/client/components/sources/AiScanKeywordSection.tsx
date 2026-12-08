import type { ReactNode } from 'react';
import { Chip } from '../../ui';
import { KeywordAssistSettings } from './KeywordAssistSettings';
import { DataSection, StorageSummary } from './shared';

interface AiScanKeywordSectionProps {
  storage: StorageSummary | null;
  onMessage: (msg: string) => void;
  onReload: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}

function ScanLine({ label, testId, children }: { label: string; testId: string; children: ReactNode }) {
  return (
    <div data-testid={testId} className="flex flex-wrap items-center gap-2 text-sm">
      <span className="w-44 shrink-0 text-ink-muted">{label}</span>
      {children}
    </div>
  );
}

/** Which connections can read scanned documents right now, and the Keywords tab's AI suggestion limits. */
export function AiScanKeywordSection({ storage, onMessage, onReload, onDirtyChange }: AiScanKeywordSectionProps) {
  const connections = storage?.ai_connections;
  const gemini = connections?.gemini;
  const claudeVision = storage?.claude_vision;
  const openaiVision = storage?.openai_vision;
  const aiConnected = Boolean(connections && Object.values(connections).some(c => c.configured));

  return (
    <DataSection
      title="Scanned documents and keyword suggestions"
      description="Scanned notices and images are read by the first ready AI below; set which one in Scanned Document Vision OCR."
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <ScanLine label="Google Gemini" testId="gemini-vision-status">
            {gemini?.status === 'connected' ? (
              <Chip tone="ok">Ready</Chip>
            ) : gemini?.status === 'cooling_down' ? (
              <Chip tone="warn">Cooling down</Chip>
            ) : (
              <Chip>Not connected</Chip>
            )}
          </ScanLine>
          <ScanLine label="Claude vision" testId="claude-vision-status">
            {claudeVision?.configured ? (
              claudeVision.available ? (
                <Chip tone="ok">Ready</Chip>
              ) : (
                <Chip tone="warn">Cooling down</Chip>
              )
            ) : connections?.claude?.configured ? (
              <Chip>Off (choose Auto or Anthropic Claude for Scanned Document Vision OCR)</Chip>
            ) : (
              <Chip>Not connected</Chip>
            )}
          </ScanLine>
          <ScanLine label="OpenAI-style vision" testId="openai-vision-status">
            {openaiVision?.configured ? (
              openaiVision.available ? (
                <Chip tone="ok">Ready{openaiVision.model ? ` (${openaiVision.model})` : ''}</Chip>
              ) : (
                <Chip tone="warn">Cooling down</Chip>
              )
            ) : (
              <Chip>Off (pick a vision model for Scanned Document Vision OCR)</Chip>
            )}
          </ScanLine>
        </div>
        <div className="border-t border-line pt-3">
          <KeywordAssistSettings
            budgets={storage?.ingest_budgets}
            aiConnected={aiConnected}
            onMessage={onMessage}
            onReload={onReload}
            onDirtyChange={onDirtyChange}
          />
        </div>
      </div>
    </DataSection>
  );
}
