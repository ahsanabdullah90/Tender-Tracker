import type { FirmRole } from './vaultOnboardingTypes.js';

export type StudioPreflightCheckKey = 'lead_bidder' | 'jv_partners' | 'vault_cards' | 'rfp_docs' | 'registrations';

export type StudioPreflightCheckStatus = 'ok' | 'warn' | 'info';

export interface StudioPreflightCheck {
  key: StudioPreflightCheckKey;
  status: StudioPreflightCheckStatus;
  label: string;
  detail: string;
}

export interface StudioPreflightExpiredRegistration {
  companyShortName: string;
  authorityLabel: string;
  expiryDate: string;
}

export interface StudioPreflightSummary {
  /** True when none of the pre-flight checks are in 'warn' status. Advisory only (G-11). */
  ready: boolean;
  /** True when at least one company in Firm Vault has firm_role === 'own_primary' (G-13). */
  hasPrimaryCompany: boolean;
  leadCompany: { id: string; shortName: string; legalName: string; role: FirmRole } | null;
  jvPartners: Array<{ id: string; shortName: string; legalName: string }>;
  verifiedCardsCount: number;
  indexedDocsCount: number;
  expiredRegistrations: StudioPreflightExpiredRegistration[];
  checks: StudioPreflightCheck[];
}
