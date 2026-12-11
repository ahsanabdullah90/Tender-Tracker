/**
 * Turns a downloaded corrigendum / addendum into alert lines (docs/10 "Alerts"): the new deadline
 * plus the bid opening, pre-bid meeting, bid security and other changes read from its text. Each
 * line has its own tick box on the alert; nothing reaches the tender before Accept. Fails soft: a
 * notice whose fields cannot be read still shows as an alert through the scan that found it.
 */
import type { AlertFieldChange } from '../../shared/alerts.js';
import type { Tender } from '../../shared/types.js';
import { reportIgnoredError } from '../../shared/errors.js';
import { recordCorrigendumFieldAlert } from '../db/repositories/alertsRepo.js';
import { buildDeadlineChange, sameDeadlineDay } from '../domain/alertChanges.js';
import { formatClosingDate, normalizeExtractedDate } from '../domain/dateParser.js';
import { extractCorrigendumFields, type ChangedDate } from './corrigendumFieldExtractor.js';

export interface CorrigendumReading {
  closingDateISO: string | null;
  closingDateFormatted?: string | null;
  extractedText?: string;
}

function dateLine(field: string, label: string, changed: ChangedDate): AlertFieldChange {
  return {
    field,
    label,
    old_value: changed.oldIso ? formatClosingDate(changed.oldIso) : null,
    new_value: formatClosingDate(changed.newIso),
    old_iso: changed.oldIso,
    new_iso: changed.newIso
  };
}

/** The alert lines one corrigendum reading proposes for this tender. */
export function buildCorrigendumChanges(
  tender: Pick<Tender, 'closing_date' | 'closing_date_formatted'>,
  reading: CorrigendumReading
): AlertFieldChange[] {
  const changes: AlertFieldChange[] = [];
  const newIso = normalizeExtractedDate(reading.closingDateISO ?? null);
  if (newIso && tender.closing_date && !sameDeadlineDay(tender.closing_date, newIso)) {
    const formatted =
      reading.closingDateFormatted && reading.closingDateFormatted !== 'Not Available'
        ? reading.closingDateFormatted
        : formatClosingDate(newIso);
    changes.push(
      buildDeadlineChange(
        tender.closing_date_formatted || formatClosingDate(tender.closing_date),
        formatted,
        tender.closing_date,
        newIso
      )
    );
  }
  const fields = extractCorrigendumFields(reading.extractedText);
  if (fields.bidOpening) changes.push(dateLine('bid_opening', 'Bid opening', fields.bidOpening));
  if (fields.preBidMeeting) changes.push(dateLine('pre_bid_meeting', 'Pre-bid meeting', fields.preBidMeeting));
  if (fields.bidSecurity) {
    changes.push({
      field: 'bid_security',
      label: 'Bid security',
      old_value: fields.bidSecurity.oldValue,
      new_value: fields.bidSecurity.newValue
    });
  }
  if (fields.otherChanges.length) {
    changes.push({
      field: 'other_changes',
      label: 'Other changes',
      old_value: null,
      new_value: fields.otherChanges.join(' ')
    });
  }
  return changes;
}

/** Records the corrigendum's lines as an alert. Returns 'failed' instead of throwing. */
export function proposeCorrigendumChanges(
  tender: Tender,
  reading: CorrigendumReading
): 'added' | 'merged' | 'skipped' | 'failed' {
  try {
    const changes = buildCorrigendumChanges(tender, reading);
    return changes.length ? recordCorrigendumFieldAlert(tender.id, changes) : 'skipped';
  } catch (err) {
    reportIgnoredError('Alerts: corrigendum fields', err);
    return 'failed';
  }
}
