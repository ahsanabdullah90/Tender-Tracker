import { PKT_OFFSET_MS } from './pktDate.js';

/** Background AI batch processing schedule mode (`always`, DeepSeek 50% off-peak, or user-defined PKT windows). */
export type AiProcessingWindowMode = 'always' | 'deepseek_offpeak' | 'custom';

export interface AiProcessingWindow {
  id: string;
  label: string;
  /** PKT weekdays (0 = Sun .. 6 = Sat). */
  days: number[];
  /** Start time in PKT (`HH:MM`, 00:00..23:59). */
  startPkt: string;
  /** End time in PKT (`HH:MM`, 00:00..24:00; if <= startPkt and !== 00:00..00:00, wraps past midnight). */
  endPkt: string;
}

export interface AiProcessingWindowConfig {
  mode: AiProcessingWindowMode;
  windows: AiProcessingWindow[];
}

const VALID_MODES = new Set<AiProcessingWindowMode>(['always', 'deepseek_offpeak', 'custom']);
const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/**
 * Official DeepSeek V4 off-peak (50% discount) schedule expressed in PKT (UTC+5) for Settings templates.
 * Peak is Mon–Fri 01:00–04:00 & 06:00–10:00 UTC (= 06:00–09:00 & 11:00–15:00 PKT).
 */
export const DEEPSEEK_V4_OFFPEAK_WINDOWS_PKT: readonly AiProcessingWindow[] = [
  {
    id: 'ds-wk-afternoon-night',
    label: 'Mon–Fri Afternoon & Night (50% off)',
    days: [1, 2, 3, 4, 5],
    startPkt: '15:00',
    endPkt: '06:00'
  },
  {
    id: 'ds-wk-midmorning',
    label: 'Mon–Fri Mid-Morning (50% off)',
    days: [1, 2, 3, 4, 5],
    startPkt: '09:00',
    endPkt: '11:00'
  },
  {
    id: 'ds-weekend-all-day',
    label: 'Weekend All Day (50% off)',
    days: [0, 6],
    startPkt: '00:00',
    endPkt: '24:00'
  }
];

export function isValidAiProcessingWindowMode(raw: unknown): raw is AiProcessingWindowMode {
  return typeof raw === 'string' && VALID_MODES.has(raw as AiProcessingWindowMode);
}

/** Parses `HH:MM` (allowing `24:00`) into minutes since midnight (`0..1440`), or `null` if invalid. */
export function parsePktTimeMinutes(hhmm: string): number | null {
  if (typeof hhmm !== 'string') return null;
  const trimmed = hhmm.trim();
  const match = trimmed.match(/^(\d{2}):(\d{2})$/);
  if (!match) return null;
  const hh = parseInt(match[1], 10);
  const mm = parseInt(match[2], 10);
  if (hh === 24 && mm === 0) return 1440;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

export function sanitizeAiProcessingWindows(raw: unknown): AiProcessingWindow[] {
  if (!Array.isArray(raw)) return [];
  const out: AiProcessingWindow[] = [];
  for (let i = 0; i < Math.min(raw.length, 6); i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const startRaw = typeof obj.startPkt === 'string' ? obj.startPkt.trim() : '';
    const endRaw = typeof obj.endPkt === 'string' ? obj.endPkt.trim() : '';
    const startMins = parsePktTimeMinutes(startRaw);
    const endMins = parsePktTimeMinutes(endRaw);
    if (startMins === null || startMins === 1440 || endMins === null) continue;

    const rawDays = Array.isArray(obj.days) ? obj.days : [];
    const days = Array.from(
      new Set(rawDays.filter((d): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6))
    ).sort((a, b) => a - b);

    const idRaw = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 48) : `win-${i + 1}`;
    const labelRaw =
      typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim().slice(0, 80) : `Window ${i + 1}`;

    out.push({
      id: idRaw,
      label: labelRaw,
      days: days.length > 0 ? days : [0, 1, 2, 3, 4, 5, 6],
      startPkt: startRaw,
      endPkt: endRaw
    });
  }
  return out;
}

/**
 * Returns `true` when DeepSeek's API is in its 50%-discount off-peak pricing period.
 * Per DeepSeek V4 docs (`api-docs.deepseek.com`), Peak is Monday–Friday `01:00–04:00 UTC`
 * and `06:00–10:00 UTC` (`06:00–09:00` & `11:00–15:00 PKT`). All other weekday hours
 * and all day Saturday/Sunday (UTC) are Off-Peak (50% off).
 */
export function isWithinDeepSeekOffPeakUtc(nowMs: number = Date.now()): boolean {
  const d = new Date(nowMs);
  const utcDay = d.getUTCDay(); // 0 = Sun, 1..5 = Mon..Fri, 6 = Sat
  if (utcDay === 0 || utcDay === 6) return true;
  const utcMins = d.getUTCHours() * 60 + d.getUTCMinutes();
  const isMorningPeak = utcMins >= 60 && utcMins < 240; // 01:00–04:00 UTC
  const isAfternoonPeak = utcMins >= 360 && utcMins < 600; // 06:00–10:00 UTC
  return !isMorningPeak && !isAfternoonPeak;
}

/** Checks whether `nowMs` (converted to Asia/Karachi UTC+5 wall-clock) falls inside any configured PKT window. */
export function isWithinCustomPktWindows(windows: readonly AiProcessingWindow[], nowMs: number = Date.now()): boolean {
  if (windows.length === 0) return false;
  const pkt = new Date(nowMs + PKT_OFFSET_MS);
  const pktDay = pkt.getUTCDay();
  const prevPktDay = (pktDay + 6) % 7;
  const pktMins = pkt.getUTCHours() * 60 + pkt.getUTCMinutes();

  for (const w of windows) {
    const startMins = parsePktTimeMinutes(w.startPkt);
    const endMins = parsePktTimeMinutes(w.endPkt);
    if (startMins === null || endMins === null) continue;
    const daySet = new Set(w.days);

    if (startMins === endMins || (startMins === 0 && endMins === 1440)) {
      if (daySet.has(pktDay)) return true;
      continue;
    }

    if (startMins < endMins) {
      if (daySet.has(pktDay) && pktMins >= startMins && pktMins < endMins) return true;
    } else {
      // Overnight wrap-around (e.g. 15:00 -> 06:00 PKT)
      if (daySet.has(pktDay) && pktMins >= startMins) return true;
      if (daySet.has(prevPktDay) && pktMins < endMins) return true;
    }
  }
  return false;
}

/**
 * Whether a call to `connection` may run now under the AI processing window (AI-13). The default
 * `deepseek_offpeak` mode holds only DeepSeek calls during DeepSeek's peak hours; `custom` holds every
 * call outside the operator's windows; `always` holds nothing. The fit check (`planFitCall`) and
 * Auto-Brief use this one rule.
 */
export function isAiConnectionAllowedNow(
  connection: string,
  config: AiProcessingWindowConfig,
  nowMs: number = Date.now()
): boolean {
  if (config.mode === 'custom') return isAiProcessingWindowOpen(config, nowMs);
  if (config.mode === 'always' || connection !== 'deepseek') return true;
  return isWithinDeepSeekOffPeakUtc(nowMs);
}

/** Evaluates whether background AI processing may run now under the given schedule config. */
export function isAiProcessingWindowOpen(config: AiProcessingWindowConfig, nowMs: number = Date.now()): boolean {
  if (config.mode === 'always') return true;
  if (config.mode === 'deepseek_offpeak') return isWithinDeepSeekOffPeakUtc(nowMs);
  if (config.windows.length === 0) return true;
  return isWithinCustomPktWindows(config.windows, nowMs);
}

/**
 * Returns `null` when the AI processing window is currently open, or a short PKT timestamp
 * label (e.g. `"15:00 PKT"` or `"Mon 09:00 PKT"`) for the next opening within 7 days.
 */
export function getNextAiWindowOpenLabel(config: AiProcessingWindowConfig, nowMs: number = Date.now()): string | null {
  if (isAiProcessingWindowOpen(config, nowMs)) return null;

  const stepMs = 5 * 60 * 1000;
  const alignedStart = Math.ceil(nowMs / stepMs) * stepMs;
  const todayPktKey = new Date(nowMs + PKT_OFFSET_MS).toISOString().slice(0, 10);

  for (let i = 0; i <= 7 * 24 * 12; i++) {
    const probeMs = alignedStart + i * stepMs;
    if (!isAiProcessingWindowOpen(config, probeMs)) continue;
    const pktDate = new Date(probeMs + PKT_OFFSET_MS);
    const probeKey = pktDate.toISOString().slice(0, 10);
    const hh = String(pktDate.getUTCHours()).padStart(2, '0');
    const mm = String(pktDate.getUTCMinutes()).padStart(2, '0');
    if (probeKey === todayPktKey) {
      return `${hh}:${mm} PKT`;
    }
    return `${DAY_LABELS[pktDate.getUTCDay()]} ${hh}:${mm} PKT`;
  }
  return 'Scheduled window';
}
