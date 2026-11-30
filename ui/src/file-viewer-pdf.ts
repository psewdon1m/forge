import { getDocument, PDFDataRangeTransport, PDFWorker, type PDFDocumentProxy } from 'pdfjs-dist';
import ViewerWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&inline';

export function openViewerPdf(src: string, bytes: number, signal: AbortSignal,
  opened: (document: PDFDocumentProxy) => void, failed: (message: string) => void) {
  const port = new ViewerWorker();
  const worker = PDFWorker.create({ port });
  class ViewerRanges extends PDFDataRangeTransport {
    override requestDataRange(start: number, end: number) {
      void fetch(src, { signal, headers: { Range: 'bytes=' + start + '-' + (end - 1) } })
        .then(async response => {
          if (response.status !== 206) throw new Error('Could not read this PDF.');
          const chunk = new Uint8Array(await response.arrayBuffer());
          if (chunk.length !== end - start) throw new Error('Incomplete PDF range.');
          if (!signal.aborted) this.onDataRange(start, chunk);
        }).catch(error => { if (!signal.aborted) failed(error.message); });
    }
  }
  const loading = getDocument({
    range: new ViewerRanges(bytes, null, true), worker, disableAutoFetch: true, disableStream: true,
    enableXfa: false, useWasm: false, useWorkerFetch: false, maxImageSize: 64_000_000,
  });
  void loading.promise.then(document => { if (!signal.aborted) opened(document); })
    .catch(error => { if (!signal.aborted) failed(error.message || 'Could not open this PDF.'); });
  return () => { void loading.destroy().catch(() => {}).finally(() => { worker.destroy(); port.terminate(); }); };
}
