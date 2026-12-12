/**
 * Alerts (corrigendum / addendum changes waiting for the operator). Each alert is a row of
 * `corrigendum_logs` holding one or more proposed field changes; accepting writes them into the
 * tender, rejecting leaves (or restores) the tender. Shared by the server and the Alerts screen.
 */
import type { AlertChangeType, AlertStatus, CachedDossier } from './types.js';

export type { AlertChangeType, AlertStatus };

/** Tender fields an alert can write. Anything else is recorded in the alert's history only. */
export const WRITABLE_ALERT_FIELDS = ['closing_date', 'estimated_value', 'reference_no'] as const;
export type WritableAlertField = (typeof WRITABLE_ALERT_FIELDS)[number];

export interface AlertFieldChange {
  /** `closing_date`, `estimated_value`, `reference_no`, or a field the tender has no column for. */
  field: string;
  label: string;
  /** Values as shown to the operator (a date is "20 Dec 2026, 11:00 AM PKT"). */
  old_value: string | null;
  new_value: string;
  /** For `closing_date`: the ISO instants, used to write and to restore the deadline. */
  old_iso?: string | null;
  new_iso?: string | null;
  /** Set when decided: the value written (the edited one when the operator corrected it). */
  accepted_value?: string | null;
  /** Set when decided: false when the operator unticked this line. */
  applied?: boolean;
}

export interface TenderAlert {
  id: string;
  tender_id: string;
  tender_title: string;
  portal_name: string;
  direct_url: string;
  pipeline_status: string;
  closing_date_formatted: string | null;
  change_type: AlertChangeType;
  previous_value: string | null;
  new_value: string;
  detected_at: string;
  status: AlertStatus;
  decided_at: string | null;
  decision_note: string | null;
  /** The change was already written into the tender when it was found (a later deadline). */
  applied_at_detection: boolean;
  changes: AlertFieldChange[];
  /** The tender's corrigendum / addendum documents, newest first: the notice picture. */
  notice_files: CachedDossier[];
  /** With no notice file: a screenshot of the portal page taken when the change was found. */
  screenshot_url?: string | null;
}

/** One line of an accept request: an edited value and/or an unticked line. */
export interface AlertChangeDecision {
  field: string;
  value?: string;
  apply?: boolean;
}

export function isWritableAlertField(field: string): field is WritableAlertField {
  return (WRITABLE_ALERT_FIELDS as readonly string[]).includes(field);
}

export function describeAlertChange(changeType: string): string {
  switch (changeType) {
    case 'deadline_extension':
      return 'Deadline extended';
    case 'deadline_moved_earlier':
      return 'Deadline moved earlier';
    case 'scope_revision':
      return 'Addendum / scope revised';
    case 'attachment_update':
      return 'Documents updated';
    default:
      return 'Tender changed';
  }
}
