import { AnnotationMode, getDocument, PDFWorker, type RenderTask } from 'pdfjs-dist';
import PreviewWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&inline';

export async function renderPdfPreview(bytes: Uint8Array, signal: AbortSignal, edge = 448): Promise<string | undefined> {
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
    const page = await Promise.race([document.getPage(1), interrupted]);
    const natural = page.getViewport({ scale: 1 });
    const longest = Math.max(natural.width, natural.height);
    if (!(longest > 0 && Number.isFinite(longest))) return;
    const viewport = page.getViewport({ scale: Math.min(1536, Math.max(16, edge)) / longest });
    const canvas = window.document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    drawing = page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE, background: '#fff' });
    await Promise.race([drawing.promise, interrupted]);
    return canvas.toDataURL('image/png');
  } finally {
    window.clearTimeout(deadline);
    signal.removeEventListener('abort', stop);
    port.removeEventListener('error', stop);
    void loading.destroy().catch(() => {});
    worker.destroy();
    port.terminate();
  }
}
