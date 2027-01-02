import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface RenderedPdfPage {
  pageNumber: number;
  dataUrl: string;
  width: number;
  height: number;
}

export interface RenderPdfOptions {
  maxPages?: number;
  maxEdgePx?: number;
  jpegQuality?: number;
  signal?: AbortSignal;
  onProgress?: (current: number, total: number) => void;
  onTruncated?: (totalPdfPages: number, importedPages: number) => void;
}

/**
 * Renders a PDF file completely client-side into annotatable JPEG data URLs
 * using pdfjs-dist. Zero API keys, zero server upload.
 */
export async function renderPdfFileToImages(
  file: File,
  options: RenderPdfOptions = {},
): Promise<RenderedPdfPage[]> {
  const maxPages = options.maxPages ?? 25;
  const maxEdgePx = options.maxEdgePx ?? 1350;
  const jpegQuality = options.jpegQuality ?? 0.8;
  const signal = options.signal;

  if (signal?.aborted) {
    throw new DOMException('Importazione PDF annullata', 'AbortError');
  }

  const buffer = await file.arrayBuffer();
  if (signal?.aborted) {
    throw new DOMException('Importazione PDF annullata', 'AbortError');
  }
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
  const pdf = await loadingTask.promise;

  try {
    const total = Math.min(pdf.numPages, maxPages);
    if (pdf.numPages > maxPages) {
      options.onTruncated?.(pdf.numPages, total);
    }
    const results: RenderedPdfPage[] = [];

    for (let pageNum = 1; pageNum <= total; pageNum++) {
      if (signal?.aborted) {
        throw new DOMException('Importazione PDF annullata', 'AbortError');
      }
      options.onProgress?.(pageNum, total);
      const page = await pdf.getPage(pageNum);
      const canvas = document.createElement('canvas');
      try {
        const baseViewport = page.getViewport({ scale: 1 });
        const longest = Math.max(baseViewport.width, baseViewport.height, 1);
        const scale = Math.min(2.0, Math.max(0.05, maxEdgePx / longest));
        const viewport = page.getViewport({ scale });

        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) continue;

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const renderTask = page.render({
          canvas,
          canvasContext: ctx,
          viewport,
        });
        if (signal) {
          const onAbort = () => renderTask.cancel();
          signal.addEventListener('abort', onAbort, { once: true });
          try {
            await renderTask.promise;
          } finally {
            signal.removeEventListener('abort', onAbort);
          }
        } else {
          await renderTask.promise;
        }

        const dataUrl = canvas.toDataURL('image/jpeg', jpegQuality);
        results.push({
          pageNumber: pageNum,
          dataUrl,
          width: canvas.width,
          height: canvas.height,
        });
      } finally {
        page.cleanup();
        canvas.width = 0;
        canvas.height = 0;
      }
    }

    return results;
  } finally {
    await loadingTask.destroy();
  }
}
