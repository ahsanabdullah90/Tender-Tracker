import type { HealthAiConnection, HealthSection, HealthSectionId } from '../../../shared/healthReport';
import { Button, Chip, Panel } from '../../ui';
import type { Section } from '../AppShell';
import type { SettingsSubTab } from '../sources/shared';
import { HEALTH_TONES } from './healthTone';

/** Where the operator can act on each part. Disk space is a Windows matter, so it has no link. */
const TARGETS: Partial<Record<HealthSectionId, { label: string; section: Section; subTab?: SettingsSubTab }>> = {
  portals: { label: 'Open Portals', section: 'portals' },
  documents: { label: 'Open Background tasks', section: 'tasks' },
  ai: { label: 'Open AI Tools', section: 'settings', subTab: 'ai' },
  backup: { label: 'Open backups', section: 'settings', subTab: 'storage' },
  sync: { label: 'Open OneDrive sync', section: 'settings', subTab: 'onedrive' },
  database: { label: 'Open backups', section: 'settings', subTab: 'storage' },
  clients: { label: 'Open Portals page', section: 'portals' },
  restore: { label: 'Open backups', section: 'settings', subTab: 'storage' }
};

export function HealthSectionCard({
  section,
  aiConnections,
  onNavigate
}: {
  section: HealthSection;
  aiConnections: HealthAiConnection[];
  onNavigate: (section: Section, subTab?: SettingsSubTab) => void;
}) {
  const tone = HEALTH_TONES[section.tone];
  const target = TARGETS[section.id];
  return (
    <Panel className="flex flex-col gap-2 p-4" testId={`health-${section.id}`}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-ink">{section.title}</h2>
        <Chip tone={tone.chip}>{tone.label}</Chip>
      </div>
      <p className="text-sm text-ink">{section.line}</p>
      {section.id === 'ai' && (
        <ul className="flex flex-col gap-1 text-xs text-ink-muted">
          {aiConnections.map(c => (
            <li key={c.id} className="flex justify-between gap-2">
              <span>{c.name}</span>
              <span className={c.hasKey ? 'text-ok' : ''}>{c.hasKey ? 'Key saved' : 'No key'}</span>
            </li>
          ))}
        </ul>
      )}
      {target && (
        <div className="mt-auto">
          <Button
            variant="link"
            size="inline"
            className="text-xs"
            aria-label={`${target.label} (${section.title})`}
            onClick={() => onNavigate(target.section, target.subTab)}
          >
            {target.label}
          </Button>
        </div>
      )}
    </Panel>
  );
}
