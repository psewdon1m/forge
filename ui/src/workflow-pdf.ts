import { AnnotationMode, getDocument, PDFDataRangeTransport, PDFWorker, type PDFDocumentProxy } from 'pdfjs-dist';
import ConvertWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&inline';
import { comparePdfLayers } from './pdf-layer-comparison';

declare global {
  interface Window {
    workflowPdfSource: { read(start: number, end: number): Promise<Uint8Array> };
    workflowPdf: { open: typeof open; page: typeof convertPage; layers: typeof compareLayers; raster: typeof rasterPage };
  }
}

const pdfResources = import.meta.glob<string>([
  '/node_modules/pdfjs-dist/cmaps/*.bcmap',
  '/node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}',
  '/node_modules/pdfjs-dist/wasm/{jbig2,openjpeg}.wasm',
], { eager: true, import: 'default', query: '?url&inline' });
const resourceDirectories = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm' };

class PdfBinaryData {
  async fetch({ kind, filename }: { kind: keyof typeof resourceDirectories; filename: string }) {
    const asset = pdfResources['/node_modules/pdfjs-dist/' + resourceDirectories[kind] + '/' + filename];
    if (!asset) throw new Error('A PDF renderer resource is missing.');
    return Uint8Array.from(atob(asset.slice(asset.indexOf(',') + 1)), character => character.charCodeAt(0));
  }
}

const rangeSize = 1024 * 1024;
const maxRangeSize = 128 * rangeSize;

class LocalPdfSource extends PDFDataRangeTransport {
  #active = true;
  #failed: (error: unknown) => void;

  constructor(size: number, failed: (error: unknown) => void) {
    super(size, null, true);
    this.#failed = failed;
  }

  override requestDataRange(start: number, end: number) {
    void this.#read(start, end).then(bytes => {
      if (bytes && this.#active) this.onDataRange(start, bytes);
    }).catch(error => { if (this.#active) this.#failed(error); });
  }

  override abort() { this.#active = false; }

  async #read(start: number, end: number) {
    if (end - start > maxRangeSize) throw new Error('The PDF needs too much data at once.');
    const bytes = new Uint8Array(end - start);
    for (let offset = start; offset < end && this.#active; offset += rangeSize) {
      const chunk = await window.workflowPdfSource.read(offset, Math.min(end, offset + rangeSize));
      bytes.set(chunk, offset - start);
    }
    if (this.#active) return bytes;
  }
}

let pdf: PDFDocumentProxy;
let interrupted: Promise<never>;

async function reply<T>(task: () => Promise<T>) {
  try { return { value: await Promise.race([interrupted, task()]) }; }
  catch (error) {
    if (error instanceof Error && error.name === 'PasswordException') return { error: 'The PDF is password-protected.' };
    return { error: error instanceof Error ? error.message : 'Could not convert the PDF.' };
  }
}

function open(size: number) {
  let reject: (error: unknown) => void;
  interrupted = new Promise((_, fail) => { reject = fail; });
  return reply(async () => {
    const port = new ConvertWorker();
    const worker = PDFWorker.create({ port });
    port.addEventListener('error', () => reject(new Error('Could not start the PDF renderer.')), { once: true });
    const loading = getDocument({
      range: new LocalPdfSource(size, reject), worker,
      disableAutoFetch: true, disableStream: true, rangeChunkSize: rangeSize,
      enableXfa: false, useWorkerFetch: false, BinaryDataFactory: PdfBinaryData, stopAtErrors: true,
      maxImageSize: 50_000_000,
      canvasMaxAreaInBytes: 64 * 1024 * 1024,
    });
    pdf = await loading.promise;
    return pdf.numPages;
  });
}

async function renderPage(page: Awaited<ReturnType<PDFDocumentProxy['getPage']>>, format: 'png' | 'jpeg' | 'rgb') {
  const natural = page.getViewport({ scale: 1 });
  const longest = Math.max(natural.width, natural.height);
  if (!(longest > 0 && Number.isFinite(longest))) throw new Error('The PDF page has invalid dimensions.');
  const viewport = page.getViewport({ scale: Math.min(200 / 72, 4096 / longest) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  try {
    await page.render({ canvas, viewport, annotationMode: AnnotationMode.ENABLE, background: '#fff' }).promise;
    const dimensions = { width: natural.width, height: natural.height, pixelWidth: canvas.width, pixelHeight: canvas.height };
    if (format === 'rgb') {
      const rgba = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      const bytes = new Uint8Array(canvas.width * canvas.height * 3);
      for (let source = 0, target = 0; source < rgba.length; source += 4, target += 3) {
        if (rgba[source + 3] !== 255) throw new Error('The rendered page is not opaque.');
        bytes[target] = rgba[source];
        bytes[target + 1] = rgba[source + 1];
        bytes[target + 2] = rgba[source + 2];
      }
      return { ...dimensions, bytes };
    }
    const image = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not encode the PDF page.')), 'image/' + format, .95);
    });
    return { ...dimensions, bytes: new Uint8Array(await image.arrayBuffer()) };
  } finally { canvas.width = canvas.height = 0; }
}

function convertPage(number: number, format: 'txt' | 'png' | 'jpeg') {
  return reply(async () => {
    const page = await pdf.getPage(number);
    try {
      if (format === 'txt') {
        const { items } = await page.getTextContent();
        const text = items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '').join('').trimEnd();
        return new TextEncoder().encode(text + '\n');
      }
      return (await renderPage(page, format)).bytes;
    } finally { page.cleanup(); }
  });
}

function compareLayers(number: number, limit: number) {
  return reply(async () => {
    const page = await pdf.getPage(number);
    try { return await comparePdfLayers(page, limit); }
    finally { page.cleanup(); }
  });
}

function rasterPage(number: number, format: 'png' | 'rgb' = 'png') {
  return reply(async () => {
    const page = await pdf.getPage(number);
    try { return await renderPage(page, format); }
    finally { page.cleanup(); }
  });
}

window.workflowPdf = { open, page: convertPage, layers: compareLayers, raster: rasterPage };
