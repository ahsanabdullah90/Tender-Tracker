import type { HealthTone } from '../../../shared/healthReport';

/** Chip colour and words for each tone, so the meaning never relies on colour alone. */
export const HEALTH_TONES: Record<HealthTone, { chip: 'ok' | 'warn' | 'danger' | 'neutral'; label: string }> = {
  ok: { chip: 'ok', label: 'Good' },
  warn: { chip: 'warn', label: 'Look at this' },
  danger: { chip: 'danger', label: 'Needs fixing' },
  muted: { chip: 'neutral', label: 'No data yet' }
};
