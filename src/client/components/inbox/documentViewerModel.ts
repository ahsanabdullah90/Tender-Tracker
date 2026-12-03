/** Pure helpers for the Saved documents list and the document viewer (unit-tested, no React). */

export interface DossierFileEntry {
  label?: string;
  localPath: string;
  mimeType?: string;
  docType?: string;
  sizeBytes?: number;
}

export type PreviewKind = 'pdf' | 'image' | 'other';

export interface ViewerDocument {
  name: string;
  url: string;
  downloadUrl: string;
  kind: PreviewKind;
  /** Type chip text, or null when it only repeats the name ("NOTICE  NOTICE"). */
  typeChip: string | null;
  sizeBytes?: number;
}

/** Zoom levels the + / − buttons step through, as a multiple of the document's actual size. */
export const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;

/** 'fit' fits the page to the viewer's width; a number is a fixed zoom (1 = 100%). */
export type ZoomSetting = 'fit' | number;

export function dossierFileUrl(tenderId: string, localPath: string): string {
  if (localPath.startsWith('/') && !localPath.startsWith('//')) return localPath;
  const base = localPath.replace(/\\/g, '/').split('/').pop() || '';
  return `/api/dossiers/${tenderId}/${encodeURIComponent(base)}`;
}

export function previewKind(file: Pick<DossierFileEntry, 'mimeType' | 'localPath'>): PreviewKind {
  if (file.mimeType === 'application/pdf' || /\.pdf$/i.test(file.localPath)) return 'pdf';
  if (file.mimeType?.startsWith('image/') || /\.(jpe?g|png|webp|gif)$/i.test(file.localPath)) return 'image';
  return 'other';
}

export function toViewerDocument(tenderId: string, file: DossierFileEntry, index: number): ViewerDocument {
  const url = dossierFileUrl(tenderId, file.localPath);
  const name = file.label || `Document ${index + 1}`;
  const typeChip =
    file.docType && file.docType.trim().toLowerCase() !== name.trim().toLowerCase() ? file.docType : null;
  return {
    name,
    url,
    downloadUrl: `${url}${url.includes('?') ? '&' : '?'}download=1`,
    kind: previewKind(file),
    typeChip,
    sizeBytes: file.sizeBytes
  };
}

/** The next larger zoom step above the current effective scale. */
export function zoomIn(current: number): number {
  return ZOOM_STEPS.find(step => step > current * 1.01) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
}

/** The next smaller zoom step below the current effective scale. */
export function zoomOut(current: number): number {
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
    if (ZOOM_STEPS[i] < current * 0.99) return ZOOM_STEPS[i];
  }
  return ZOOM_STEPS[0];
}

export function clampPage(page: number, pageCount: number): number {
  if (!Number.isFinite(page) || pageCount < 1) return 1;
  return Math.min(Math.max(1, Math.round(page)), pageCount);
}

/** Scale that fits a page of `pageWidth` points into `containerWidth` CSS pixels, with side gutters. */
export function fitWidthScale(containerWidth: number, pageWidth: number, gutter = 32): number {
  if (pageWidth <= 0) return 1;
  return Math.max(0.1, (Math.max(containerWidth, 200) - gutter) / pageWidth);
}

export function formatFileSize(bytes?: number): string | null {
  if (!bytes || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
