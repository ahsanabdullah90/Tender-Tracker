import { describe, it, expect } from 'vitest';
import {
  clampPage,
  dossierFileUrl,
  fitWidthScale,
  formatFileSize,
  previewKind,
  toViewerDocument,
  zoomIn,
  zoomOut,
  ZOOM_STEPS
} from '../../src/client/components/inbox/documentViewerModel.js';

describe('documentViewerModel', () => {
  it('builds dossier URLs from bare names, Windows paths and absolute URLs', () => {
    expect(dossierFileUrl('t1', 'C:\\data\\dossiers\\t1\\Notice #1.pdf')).toBe('/api/dossiers/t1/Notice%20%231.pdf');
    expect(dossierFileUrl('t1', '/uploads/x.pdf')).toBe('/uploads/x.pdf');
    expect(dossierFileUrl('t1', '//evil.example/x.pdf')).toBe('/api/dossiers/t1/x.pdf');
  });

  it('classifies files by MIME type or extension', () => {
    expect(previewKind({ localPath: 'a.PDF' })).toBe('pdf');
    expect(previewKind({ localPath: 'a.bin', mimeType: 'application/pdf' })).toBe('pdf');
    expect(previewKind({ localPath: 'a.jpeg' })).toBe('image');
    expect(previewKind({ localPath: 'a.docx' })).toBe('other');
  });

  it('adds download URLs and drops a type chip that repeats the name', () => {
    const doc = toViewerDocument('t1', { label: 'NOTICE', localPath: '/files/n.pdf?v=2', docType: 'notice' }, 0);
    expect(doc.downloadUrl).toBe('/files/n.pdf?v=2&download=1');
    expect(doc.typeChip).toBeNull();
    expect(toViewerDocument('t1', { localPath: 'x.pdf' }, 4).name).toBe('Document 5');
  });

  it('steps zoom through fixed levels from any current scale', () => {
    expect(zoomIn(1)).toBe(1.25);
    expect(zoomIn(1.1)).toBe(1.25);
    expect(zoomOut(1.1)).toBe(1);
    expect(zoomOut(1)).toBe(0.75);
    expect(zoomIn(10)).toBe(ZOOM_STEPS[ZOOM_STEPS.length - 1]);
    expect(zoomOut(0.1)).toBe(ZOOM_STEPS[0]);
  });

  it('clamps page numbers and fits pages to the width', () => {
    expect(clampPage(0, 5)).toBe(1);
    expect(clampPage(9, 5)).toBe(5);
    expect(clampPage(Number.NaN, 5)).toBe(1);
    expect(fitWidthScale(1232, 600)).toBe(2);
    expect(fitWidthScale(1000, 0)).toBe(1);
  });

  it('formats file sizes', () => {
    expect(formatFileSize(undefined)).toBeNull();
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(2048)).toBe('2 KB');
    expect(formatFileSize(5 * 1024 * 1024)).toBe('5.0 MB');
  });
});
