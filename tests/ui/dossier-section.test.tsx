import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DossierSection } from '../../src/client/components/inbox/DossierSection.js';

// jsdom cannot run pdf.js: hand the viewer a fake 3-page document (A4-ish, 600 x 800 points).
const pdfMock = vi.hoisted(() => ({
  fail: false,
  renders: [] as number[]
}));
vi.mock('../../src/client/components/inbox/pdfDocument.js', () => ({
  isRenderCancelled: () => false,
  openPdf: () => ({
    destroy: () => undefined,
    promise: pdfMock.fail
      ? Promise.reject(new Error('bad pdf'))
      : Promise.resolve({
          numPages: 3,
          getPage: async (n: number) => ({
            getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
            render: () => {
              pdfMock.renders.push(n);
              return { promise: Promise.resolve(), cancel: () => undefined };
            }
          })
        })
  })
}));

const docState = {
  kind: 'done',
  tone: 'ok',
  bannerTitle: 'Processed',
  bannerDetail: 'Files downloaded'
} as unknown as Parameters<typeof DossierSection>[0]['docState'];

function renderFiles(files: Parameters<typeof DossierSection>[0]['files']) {
  return render(
    <DossierSection
      tenderId="t-1"
      files={files}
      docState={docState}
      fetchingDocs={false}
      uploadingFile={false}
      onUploadFile={() => undefined}
    />
  );
}

beforeEach(() => {
  pdfMock.fail = false;
  pdfMock.renders = [];
  HTMLCanvasElement.prototype.getContext = vi.fn(
    () => ({})
  ) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('DossierSection saved documents rows', () => {
  it('keeps the name, type chip and buttons in separate, non-shrinking slots', () => {
    renderFiles([
      {
        label: 'Bidding document for district facilities',
        localPath: 'a.pdf',
        docType: 'BIDDING-DOCUMENT',
        sizeBytes: 2_516_582
      }
    ]);
    const row = screen.getByTestId('dossier-file-row');
    expect(row.className).toContain('flex-wrap');
    const link = within(row).getByRole('link', { name: /^Bidding document for district facilities/ });
    expect(link).toHaveAttribute('title', 'Bidding document for district facilities · BIDDING-DOCUMENT');
    expect(link.className).toContain('overflow-hidden');
    expect(within(link).getByText('BIDDING-DOCUMENT').className).toContain('truncate');
    expect(within(link).getByText('PDF · 2.4 MB')).toBeInTheDocument();
    const actions = within(row).getByRole('button', {
      name: 'Preview Bidding document for district facilities'
    }).parentElement!;
    expect(actions.className).toContain('shrink-0');
    expect(within(actions).getByRole('link', { name: /Download/ })).toHaveAttribute(
      'href',
      '/api/dossiers/t-1/a.pdf?download=1'
    );
  });

  it('hides a type chip that only repeats the document name', () => {
    renderFiles([{ label: 'NOTICE', localPath: 'n.pdf', docType: 'notice' }]);
    const link = within(screen.getByTestId('dossier-file-row')).getByRole('link', { name: /^NOTICE/ });
    expect(within(link).getAllByText(/notice/i)).toHaveLength(1);
  });

  it('offers no preview for files the browser cannot show, only a download', () => {
    renderFiles([{ label: 'BOQ sheet', localPath: 'boq.xlsx' }]);
    const row = screen.getByTestId('dossier-file-row');
    expect(within(row).queryByRole('button', { name: /Preview/ })).not.toBeInTheDocument();
    expect(within(row).getByRole('link', { name: 'Download BOQ sheet' })).toBeInTheDocument();
  });
});

describe('DossierSection upload', () => {
  it("sends the Client's document tick (on by default) with each upload", async () => {
    const user = userEvent.setup();
    const onUploadFile = vi.fn();
    render(
      <DossierSection
        tenderId="t-1"
        files={[]}
        docState={docState}
        fetchingDocs={false}
        uploadingFile={false}
        onUploadFile={onUploadFile}
      />
    );
    const tick = screen.getByRole('checkbox', { name: "Client's document" });
    expect(tick).toBeChecked();
    const input = screen.getByLabelText('Upload tender notice image or PDF');
    await user.upload(input, new File(['a'], 'notice.pdf', { type: 'application/pdf' }));
    expect(onUploadFile).toHaveBeenLastCalledWith(expect.any(File), true);
    await user.click(tick);
    await user.upload(input, new File(['b'], 'our costing.pdf', { type: 'application/pdf' }));
    expect(onUploadFile).toHaveBeenLastCalledWith(expect.any(File), false);
  });
});

describe('DossierSection document viewer', () => {
  const files = [
    { label: 'Notice', localPath: 'notice.pdf', mimeType: 'application/pdf' },
    { label: 'BOQ sheet', localPath: 'boq.xlsx' },
    { label: 'Newspaper cutting', localPath: 'cutting.png', mimeType: 'image/png' }
  ];

  it('opens a large viewer with every page, page count, zoom and download', async () => {
    const user = userEvent.setup();
    renderFiles(files);
    await user.click(screen.getByRole('button', { name: 'Preview Notice' }));
    const dialog = screen.getByRole('dialog', { name: 'Notice' });
    expect(within(dialog).getByText(/Document 1 of 2/)).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: /Download/ })).toHaveAttribute(
      'href',
      '/api/dossiers/t-1/notice.pdf?download=1'
    );
    expect(within(dialog).getByRole('link', { name: /Open in new tab/ })).toHaveAttribute(
      'href',
      '/api/dossiers/t-1/notice.pdf'
    );
    expect(await within(dialog).findAllByRole('img', { name: /Page \d of 3/ })).toHaveLength(3);
    expect(within(dialog).getByText('/ 3')).toBeInTheDocument();
    await waitFor(() => expect(pdfMock.renders.length).toBeGreaterThan(0));

    // Fit width is on by default; zooming switches it off and shows a fixed zoom level.
    const fit = within(dialog).getByRole('button', { name: /Fit width/ });
    expect(fit).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(dialog).getByRole('button', { name: 'Zoom in (+)' }));
    expect(fit).toHaveAttribute('aria-pressed', 'false');
    const zoomLabel = within(dialog).getByTestId('viewer-zoom').textContent;
    await user.click(within(dialog).getByRole('button', { name: 'Zoom in (+)' }));
    expect(within(dialog).getByTestId('viewer-zoom').textContent).not.toBe(zoomLabel);
    fireEvent.keyDown(window, { key: '0' });
    expect(fit).toHaveAttribute('aria-pressed', 'true');

    // Page jump clamps to the document.
    const pageInput = within(dialog).getByRole('textbox', { name: 'Page number' });
    await user.clear(pageInput);
    await user.type(pageInput, '9{Enter}');
    expect(pageInput).toHaveValue('3');
    expect(within(dialog).getByRole('button', { name: 'Next page' })).toBeDisabled();
  });

  it('moves between previewable documents and closes with Escape', async () => {
    const user = userEvent.setup();
    renderFiles(files);
    await user.click(screen.getByRole('link', { name: /^Newspaper cutting/ }));
    const dialog = screen.getByRole('dialog', { name: 'Newspaper cutting' });
    expect(within(dialog).getByText(/Document 2 of 2/)).toBeInTheDocument();
    expect(within(dialog).getByRole('img', { name: 'Newspaper cutting' })).toHaveAttribute(
      'src',
      '/api/dossiers/t-1/cutting.png'
    );
    expect(within(dialog).getByRole('button', { name: 'Next document' })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Previous document' }));
    expect(screen.getByRole('dialog', { name: 'Notice' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it("falls back to the browser's own PDF viewer when the file cannot be read", async () => {
    pdfMock.fail = true;
    const user = userEvent.setup();
    renderFiles([files[0]]);
    await user.click(screen.getByRole('button', { name: 'Preview Notice' }));
    const dialog = screen.getByRole('dialog', { name: 'Notice' });
    const frame = await waitFor(() => {
      const el = dialog.querySelector('iframe');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(frame).toHaveAttribute('src', '/api/dossiers/t-1/notice.pdf#view=FitH');
    expect(within(dialog).queryByRole('toolbar')).not.toBeInTheDocument();
  });
});
