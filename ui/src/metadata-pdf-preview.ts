import { AnnotationMode, getDocument, PDFWorker, type RenderTask } from 'pdfjs-dist';
import PreviewWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&inline';

export async function renderPdfPreview(bytes: Uint8Array, signal: AbortSignal, edge = 448): Promise<string | undefined> {
  return (await renderPdfPagePreview(bytes, signal, 1, edge, AnnotationMode.DISABLE)).src;
}

export async function renderPdfPagePreview(bytes: Uint8Array, signal: AbortSignal, pageNumber: number, edge = 1440,
  annotationMode = AnnotationMode.ENABLE) {
  signal.throwIfAborted();
  const port = new PreviewWorker();
  const worker = PDFWorker.create({ port });
  const loading = getDocument({
    data: bytes,
    worker,
    enableXfa: false,
    useWasm: false,
    useWorkerFetch: false,
    maxImageSize: 32_000_000,
    canvasMaxAreaInBytes: 32 * 1024 * 1024,
  });
  let drawing: RenderTask | undefined;
  let rejectInterrupted: (reason?: unknown) => void = () => {};
  const interrupted = new Promise<never>((_, reject) => { rejectInterrupted = reject; });
  const stop = () => {
    drawing?.cancel();
    rejectInterrupted(new Error('PDF preview interrupted'));
  };
  const deadline = window.setTimeout(stop, 10_000);
  signal.addEventListener('abort', stop, { once: true });
  port.addEventListener('error', stop, { once: true });
  try {
    const document = await Promise.race([loading.promise, interrupted]);
    if (pageNumber > document.numPages) return { pages: document.numPages };
    const page = await Promise.race([document.getPage(pageNumber), interrupted]);
    const natural = page.getViewport({ scale: 1 });
    const longest = Math.max(natural.width, natural.height);
    if (!(longest > 0 && Number.isFinite(longest))) return { pages: document.numPages };
    const viewport = page.getViewport({ scale: Math.min(1536, Math.max(16, edge)) / longest });
    const canvas = window.document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    drawing = page.render({ canvas, viewport, annotationMode, background: '#fff' });
    await Promise.race([drawing.promise, interrupted]);
    return { pages: document.numPages, src: canvas.toDataURL('image/png') };
  } finally {
    window.clearTimeout(deadline);
    signal.removeEventListener('abort', stop);
    port.removeEventListener('error', stop);
    void loading.destroy().catch(() => {});
    worker.destroy();
    port.terminate();
  }
}
