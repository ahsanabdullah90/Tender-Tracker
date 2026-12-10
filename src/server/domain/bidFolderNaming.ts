/**
 * Pure naming rules for the OneDrive bid folders (`services/bidFolderSync.ts`):
 * short Windows/OneDrive-safe names such as `Supply of IT Equipment (KPITB-123)`.
 */
import path from 'path';

/** Longest folder name the app creates (Ahsan asked for short names). */
export const BID_FOLDER_NAME_MAX = 50;
/** Keep every full path the app writes below the classic Windows MAX_PATH. */
export const BID_PATH_MAX = 250;

// oxlint-disable-next-line no-control-regex -- control characters are invalid in Windows file names
const INVALID_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/** Replaces characters Windows/OneDrive reject, collapses spaces and trims trailing dots/spaces. */
export function cleanPathSegment(raw: string): string {
  let out = (raw || '').replace(INVALID_CHARS, '-').replace(/\s+/g, ' ').trim();
  out = out.replace(/-{2,}/g, '-').replace(/^[\s.-]+/, '');
  out = out.replace(/[\s.]+$/, '');
  if (RESERVED.test(out)) out = `${out}_`;
  return out;
}

/** Cuts text at a whole word so it fits `max` characters (hard cut only for one long word). */
function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const slice = text.slice(0, max + 1);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(max / 2) ? slice.slice(0, lastSpace) : text.slice(0, max);
  return cut.replace(/[\s.,;:&(-]+$/, '');
}

/** Shortens a tender reference: `NIT No. KPITB/IT/2026/123` -> `KPITB-IT-2026-123`, last part if still long. */
export function shortReference(reference: string | null | undefined, max = 20): string {
  let ref = cleanPathSegment((reference || '').replace(/[/\\]+/g, '-'));
  ref = ref.replace(/^(nit|ifb|rfp|rfq|eoi|tender|ref|reference)\b\.?\s*(no\.?|number|#)?\s*[:.-]?\s*/i, '');
  ref = ref
    .replace(/^no\.?\s*/i, '')
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-');
  ref = ref.replace(/^[-.]+|[-.]+$/g, '');
  if (!ref) return '';
  if (ref.length <= max) return ref;
  const parts = ref.split('-').filter(Boolean);
  let tail = '';
  for (let i = parts.length - 1; i >= 0; i--) {
    const next = tail ? `${parts[i]}-${tail}` : parts[i];
    if (next.length > max) break;
    tail = next;
  }
  return tail || ref.slice(-max);
}

/** Builds `Short title (REF)` within `BID_FOLDER_NAME_MAX` characters. */
export function buildBidFolderName(title: string, reference?: string | null): string {
  const cleanTitle = cleanPathSegment(title) || 'Tender';
  const ref = shortReference(reference);
  if (!ref) return cutAtWord(cleanTitle, BID_FOLDER_NAME_MAX) || 'Tender';
  const suffix = ` (${ref})`;
  const room = BID_FOLDER_NAME_MAX - suffix.length;
  const shortTitle = cutAtWord(cleanTitle, Math.max(room, 10));
  return cleanPathSegment(`${shortTitle}${suffix}`).slice(0, BID_FOLDER_NAME_MAX);
}

/** Appends ` (2)`, ` (3)`… until `exists` says the name is free. */
export function uniqueName(base: string, exists: (candidate: string) => boolean): string {
  if (!exists(base)) return base;
  const ext = path.extname(base);
  const stem = ext && ext.length <= 6 ? base.slice(0, -ext.length) : base;
  const suffixExt = ext && ext.length <= 6 ? ext : '';
  for (let n = 2; n < 1000; n++) {
    const candidate = `${stem} (${n})${suffixExt}`;
    if (!exists(candidate)) return candidate;
  }
  return `${stem} (${Date.now()})${suffixExt}`;
}

const GENERIC_FILE_STEMS =
  /^(download|file|files|document|documents|attachment|attachments|getfile|viewfile|view|index|doc|tender)$/i;
/** The app's own stored names (`PPRA_107122026-1_Bidding-Document-1.pdf`), which read as codes, not words. */
const STORE_NAME = /^[A-Z0-9]{2,8}_.+_[A-Za-z-]+-\d+(?:-v\d+)?\.[a-z0-9]{2,5}$/;

/**
 * True when a file name reads like words a person chose (`SBD for Works.pdf`), false for numeric strings, hex or
 * UUID names, the app's own stored names, generic stems like `download.php`, or names with fewer than 3 letters.
 */
export function readsLikeWords(fileName: string | null | undefined): boolean {
  const name = (fileName || '').trim();
  if (!name || STORE_NAME.test(name)) return false;
  const ext = path.extname(name);
  const stem = (ext && ext.length <= 6 ? name.slice(0, -ext.length) : name).trim();
  if (!stem || GENERIC_FILE_STEMS.test(stem)) return false;
  const compact = stem.replace(/[\s_.-]+/g, '');
  if (/^[0-9a-f]{8,}$/i.test(compact)) return false; // hex hashes and UUIDs
  const letters = (stem.match(/\p{L}/gu) || []).length;
  const digits = (stem.match(/\d/g) || []).length;
  if (letters < 3 || digits > letters) return false;
  // At least one real word: three letters in a row.
  return /\p{L}{3,}/u.test(stem);
}

/** Shortens a file name (keeping its extension) so `dir\name` stays within `BID_PATH_MAX`. */
export function fitFileName(dir: string, fileName: string): string {
  const clean = cleanPathSegment(fileName) || 'document';
  const room = BID_PATH_MAX - dir.length - 1;
  if (clean.length <= room) return clean;
  const ext = path.extname(clean).slice(0, 8);
  const stem = clean.slice(0, clean.length - ext.length);
  const keep = Math.max(room - ext.length, 8);
  return `${stem.slice(0, keep).replace(/[\s.]+$/, '')}${ext}`;
}
