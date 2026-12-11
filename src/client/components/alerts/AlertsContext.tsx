import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { CorrigendumLog } from '../../../shared/types';

/**
 * Lets any tender view show "Change waiting in Alerts" and open the Alerts screen without passing
 * props through every screen. Outside the provider (component tests) nothing is waiting and opening
 * does nothing.
 */
export interface AlertsNav {
  /** Pending alerts per tender id. */
  pendingByTender: ReadonlyMap<string, number>;
  /** Opens the Alerts screen, on this tender's first pending alert when one is given. */
  openAlerts: (tenderId?: string) => void;
}

const EMPTY: AlertsNav = { pendingByTender: new Map(), openAlerts: () => {} };

const AlertsNavContext = createContext<AlertsNav>(EMPTY);

export function AlertsNavProvider({
  pending,
  openAlerts,
  children
}: {
  pending: CorrigendumLog[];
  openAlerts: (tenderId?: string) => void;
  children: ReactNode;
}) {
  const value = useMemo<AlertsNav>(() => {
    const byTender = new Map<string, number>();
    for (const log of pending) byTender.set(log.tender_id, (byTender.get(log.tender_id) ?? 0) + 1);
    return { pendingByTender: byTender, openAlerts };
  }, [pending, openAlerts]);
  return <AlertsNavContext.Provider value={value}>{children}</AlertsNavContext.Provider>;
}

export function useAlertsNav(): AlertsNav {
  return useContext(AlertsNavContext);
}

/** Number of alerts waiting for one tender (0 outside the provider). */
export function usePendingAlertCount(tenderId: string): number {
  return useContext(AlertsNavContext).pendingByTender.get(tenderId) ?? 0;
}
