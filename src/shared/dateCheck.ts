/** Closing-date readings and the "dates to check" list (UP-6). */

export type DateSourceKind = 'corrigendum_doc' | 'primary_doc' | 'html_detail' | 'html_row' | 'manual';

/** One date one source gave for a tender. A `manual` reading is the operator's own "this is right". */
export interface DateReading {
  source: DateSourceKind;
  /** What tells one reading of this source from another: the file's content hash, else the origin. */
  origin_key: string;
  /** Portal name for a listing, file label for a document, empty when unknown. */
  origin: string;
  closing_date: string | null;
  seen_at: string;
  /** When this source last gave a different day. */
  changed_at: string;
}

export type DateProblem = 'sources_differ' | 'no_date';

export interface DateCheckItem {
  tenderId: string;
  title: string;
  organization: string;
  portalName: string;
  pipelineStatus: string;
  closingDate: string | null;
  problem: DateProblem;
  readings: DateReading[];
}

const SOURCE_NAMES: Record<DateSourceKind, string> = {
  corrigendum_doc: 'Corrigendum',
  primary_doc: 'Tender document',
  html_detail: 'Detail page',
  html_row: 'Portal listing',
  manual: 'Checked by you'
};

export function dateSourceName(reading: Pick<DateReading, 'source' | 'origin'>): string {
  const name = SOURCE_NAMES[reading.source];
  return reading.origin ? `${name} (${reading.origin})` : name;
}
