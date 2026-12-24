import type { HealthNotice } from './healthReport.js';

/** Tray toast summary attached to `GET /api/scan/status` and `scan_progress` SSE events (Upgrade 4.3). */
export interface DesktopAlertSummary {
  enabled: boolean;
  minMatchScore: number;
  highMatchNewCount: number;
  urgent24hCount: number;
  unacknowledgedCorrigendaCount: number;
  highMatch: { id: string; title: string; matchScore: number }[];
  urgent24h: { id: string; title: string; closingDate: string }[];
  /** Portals that turned Blocked or Quiet in the last 6 hours (one toast each). */
  portalWatch?: { id: string; portalName: string; line: string }[];
  /** Today's red Health notice, until the tray claims it (UP-2). */
  health?: HealthNotice | null;
}
