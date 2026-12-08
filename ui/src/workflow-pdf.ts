import { AnnotationMode, getDocument, PDFDataRangeTransport, PDFWorker, type PDFDocumentProxy } from 'pdfjs-dist';
import ConvertWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&inline';
import { comparePdfLayers } from './pdf-layer-comparison';
import type { RedactionRegion } from './project-api';
import { canvasBytes, opaquePageRgb } from './privacy-page-raster';

declare global {
  interface Window {
    workflowPdfSource: { read(start: number, end: number): Promise<Uint8Array> };
    workflowPdf: { open: typeof open; page: typeof convertPage; layers: typeof compareLayers; views: typeof pageViews;
      catalogAttachmentCount: typeof catalogAttachmentCount;
      raster: typeof rasterPage; worksheetPages: typeof worksheetPages; nativeTextDiffers: typeof nativeTextDiffers;
      semanticText: typeof semanticText };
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
    if (error instanceof Error && error.name === 'PasswordException') {
      return { error: 'The PDF is password-protected.', code: 'PDF_PASSWORD_REQUIRED' };
    }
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

function pageViews() {
  return reply(async () => {
    const boxes: (number[] | null)[] = [];
    for (let page = 1; page <= Math.min(pdf.numPages, 32); page++) {
      const box = await pdf.getPage(page).then(value => value.view, () => null);
      boxes.push(box?.length === 4 && box.every(Number.isFinite) ? box : null);
    }
    return boxes;
  });
}

function catalogAttachmentCount() {
  return reply(async () => (await pdf.getAttachments())?.size ?? 0);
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
      return { ...dimensions, ...await opaquePageRgb(canvas, regions, format === 'review') };
    }
    return { ...dimensions, bytes: await canvasBytes(canvas, format) };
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

function nativeTextDiffers(number: number, visible: string) {
  return reply(async () => {
    const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const page = await pdf.getPage(number);
    const stream = page.streamTextContent().getReader();
    let text = '';
    try {
      for (;;) {
        const entry = await stream.read();
        if (entry.done) break;
        for (const item of entry.value.items) {
          if ('str' in item) text += item.str;
          if (text.length > 256 * 1024) throw new Error('The PDF text comparison exceeds the inventory limit.');
        }
      }
      return normalize(text) !== normalize(visible);
    } finally {
      await stream.cancel().catch(() => {});
      page.cleanup();
    }
  });
}

function semanticText() {
  return reply(async () => {
    const page = await pdf.getPage(1);
    try {
      const { items } = await page.getTextContent();
      if (items.length > 128) throw new Error('The public report text inventory exceeds its limit.');
      const text = items.flatMap(item => 'str' in item ? [item.str] : []).join(' ');
      if (text.length > 4096) throw new Error('The public report text exceeds its limit.');
      return text.replace(/\s+/gu, ' ').trim();
    } finally { page.cleanup(); }
  });
}

function rasterPage(number: number, format: 'png' | 'rgb' | 'review' = 'png', regions?: RedactionRegion[]) {
  return reply(async () => {
    const page = await pdf.getPage(number);
    try { return await renderPage(page, format, regions); }
    finally { page.cleanup(); }
  });
}

function worksheetPages() {
  return reply(async () => {
    const outline = await pdf.getOutline();
    if (!outline || outline.length < 1 || outline.length > 128) throw new Error('Invalid worksheet inventory.');
    return Promise.all(outline.map(async item => {
      const destination = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest;
      const target = destination?.[0];
      if (target == null || item.items.length) throw new Error('Invalid worksheet destination.');
      const index = typeof target === 'number' ? target : await pdf.getPageIndex(target);
      return { name: item.title, page: index + 1 };
    }));
  });
}

window.workflowPdf = { open, page: convertPage, layers: compareLayers, views: pageViews, catalogAttachmentCount,
  raster: rasterPage, worksheetPages, nativeTextDiffers, semanticText };
