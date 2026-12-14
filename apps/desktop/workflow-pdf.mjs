import { BrowserWindow } from 'electron';
import { createHash } from 'node:crypto';
import { open, unlink, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { deflateRaw, inflateRaw } from 'node:zlib';
import { withDocumentRenderer } from './document-renderer.mjs';
import { recognizePdfPage, visibleOcrSession } from './workflow-ocr.mjs';
import { writePrivacyPdf } from './privacy-pdf.mjs';
import { encodeRasterPng, maskRasterState, readRasterSequence } from './privacy-raster-sequence.mjs';
import { literalDocumentInput, literalDocumentMarkup, maxStagedLiteralBytes } from './privacy-literal.mjs';
import { renderPrivacyWordPages } from './privacy-word.mjs';
import { officeInput, officeRuntimeDigest, renderOfficeInContainer } from './privacy-office.mjs';
import { renderStaticSvg } from './privacy-svg.mjs';
import { BatchBudget, documentLimits, legacyPdfPixelLimits, rasterScanLimits, verifiedRasterOutputLimits } from './privacy-budget.mjs';
import pdfLib from 'pdf-lib';

const { PDFDocument } = pdfLib;

const escape = value => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
})[character]);

async function printPdfBytes(content, signal) {
  signal?.throwIfAborted();
  const window = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
  });
  const abort = () => { if (!window.isDestroyed()) window.destroy(); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const page = '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' +
      '<style>body{margin:0;color:#171717;font-family:Arial,sans-serif}pre{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.4}</style>' + content;
    await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page));
    return await window.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true });
  } finally {
    signal?.removeEventListener('abort', abort);
    abort();
  }
}

export async function printWorkflowPdf(content, destination, signal) {
  const bytes = await printPdfBytes(content, signal);
  await writeFile(destination, bytes, { flag: 'wx', signal });
  return byteDigest(bytes);
}

const literalPdfCacheLimit = 8 * 1024 * 1024;
const literalRasterCacheLimit = 16 * 1024 * 1024;
const literalPdfEntries = 4;
const packRaster = promisify(deflateRaw);
const unpackRaster = promisify(inflateRaw);
let literalPdfPreview = new Map();
let literalPdfScope = new AbortController();

export function clearWorkflowLiteralPreview() {
  literalPdfScope.abort();
  literalPdfScope = new AbortController();
  literalPdfPreview = new Map();
}

async function stageLiteralPdf(bytes, destination, digest, signal) {
  signal?.throwIfAborted();
  const cache = literalPdfPreview;
  let entry = cache.get(digest);
  if (!entry) {
    for (const [key, previous] of cache) {
      if (cache.size < literalPdfEntries) break;
      if (previous.ready) cache.delete(key);
    }
    if (cache.size >= literalPdfEntries) {
      throw pdfError('PRIVACY_QUEUE_FULL', 'Wait for the current text documents to finish rendering.');
    }
    const deadline = AbortSignal.any([literalPdfScope.signal, AbortSignal.timeout(25_000)]);
    entry = {
      ready: false, rasterBytes: 0, pages: new Map(),
      pdf: printPdfBytes(literalDocumentMarkup(bytes, maxStagedLiteralBytes), deadline),
    };
    cache.set(digest, entry);
    entry.pdf.then(pdf => {
      entry.ready = true;
      if (pdf.length > literalPdfCacheLimit) cache.delete(digest);
    }, () => cache.delete(digest));
  }
  const pdf = await entry.pdf;
  signal?.throwIfAborted();
  await writeFile(destination, pdf, { flag: 'wx', signal });
  return { sha256: byteDigest(pdf), entry };
}

async function literalPage(entry, number, render) {
  const cached = entry.pages.get(number);
  if (cached) {
    const { packed, ...page } = await cached;
    return { ...page, pixels: await unpackRaster(packed) };
  }
  // Preview and publication must use the same pixels, even across renderer windows.
  const pending = (async () => {
    const { pixels, ...page } = await render(number, 'rgb');
    return { ...page, packed: await packRaster(pixels, { level: 1 }) };
  })();
  entry.pages.set(number, pending);
  try {
    const { packed, ...page } = await pending;
    if (entry.rasterBytes + packed.length <= literalRasterCacheLimit) entry.rasterBytes += packed.length;
    else entry.pages.delete(number);
    return { ...page, pixels: await unpackRaster(packed) };
  } catch (error) {
    entry.pages.delete(number);
    throw error;
  }
}

export async function convertWorkflowPdf(rendererDirectory, source, format, pageLimit, writePage, { prefix = false, timeout, signal, onOpen } = {}) {
  return withDocumentRenderer(rendererDirectory, 'workflow-pdf.html', source, async ({ size, evaluate }) => {
    async function convert(method, ...args) {
      signal?.throwIfAborted();
      const result = await evaluate('window.workflowPdf.' + method + '(...' + JSON.stringify(args) + ')');
      if ('error' in result) throw Object.assign(new Error(result.error), { code: result.code });
      return result.value;
    }
    const pageCount = await convert('open', size);
    if (!Number.isSafeInteger(pageCount) || pageCount < 1) throw new Error('The PDF has no readable pages.');
    if (!prefix && pageCount > pageLimit) throw new Error('The PDF exceeds the page limit for this conversion (' + pageLimit + ').');
    onOpen?.(pageCount);
    for (let page = 1; page <= Math.min(pageCount, pageLimit); page++) {
      const bytes = await convert('page', page, format);
      await writePage(page, pageCount, bytes, () => convert('page', page, 'png'));
    }
    return pageCount;
  }, { label: 'PDF', timeout, signal });
}

export async function flattenWorkflowPdf(rendererDirectory, source, destination) {
  const limit = verifiedRasterOutputLimits.itemLimit;
  await withDocumentRenderer(rendererDirectory, 'workflow-pdf.html', source, async ({ size, evaluate }) => {
    async function invoke(method, argument) {
      const result = await evaluate(`window.workflowPdf.${method}(${argument})`);
      if ('error' in result) throw new Error(result.error);
      return result.value;
    }
    const count = await invoke('open', size);
    if (!Number.isSafeInteger(count) || count < 1 || count > documentLimits.pages) throw new Error('PDF page limit reached.');
    const pdf = await PDFDocument.create({ updateMetadata: false });
    let bytes = 0;
    const pixels = new BatchBudget(legacyPdfPixelLimits);
    for (let page = 1; page <= count; page++) {
      const image = await invoke('raster', page);
      bytes += image.bytes.length;
      if (bytes > limit || ![image.width, image.height].every(value => Number.isFinite(value) && value > 0)) {
        throw new Error('PDF raster limit reached.');
      }
      const raster = await pdf.embedPng(new Uint8Array(image.bytes));
      if (!pixels.charge(raster.width * raster.height)) throw new Error('PDF raster limit reached.');
      pdf.addPage([image.width, image.height]).drawImage(raster, { x: 0, y: 0, width: image.width, height: image.height });
    }
    const flattened = await pdf.save({ addDefaultPage: false, updateFieldAppearances: false });
    if (flattened.length > limit) throw new Error('Flattened PDF exceeds the size limit.');
    await writeFile(destination, flattened, { flag: 'wx', mode: 0o600 });
  }, { label: 'PDF flattening', timeout: 25_000 });
}

function pdfError(code, message) {
  return Object.assign(new Error(message), { code });
}

async function renderPrivacyPages(rendererDirectory, source, sourceSha256, render, expectedSheets, signal = AbortSignal.timeout(60_000), literalEntry) {
  return withDocumentRenderer(rendererDirectory, 'workflow-pdf.html', source, async ({ size, evaluate }) => {
    async function invoke(method, args) {
      const result = await evaluate('window.workflowPdf.' + method + '(...' + JSON.stringify(args) + ')');
      if ('error' in result) throw pdfError('REDACTION_RENDER_UNSUPPORTED', 'The PDF could not be rendered completely.');
      return result.value;
    }
    const count = await invoke('open', [size, Boolean(sourceSha256), Boolean(literalEntry)]);
    if (!Number.isSafeInteger(count) || count < 1 || count > documentLimits.pages) throw pdfError('LIMIT', 'PDF page limit reached.');
    if (expectedSheets) {
      const sheets = await invoke('worksheetPages', []);
      if (sheets.length !== expectedSheets.length || sheets[0]?.page !== 1
          || sheets.some(({ name, page }, index) => name !== expectedSheets[index]
            || !Number.isSafeInteger(page) || page > count || (index > 0 && page <= sheets[index - 1].page))) {
        throw pdfError('RENDER_MISMATCH', 'The Office preview did not contain every expected visible worksheet in order.');
      }
    }
    const readRaster = async (number, format, regions) => {
      const image = await invoke('raster', [number, format, ...(regions ? [regions] : [])]);
      return { width: image.pixelWidth, height: image.pixelHeight, widthMpt: Math.round(image.width * 1000),
        heightMpt: Math.round(image.height * 1000), pixels: image.bytes, preview: image.preview,
        ...(image.pixelDigest && { pixelSha256: Buffer.from(image.pixelDigest).toString('hex'),
          previewWidth: image.previewWidth, previewHeight: image.previewHeight }) };
    };
    const raster = literalEntry ? async (number, format, regions) => {
      if (format !== 'rgb' && format !== 'review') return readRaster(number, format, regions);
      const page = maskRasterState(await literalPage(literalEntry, number, readRaster), regions);
      signal.throwIfAborted();
      return format === 'review' ? { ...page, preview: encodeRasterPng(page) } : page;
    } : readRaster;
    return render(count, raster, signal, { nativeTextDiffers: (number, visible) => invoke('nativeTextDiffers', [number, visible]),
      nativeTextMayMatch: (number, query) => invoke('nativeTextMayMatch', [number, query]),
      semanticText: () => invoke('semanticText', []) });
  }, { label: 'Privacy PDF rendering', timeout: 25_000, signal, temporarySourceSha256: sourceSha256 });
}

export function inspectSemanticPdf(rendererDirectory, source, sha256) {
  return renderPrivacyPages(rendererDirectory, source, sha256, async (pageCount, raster, _signal, presentation) => {
    if (pageCount !== 1) return { pageCount };
    const text = await presentation.semanticText();
    const { preview: _preview, ...page } = await raster(1, 'rgb');
    return { pageCount, text, page };
  });
}

const byteDigest = bytes => createHash('sha256').update(bytes).digest('hex');

function redactionThumbnail({ width, height, pixels }) {
  const scale = Math.min(1, 112 / width, 72 / height);
  const thumbnailWidth = Math.max(1, Math.floor(width * scale));
  const thumbnailHeight = Math.max(1, Math.floor(height * scale));
  const buffer = Buffer.alloc(thumbnailWidth * thumbnailHeight * 3);
  for (let y = 0; y < thumbnailHeight; y++) {
    const row = Math.floor((y + 0.5) * height / thumbnailHeight) * width;
    for (let x = 0; x < thumbnailWidth; x++) {
      const from = (row + Math.floor((x + 0.5) * width / thumbnailWidth)) * 3;
      const to = (y * thumbnailWidth + x) * 3;
      buffer[to] = pixels[from];
      buffer[to + 1] = pixels[from + 1];
      buffer[to + 2] = pixels[from + 2];
    }
  }
  return encodeRasterPng({ width: thumbnailWidth, height: thumbnailHeight, pixels: buffer }).toString('base64');
}

function thumbnailSource(snapshot, runtimeSha256, pageCount) {
  return byteDigest(JSON.stringify([snapshot.format, snapshot.sha256, runtimeSha256, pageCount]));
}

async function readStagedDocument(source, sha256, limit) {
  const file = await open(source, 'r');
  let bytes;
  try {
    const { size } = await file.stat();
    if (size > limit) throw pdfError('LIMIT', 'The document source exceeds the rendering limit.');
    bytes = Buffer.alloc(size);
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
      if (!bytesRead) throw pdfError('SOURCE_CHANGED', 'The staged document differs from the verified source.');
      offset += bytesRead;
    }
  } finally { await file.close(); }
  if (byteDigest(bytes) !== sha256) throw pdfError('SOURCE_CHANGED', 'The staged document differs from the verified source.');
  await unlink(source);
  return bytes;
}

function renderRasterStates({ pages, animated, output }, render, signal) {
  return render(pages.length, async (number, use, regions) => {
    const page = maskRasterState(pages[number - 1], regions);
    return use === 'review' ? { ...page, preview: encodeRasterPng(page) } : page;
  }, signal, { rasterOutput: output, animated });
}

async function renderDocumentPages(rendererDirectory, source, { format, sha256, stagedSha256, expectedPages, expectedSheets, runtimeSha256, rasterSequence, forceRasterPdf, svgViewport }, render, deadline) {
  if (svgViewport) {
    const timeout = AbortSignal.timeout(30_000);
    const signal = deadline ? AbortSignal.any([deadline, timeout]) : timeout;
    const page = await renderStaticSvg(rendererDirectory, source, stagedSha256, svgViewport, signal);
    return renderRasterStates({ pages: [page], animated: false, output: 'png' }, render, signal);
  }
  if (rasterSequence) {
    const bytes = await readStagedDocument(source, stagedSha256, documentLimits.stagedBytes);
    const sequence = readRasterSequence(bytes);
    if (forceRasterPdf) sequence.output = 'pdf';
    return renderRasterStates(sequence, render, deadline ?? AbortSignal.timeout(60_000));
  }
  if (format === 'pdf') {
    return renderPrivacyPages(rendererDirectory, source, sha256, (count, raster, signal, presentation) => {
      if (expectedPages !== undefined && count !== expectedPages) {
        throw pdfError('RENDER_MISMATCH', 'The PDF renderer and source check returned different page counts.');
      }
      return render(count, raster, signal, presentation);
    }, undefined, deadline);
  }
  if (format === 'docx') return renderPrivacyWordPages(rendererDirectory, source, stagedSha256 ?? sha256, render, deadline);
  const office = officeInput(format);
  if (!office && !literalDocumentInput(format)) throw pdfError('REDACTION_RENDER_UNSUPPORTED', 'A complete rendering profile is unavailable.');
  const verifiedDigest = stagedSha256 ?? sha256;
  const bytes = await readStagedDocument(source, verifiedDigest, office ? documentLimits.officeStagedBytes : maxStagedLiteralBytes);
  const intermediate = source + '.pdf';
  try {
    const { sha256: pdfSha256, entry } = office
      ? { sha256: await renderOfficeInContainer(format, bytes, intermediate, runtimeSha256, deadline) }
      : await stageLiteralPdf(bytes, intermediate, verifiedDigest, deadline);
    return await renderPrivacyPages(rendererDirectory, intermediate, pdfSha256, (count, raster, signal, presentation) => {
      if (expectedPages !== undefined && expectedPages !== count) {
        throw pdfError('RENDER_MISMATCH', 'The Office preview did not contain every expected visible slide.');
      }
      return render(count, raster, signal, office ? undefined : presentation);
    }, expectedSheets, deadline, entry);
  } finally { await unlink(intermediate).catch(() => {}); }
}

const semanticOcrProfile = 'visible-rgb-v1/tesseract-7.0.0/tessdata-fast-4.1.0/eng+rus';
const semanticPixelLimits = { ...rasterScanLimits, totalLimit: 256_000_000 };

function semanticOfficeProof(snapshot) {
  return officeInput(snapshot.format) ? {
    stagedSha256: snapshot.stagedSha256 ?? snapshot.sha256, runtimeSha256: officeRuntimeDigest(),
  } : undefined;
}

export async function scanSemanticVisual(rendererDirectory, source, snapshot, runtime, deadline) {
  const office = semanticOfficeProof(snapshot);
  return renderDocumentPages(rendererDirectory, source, { ...snapshot, runtimeSha256: office?.runtimeSha256 }, async (pageCount, raster, signal, presentation) => {
    const pages = [];
    const pixels = new BatchBudget(semanticPixelLimits);
    let textBytes = 0;
    async function scanPage(number, ocr) {
      const page = await raster(number, 'review');
      if (!pixels.charge(page.width * page.height)) {
        throw pdfError('SEMANTIC_SCAN_PIXEL_LIMIT', 'The source exceeds the visible OCR pixel limit.');
      }
      const lines = await ocr.recognize(page.preview);
      const visible = lines.map(line => line.text).join('\n');
      textBytes += Buffer.byteLength(visible) + 1;
      if (textBytes > 256 * 1024) {
        throw pdfError('SEMANTIC_SCAN_TEXT_LIMIT', 'The source exceeds the visible OCR text limit.');
      }
      if (lines.some(line => Buffer.byteLength(line.text) > 2048)) {
        throw pdfError('SEMANTIC_OCR_INCOMPLETE', 'A visible line exceeds the OCR evidence limit.');
      }
      const nativeTextDiffers = await presentation?.nativeTextDiffers?.(number, visible) ?? false;
      return { number, width: page.width, height: page.height, pixelSha256: byteDigest(page.pixels),
        nativeTextDiffers, lines };
    }
    const sessions = Array.from({ length: Math.min(pageCount, 2) }, () => visibleOcrSession(runtime, signal, 25_000));
    try {
      for (let first = 1; first <= pageCount; first += sessions.length) {
        signal.throwIfAborted();
        const batch = await Promise.allSettled(sessions.slice(0, pageCount - first + 1)
          .map((ocr, index) => scanPage(first + index, ocr)));
        for (const result of batch) {
          if (result.status === 'rejected') throw result.reason;
          pages.push(result.value);
        }
      }
    } finally {
      await Promise.all(sessions.map(ocr => ocr.close()));
    }
    signal.throwIfAborted();
    return { profile: semanticOcrProfile, sha256: snapshot.sha256, pageCount, pages, ...(office && { office }) };
  }, deadline);
}

export async function reviewSemanticVisual(rendererDirectory, source, snapshot, number, proof) {
  if (snapshot.sha256 !== proof.sha256) throw pdfError('SOURCE_CHANGED', 'The visible source changed.');
  const office = semanticOfficeProof(snapshot);
  if (office?.stagedSha256 !== proof.office?.stagedSha256 || office?.runtimeSha256 !== proof.office?.runtimeSha256) {
    throw pdfError('SOURCE_CHANGED', 'The verified Office projection or renderer changed.');
  }
  return renderDocumentPages(rendererDirectory, source, { ...snapshot, runtimeSha256: office?.runtimeSha256 }, async (count, raster) => {
    if (count !== proof.pageCount) throw pdfError('SOURCE_CHANGED', 'The visible page count changed.');
    const page = await raster(number, 'rgb');
    const pixelSha256 = byteDigest(page.pixels);
    if (pixelSha256 !== proof.pixelSha256) throw pdfError('SOURCE_CHANGED', 'The visible source page changed.');
    const png = encodeRasterPng(page);
    if (png.length > documentLimits.previewBytes) throw pdfError('LIMIT', 'The visible source preview exceeds the size limit.');
    return { png: png.toString('base64'), pixelSha256, width: page.width, height: page.height };
  });
}

export async function reviewRedactionDocumentPage(rendererDirectory, source, snapshot, page, regions, originalRaster, { signal, inspectPage } = {}) {
  const runtimeSha256 = officeInput(snapshot.format) ? officeRuntimeDigest() : undefined;
  return renderDocumentPages(rendererDirectory, source, { ...snapshot, runtimeSha256 }, async (pageCount, raster, _signal, presentation) => {
    if (!Number.isSafeInteger(page) || page < 1 || page > pageCount) throw pdfError('RENDER_MISMATCH', 'The selected PDF page is unavailable.');
    const { preview, pixels, ...geometry } = await raster(page, 'review', regions);
    if (preview.byteLength > documentLimits.previewBytes) throw pdfError('LIMIT', 'The PDF preview exceeds the size limit.');
    const original = regions.length ? (await raster(page, 'rgb')).pixels : pixels;
    await writeFile(originalRaster, original, { flag: 'wx', mode: 0o600 });
    const inspection = inspectPage && await inspectPage({
      png: Buffer.from(preview), width: geometry.width, height: geometry.height,
      compareNativeText: presentation?.nativeTextDiffers && (text => presentation.nativeTextDiffers(page, text)),
    });
    return {
      png: Buffer.from(preview).toString('base64'),
      animated: presentation?.animated,
      inspection,
      thumbnail: !regions.length && !inspectPage ? {
        source: thumbnailSource(snapshot, runtimeSha256, pageCount),
        png: redactionThumbnail({ ...geometry, pixels: original }),
      } : undefined,
      render: { page, pageCount, sourceSha256: snapshot.sha256, previewSha256: byteDigest(preview),
        pixels: { ...geometry, pixelSha256: byteDigest(pixels) }, runtimeSha256, rasterOutput: presentation?.rasterOutput },
    };
  }, signal);
}

export function renderRedactionThumbnails(rendererDirectory, source, snapshot, expected, pages, deadline) {
  const runtimeSha256 = officeInput(snapshot.format) ? officeRuntimeDigest() : undefined;
  return renderDocumentPages(rendererDirectory, source, { ...snapshot, runtimeSha256 }, async (pageCount, raster, signal) => {
    const identity = thumbnailSource(snapshot, runtimeSha256, pageCount);
    if (expected !== identity || pages.some(page => page > pageCount)) {
      throw pdfError('SOURCE_CHANGED', 'The source preview changed. Reopen this review.');
    }
    const thumbnails = [];
    const pixels = new BatchBudget(rasterScanLimits);
    for (const number of pages) {
      signal.throwIfAborted();
      let page;
      try { page = await raster(number, 'rgb'); }
      catch {
        signal.throwIfAborted();
        return { source: identity, thumbnails, stopped: 'render' };
      }
      if (!pixels.charge(page.width * page.height)) return { source: identity, thumbnails, stopped: 'limit' };
      thumbnails.push({ page: number, png: redactionThumbnail(page) });
    }
    return { source: identity, thumbnails };
  }, deadline);
}

export function searchRedactionDocument(rendererDirectory, source, snapshot, expected, inspectPage, signal, { textSearch, quickQuery, reportProgress }) {
  const runtimeSha256 = officeInput(snapshot.format) ? officeRuntimeDigest() : undefined;
  const stopAfter = Date.now() + 145_000;
  const renderedPdf = snapshot.format === 'pdf' || literalDocumentInput(snapshot.format);
  const quick = renderedPdf && quickQuery !== undefined;
  const format = quick ? 'quick-search' : renderedPdf ? 'search' : 'review';
  const workers = renderedPdf && textSearch ? 2 : 1;
  return renderDocumentPages(rendererDirectory, source, { ...snapshot, runtimeSha256 }, async (pageCount, raster, signal, presentation) => {
    const identity = thumbnailSource(snapshot, runtimeSha256, pageCount);
    if (identity !== expected) throw pdfError('SOURCE_CHANGED', 'The source changed. Reopen its review before searching.');
    const pages = [];
    reportProgress(0, pageCount);
    let nextPage = 1;
    async function searchPage(page, worker) {
      signal.throwIfAborted();
      if (quick) {
        const shouldInspect = await presentation.nativeTextMayMatch(page, quickQuery).catch(() => {
          signal.throwIfAborted();
          return true;
        });
        if (!shouldInspect) return { page, result: null, textLayerOnly: true };
      }
      let rendered;
      try { rendered = await raster(page, format); }
      catch { signal.throwIfAborted(); }
      if (!rendered || rendered.preview.byteLength > documentLimits.previewBytes) {
        return { page, result: null };
      }
      const { preview, pixels, width, height, pixelSha256, previewWidth, previewHeight } = rendered;
      const result = await inspectPage({ png: Buffer.from(preview), width, height, previewWidth, previewHeight,
        compareNativeText: presentation?.nativeTextDiffers && (text => presentation.nativeTextDiffers(page, text)) }, worker);
      return { page, result, pixelSha256: pixelSha256 ?? byteDigest(pixels) };
    }
    const scans = await Promise.allSettled(Array.from({ length: workers }, async (_, worker) => {
      while (nextPage <= pageCount && Date.now() < stopAfter) {
        const page = nextPage++;
        pages.push(await searchPage(page, worker));
        reportProgress(pages.length, pageCount);
      }
    }));
    for (const scan of scans) if (scan.status === 'rejected') throw scan.reason;
    pages.sort((left, right) => left.page - right.page);
    return { source: identity, pageCount, pages, quick };
  }, signal);
}

export function renderRedactionDraftPages(rendererDirectory, source, snapshot, request, deadline) {
  const runtimeSha256 = officeInput(snapshot.format) ? officeRuntimeDigest() : undefined;
  return renderDocumentPages(rendererDirectory, source, { ...snapshot, runtimeSha256 }, async (pageCount, raster, signal, presentation) => {
    const numbers = request.destination.kind === 'all'
      ? Array.from({ length: pageCount }, (_, index) => index + 1)
      : [request.page, ...request.destination.pages];
    if (request.page > pageCount || numbers.length < 2 || numbers.some(number => number > pageCount)) {
      throw pdfError('RENDER_MISMATCH', 'A selected page or frame is unavailable.');
    }
    const pages = [];
    const pixelsBudget = new BatchBudget(rasterScanLimits);
    for (const number of numbers) {
      signal.throwIfAborted();
      const { width, height, widthMpt, heightMpt, pixels } = await raster(number, 'rgb');
      if (!pixelsBudget.charge(width * height)) throw pdfError('LIMIT', 'The selected pages exceed the mask copy pixel limit.');
      pages.push({ page: number, pixels: { width, height, widthMpt, heightMpt, pixelSha256: byteDigest(pixels) } });
    }
    signal.throwIfAborted();
    return { document: { pageCount, sourceSha256: snapshot.sha256, runtimeSha256,
      rasterOutput: presentation?.rasterOutput }, pages };
  }, deadline);
}

export async function rebuildPrivacyRaster(rendererDirectory, source, destination, planFile, limit, { approvedRegions, sourceSha256, format = 'pdf', stagedSha256, expectedPages, expectedSheets, runtimeSha256, rasterSequence, forceRasterPdf, svgViewport, draftPage, preserveAnimation } = {}) {
  const snapshot = { format, sha256: sourceSha256, stagedSha256, expectedPages, expectedSheets, runtimeSha256, rasterSequence, forceRasterPdf, svgViewport };
  return renderDocumentPages(rendererDirectory, source, snapshot, async (count, raster, signal, presentation) => {
    if (approvedRegions && approvedRegions.length !== count) throw pdfError('RENDER_MISMATCH', 'The PDF page count differs from the approved preview.');
    const readPage = async number => {
      if (!draftPage) return raster(number, 'rgb', approvedRegions?.[number - 1]);
      const page = await raster(number, 'rgb');
      const { pixels, width, height, widthMpt, heightMpt } = page;
      const fingerprint = byteDigest(pixels);
      const regions = await draftPage({
        page: number, pageCount: count, sourceSha256, runtimeSha256, rasterOutput: presentation?.rasterOutput,
        previewSha256: fingerprint, pixels: { width, height, widthMpt, heightMpt, pixelSha256: fingerprint },
      }, pixels, signal);
      return maskRasterState(page, regions);
    };
    if (draftPage && preserveAnimation && presentation?.animated) {
      for (let number = 1; number <= count; number++) await readPage(number);
      return;
    }
    const plan = [];
    if (presentation?.rasterOutput === 'png') {
      const page = await readPage(1);
      const { pixels, ...geometry } = page;
      const png = encodeRasterPng(page);
      if (png.byteLength > limit) throw pdfError('LIMIT', 'The PNG exceeds the output size limit.');
      await writeFile(destination, png, { flag: 'wx', mode: 0o600, signal });
      await writeFile(planFile, JSON.stringify([{ ...geometry, pixelSha256: byteDigest(pixels) }]), { flag: 'wx', mode: 0o600, signal });
      return png.byteLength;
    }
    const pages = (async function* () {
      for (let number = 1; number <= count; number++) {
        const { pixels, preview: _preview, ...geometry } = await readPage(number);
        plan.push({ ...geometry, pixelSha256: byteDigest(pixels) });
        yield { ...geometry, pixels };
      }
    })();
    const bytes = await writePrivacyPdf(destination, count, pages, limit, signal);
    signal.throwIfAborted();
    await writeFile(planFile, JSON.stringify(plan), { flag: 'wx', mode: 0o600, signal });
    return bytes;
  }, draftPage ? AbortSignal.timeout(240_000) : undefined);
}

export async function withRedactionDocumentSource(destination, stage, use) {
  try {
    const snapshot = await stage(destination);
    return await use(destination, snapshot);
  } finally { await unlink(destination).catch(() => {}); }
}

export async function convertWorkflowMarkdown(rendererDirectory, source, destination, pageLimit, directory, onProgress) {
  const output = await open(destination, 'wx');
  let written = false;
  let unreadable = 0;
  let ocrUnavailable = false;
  try {
    await convertWorkflowPdf(rendererDirectory, source, 'txt', pageLimit, async (page, count, bytes, rasterize) => {
      let text = Buffer.from(bytes).toString('utf8').replaceAll('\0', '').trim();
      if (!text && !ocrUnavailable) {
        const recognized = await recognizePdfPage(rasterize, directory);
        ocrUnavailable = recognized === null;
        text = recognized ?? '';
      }
      if (text) {
        const markdown = text.replace(/[\\`*_{}\[\]<>|]/g, '\\$&')
          .replace(/^([ \t]*)(?:([-#!+=])|(\d+)([.)]))(?=[ \t]|$)/gm,
            (_match, indent, marker, number, punctuation) => indent + (number ?? '') + '\\' + (marker ?? punctuation))
          .replace(/(?<=[^\n])\n(?=[^\n])/g, '  \n');
        await output.writeFile((written ? '\n' : '') + markdown + '\n');
        written = true;
      } else unreadable++;
      onProgress(page / count);
    });
    if (!written) throw new Error(ocrUnavailable ? 'This PDF has no readable text and Windows OCR is unavailable.'
      : 'No text could be read from this PDF.');
    return unreadable;
  } finally { await output.close(); }
}

export function textPage(text) {
  return '<style>@page{size:A4;margin:17mm}</style><pre>' + escape(text) + '</pre>';
}

function cardText(lines, width, height) {
  const maxChars = Math.max(1, Math.floor((width - 16) / 7.8));
  const display = lines.flatMap(line => {
    const characters = Array.from(line);
    const rows = [];
    for (let i = 0; i < characters.length; i += maxChars) rows.push(characters.slice(i, i + maxChars).join(''));
    return rows.length ? rows : [''];
  }).slice(0, Math.max(0, Math.floor((height - 6) / 18)));
  return display.map((line, index) => '<text x="8" y="' + (17 + index * 18) + '" stroke="none" fill="#161616">' + escape(line) + '</text>').join('');
}

function bezier(points) {
  if (points.length < 3) return points.map((point, i) => (i ? ' L' : 'M') + point.join(' ')).join('');
  let d = 'M' + points[0].join(' ');
  for (let i = 0; i < points.length - 1; i++) {
    const before = points[Math.max(0, i - 1)], from = points[i], to = points[i + 1], after = points[Math.min(points.length - 1, i + 2)];
    d += ' C' + [from.map((n, j) => n + (to[j] - before[j]) / 6), to.map((n, j) => n - (after[j] - from[j]) / 6), to]
      .map(point => point.join(' ')).join(' ');
  }
  return d;
}

export function schemePage({ elements, lines }) {
  const boxes = new Map(elements.map(element => [element.id, element]));
  let left = 0, top = 0, right = 960, bottom = 540;
  if (elements.length) {
    const bounds = elements.map(item => {
      const { x, y } = item.position;
      const a = (item.angle ?? 0) * Math.PI / 180;
      const w = Math.abs(Math.cos(a)) * item.width + Math.abs(Math.sin(a)) * item.height;
      const h = Math.abs(Math.sin(a)) * item.width + Math.abs(Math.cos(a)) * item.height;
      return [x + (item.width - w) / 2, y + (item.height - h) / 2, x + (item.width + w) / 2, y + (item.height + h) / 2];
    });
    left = Math.min(...bounds.map(box => box[0])) - 16;
    top = Math.min(...bounds.map(box => box[1])) - 16;
    right = Math.max(...bounds.map(box => box[2])) + 16;
    bottom = Math.max(...bounds.map(box => box[3])) + 16;
  }
  const links = lines.flatMap(link => {
    const start = boxes.get(link.from), end = boxes.get(link.to);
    if (!start || !end) return [];
    const x1 = start.position.x + start.width, y1 = start.position.y + start.height / 2;
    const x2 = end.position.x, y2 = end.position.y + end.height / 2, center = (x1 + x2) / 2;
    const endPoint = ' L' + x2 + ' ' + y2;
    const d = 'M' + x1 + ' ' + y1 + (link.route === 'straight' ? '' : ' H' + center + ' V' + y2) + endPoint;
    return '<path d="' + d + '" fill="none" />' +
      (link.text ? '<text x="' + center + '" y="' + ((y1 + y2) / 2 - 4) + '" stroke="none" fill="#161616">' + escape(link.text) + '</text>' : '');
  }).join('');
  const drawn = elements.map(item => {
    const { x, y } = item.position;
    const { width: w, height: h } = item;
    const cx = w / 2, cy = h / 2;
    let shape = '';
    switch (item.kind) {
      case 'ellipse': shape = '<ellipse cx="' + cx + '" cy="' + cy + '" rx="' + cx + '" ry="' + cy + '" />'; break;
      case 'diamond': shape = '<path d="M' + cx + ' 0 L' + w + ' ' + cy + ' L' + cx + ' ' + h + ' L0 ' + cy + ' Z" />'; break;
      case 'note': shape = '<path d="M1 0 V' + h + '" fill="none" />'; break;
      case 'text': break;
      case 'arrow': {
        const points = (item.arrow?.points ?? []).map(point => [point.x * w, point.y * h]);
        if (points.length < 2) break;
        const d = item.arrow.kind === 'bezier' ? bezier(points) : points.map((point, i) => (i ? ' L' : 'M') + point.join(' ')).join('');
        shape = '<path d="' + d + '" fill="none" marker-end="url(#arrow)" />';
        break;
      }
      case 'line': shape = '<path d="M0 0 L' + w + ' ' + h + '" fill="none" />'; break;
      default: shape = '<rect width="' + w + '" height="' + h + '" />';
    }
    const labels = item.text.split('\n');
    if (item.kind === 'checklist') for (const task of item.items ?? []) labels.push((task.done ? '☑ ' : '☐ ') + task.label);
    return '<g transform="translate(' + x + ' ' + y + ') rotate(' + (item.angle ?? 0) + ' ' + cx + ' ' + cy + ')">' +
      shape + cardText(labels, w, h) + '</g>';
  }).join('');
  const landscape = right - left >= bottom - top;
  const size = landscape ? 'A3 landscape' : 'A3 portrait';
  const pageWidth = landscape ? 402 : 279, pageHeight = landscape ? 279 : 402;
  return '<style>@page{size:' + size + ';margin:8mm}svg{display:block;width:' + pageWidth + 'mm;height:' + pageHeight + 'mm}</style>' +
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + [left, top, right - left, bottom - top].join(' ') + '">' +
    '<defs><marker id="arrow" orient="auto" markerWidth="7" markerHeight="7" refX="7" refY="3.5"><path d="M0 0 L7 3.5 L0 7 Z" fill="#161616"/></marker></defs>' +
    '<g font-size="13" stroke="#161616" stroke-width="1.3" fill="white">' + links + drawn + '</g></svg>';
}
