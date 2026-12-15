import { createDocxEditor } from '@docx-editor.dev/core';
import '@docx-editor.dev/core/styles/editor.css';
import type { RedactionRegion } from './project-api';
import { opaquePageRgb } from './privacy-page-raster';

const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

declare global {
  interface Window {
    firstDocxPage: (size: number) => Promise<{ x: number; y: number; width: number; height: number } | null>;
    privateDocx: { open: typeof openPrivateDocx; page: typeof privatePage; raster: typeof capturedPageRgb };
  }
}

async function readDocument(size: number) {
  const bytes = new Uint8Array(size);
  const chunk = 1024 * 1024;
  for (let offset = 0; offset < size; offset += chunk) {
    bytes.set(await window.workflowPdfSource.read(offset, Math.min(size, offset + chunk)), offset);
  }
  return bytes;
}

window.firstDocxPage = async size => {
  const bytes = await readDocument(size);
  const host = document.getElementById('document')!;
  const startingZoom = .5;
  const editor = createDocxEditor({ container: host, mode: 'view', zoom: startingZoom });
  let failed = false;
  editor.on('error', () => { failed = true; });
  editor.load(bytes);

  const deadline = performance.now() + 8000;
  const firstPage = () => host.querySelector<HTMLElement>('.docx-page');
  let page = firstPage();
  while (!page && !failed && performance.now() < deadline) {
    await frame();
    page = firstPage();
  }
  if (!page || failed) return null;

  const { width, height } = page.getBoundingClientRect();
  const longest = Math.max(width, height);
  if (!(longest > 0)) return null;
  editor.setZoom(Math.min(1, startingZoom * 600 / longest));
  await frame();

  page = firstPage();
  if (!page) return null;
  await Promise.allSettled([document.fonts.ready, ...Array.from(page.querySelectorAll('img'), image => image.decode())]);
  await frame();
  page = firstPage();
  if (!page) return null;
  page.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  await frame();
  const rect = page.getBoundingClientRect();
  const x = Math.max(0, Math.ceil(rect.left));
  const y = Math.max(0, Math.ceil(rect.top));
  const right = Math.min(innerWidth, Math.floor(rect.right));
  const bottom = Math.min(innerHeight, Math.floor(rect.bottom));
  if (right - x < rect.width - 3 || bottom - y < rect.height - 3) return null;
  return { x, y, width: right - x, height: bottom - y };
};

const privateZoom = 0.75;
let privateEditor: ReturnType<typeof createDocxEditor> | undefined;
let privatePageCount = 0;
let currentPrivateZoom = privateZoom;

async function openPrivateDocx(size: number) {
  if (!Number.isSafeInteger(size) || size < 1 || size > 32 * 1024 * 1024) throw new Error('The Word document exceeds the rendering limit.');
  const bytes = await readDocument(size);
  const host = document.getElementById('document')!;
  const editor = createDocxEditor({ container: host, mode: 'view', zoom: privateZoom });
  let failed = false;
  editor.on('error', () => { failed = true; });
  editor.load(bytes);
  const deadline = performance.now() + 15_000;
  while ((!editor.getPageGeometry().length || editor.snapshot().isOpening) && !failed && performance.now() < deadline) await frame();
  await document.fonts.ready;
  editor.relayout({ sync: true });
  await frame();
  const snapshot = editor.snapshot();
  const count = editor.getPageGeometry().length;
  if (failed || snapshot.parseError || snapshot.openFailure || snapshot.isOpening || snapshot.fontSubstitutions?.length || count < 1 || count > 128) {
    throw new Error('The Word document requires a complete layout and available fonts.');
  }
  privateEditor = editor;
  privatePageCount = count;
  currentPrivateZoom = privateZoom;
  return count;
}

async function privatePage(number: number) {
  const editor = privateEditor;
  if (!editor || !Number.isSafeInteger(number) || number < 1 || number > privatePageCount) throw new Error('The Word page is unavailable.');
  const geometry = editor.getPageGeometry()[number - 1]?.box;
  if (!geometry || geometry.width <= 0 || geometry.height <= 0) throw new Error('The Word page size is unavailable.');
  // The hidden Windows viewport can be smaller than the requested window size.
  const zoom = Math.min(privateZoom, (innerWidth - 24) * .75 / geometry.width, (innerHeight - 24) * .75 / geometry.height);
  if (zoom !== currentPrivateZoom) {
    editor.setZoom(zoom);
    currentPrivateZoom = zoom;
    await frame();
  }
  const host = document.getElementById('document')!;
  const displayed = () => host.querySelector<HTMLElement>(`.docx-page[data-page-index="${number - 1}"]`);
  editor.scrollToPage(number);
  const deadline = performance.now() + 5_000;
  let page = displayed();
  while (!page && performance.now() < deadline) { await frame(); page = displayed(); }
  if (!page || editor.getPageGeometry().length !== privatePageCount) throw new Error('The Word pagination changed.');
  page.scrollIntoView({ block: 'center', inline: 'center' });
  await Promise.all(Array.from(page.querySelectorAll('img'), image => image.decode()));
  await frame();
  await frame();
  if (page !== displayed()) throw new Error('The Word page changed while rendering.');
  const bounds = page.getBoundingClientRect();
  const x = Math.floor(bounds.left), y = Math.floor(bounds.top);
  const width = Math.ceil(bounds.right) - x, height = Math.ceil(bounds.bottom) - y;
  if (x < 0 || y < 0 || x + width > innerWidth || y + height > innerHeight || width < 1 || height < 1) {
    throw new Error('The complete Word page does not fit the renderer.');
  }
  return { rect: { x, y, width, height }, widthMpt: Math.round(bounds.width * 750 / zoom),
    heightMpt: Math.round(bounds.height * 750 / zoom) };
}

async function capturedPageRgb(png: string, regions: RedactionRegion[] | undefined, preview: boolean) {
  const image = new Image();
  image.src = 'data:image/png;base64,' + png;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  if (canvas.width * canvas.height > 20_000_000) throw new Error('The Word raster exceeds the page limit.');
  try {
    canvas.getContext('2d')!.drawImage(image, 0, 0);
    return { width: canvas.width, height: canvas.height, ...await opaquePageRgb(canvas, regions, preview) };
  } finally { canvas.width = canvas.height = 0; }
}

window.privateDocx = { open: openPrivateDocx, page: privatePage, raster: capturedPageRgb };
