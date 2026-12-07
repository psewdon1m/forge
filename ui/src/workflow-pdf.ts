import { AnnotationMode, getDocument, PDFDataRangeTransport, PDFWorker, type PDFDocumentProxy } from 'pdfjs-dist';
import ConvertWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&inline';
import { comparePdfLayers } from './pdf-layer-comparison';
import type { RedactionRegion } from './project-api';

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

function open(size: number, privateReview = false) {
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
      ...(privateReview ? { useSystemFonts: false } : {}),
    });
    pdf = await loading.promise;
    if (privateReview) {
      const { info } = await pdf.getMetadata();
      if ('IsXFAPresent' in info && info.IsXFAPresent) throw new Error('No complete render is available for XFA forms.');
    }
    return pdf.numPages;
  });
}

async function renderPage(page: Awaited<ReturnType<PDFDocumentProxy['getPage']>>, format: 'png' | 'jpeg' | 'rgb' | 'review', regions?: RedactionRegion[]) {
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
    if (format === 'rgb' || format === 'review') {
      const context = canvas.getContext('2d')!;
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      const rgba = pixels.data;
      if (regions) {
        if (regions.length > 256 || regions.some(({ x0, y0, x1, y1 }) =>
          ![x0, y0, x1, y1].every(Number.isSafeInteger) || x0 < 0 || y0 < 0 || x0 >= x1 || y0 >= y1 || x1 > canvas.width || y1 > canvas.height)) {
          throw new Error('The mask is outside the canonical PDF page.');
        }
        const stride = canvas.width * 4;
        const sorted = [...regions].sort((a, b) => a.x0 - b.x0);
        for (let row = 0; row < canvas.height; row++) {
          let written = 0;
          for (const { x0, y0, x1, y1 } of sorted) {
            if (row < y0 || row >= y1 || x1 <= written) continue;
            for (let offset = row * stride + Math.max(x0, written) * 4; offset < row * stride + x1 * 4; offset += 4) {
              rgba[offset] = rgba[offset + 1] = rgba[offset + 2] = 0;
            }
            written = x1;
          }
        }
      }
      const bytes = new Uint8Array(canvas.width * canvas.height * 3);
      for (let source = 0, target = 0; source < rgba.length; source += 4, target += 3) {
        if (rgba[source + 3] !== 255) throw new Error('The rendered page is not opaque.');
        bytes[target] = rgba[source];
        bytes[target + 1] = rgba[source + 1];
        bytes[target + 2] = rgba[source + 2];
      }
      if (format === 'rgb') return { ...dimensions, bytes };
      context.putImageData(pixels, 0, 0);
      return { ...dimensions, bytes, preview: await canvasBytes(canvas, 'png') };
    }
    return { ...dimensions, bytes: await canvasBytes(canvas, format) };
  } finally { canvas.width = canvas.height = 0; }
}

async function canvasBytes(canvas: HTMLCanvasElement, format: 'png' | 'jpeg') {
  const image = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not encode the PDF page.')), 'image/' + format, .95);
  });
  return new Uint8Array(await image.arrayBuffer());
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

function rasterPage(number: number, format: 'png' | 'rgb' | 'review' = 'png', regions?: RedactionRegion[]) {
  return reply(async () => {
    const page = await pdf.getPage(number);
    try { return await renderPage(page, format, regions); }
    finally { page.cleanup(); }
  });
}

window.workflowPdf = { open, page: convertPage, layers: compareLayers, raster: rasterPage };
