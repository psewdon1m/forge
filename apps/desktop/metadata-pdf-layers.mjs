import { withDocumentRenderer } from './document-renderer.mjs';
import { recognizePdfPage } from './workflow-ocr.mjs';

const pageLimit = 8;
const regionLimit = 32;
const imageBudget = 2 * 1024 * 1024;
const catalogAttachmentLimit = 64;
const fieldLabel = /^([\p{L}\p{M}][\p{L}\p{M}\s()._-]{1,62})\s*[:;>|]\s*\S/u;

export function validLayerPage(page) {
  return Number.isSafeInteger(page) && page >= 1 && page <= pageLimit;
}

export async function reviewPdfLayerPage(rendererDirectory, source, page, sourceSha256) {
  return withDocumentRenderer(rendererDirectory, 'workflow-pdf.html', source, async ({ size, evaluate }) => {
    const opened = await evaluate(`window.workflowPdf.open(${size})`);
    if ('error' in opened || page > opened.value) return;
    const review = await evaluate(`window.workflowPdf.layers(${page}, 0, true)`);
    const pair = review.value;
    if (!pair || ![pair.before, pair.after].every(src => typeof src === 'string' &&
      src.startsWith('data:image/jpeg;base64,') && src.length <= imageBudget)) return;
    return pair;
  }, { label: 'PDF layer page comparison', timeout: 15_000, temporarySourceSha256: sourceSha256 });
}

function matchedLine(lines, [left, top, right, bottom]) {
  let best, overlap = 0;
  for (const { box, text } of lines) {
    const [x, y, width, height] = box;
    const area = Math.max(0, Math.min(right, x + width) - Math.max(left, x)) *
      Math.max(0, Math.min(bottom, y + height) - Math.max(top, y));
    if (area > overlap) { overlap = area; best = text.trim().slice(0, 280); }
  }
  return best;
}

export async function inspectPdfLayers(rendererDirectory, source, directory, ocrRuntime,
  { signal, sourceSha256, compareCatalogAttachments = false } = {}) {
  return withDocumentRenderer(rendererDirectory, 'workflow-pdf.html', source, async ({ size, evaluate }) => {
    async function invoke(method, args) {
      const result = await evaluate(`window.workflowPdf.${method}(...${JSON.stringify(args)})`);
      if ('error' in result) throw new Error(result.error);
      return result.value;
    }
    const pages = await invoke('open', [size]);
    const catalogAttachments = compareCatalogAttachments ? await invoke('catalogAttachmentCount', []).catch(() => undefined) : undefined;
    const visibleBoxes = await invoke('views', []).catch(() => []);
    signal?.throwIfAborted();
    const result = { pages, scannedPages: 0, rasterOnlyPages: 0, comparablePages: 0, partial: pages > pageLimit, regions: [], changedPages: [] };
    const images = [];
    let budget = imageBudget;
    for (let page = 1; page <= Math.min(pages, pageLimit); page++) {
      let compared;
      try { compared = await invoke('layers', [page, regionLimit - result.regions.length]); }
      catch {
        signal?.throwIfAborted();
        result.partial = true;
        break;
      }
      result.scannedPages++;
      if (!compared) continue;
      if (compared.rasterOnly) { result.rasterOnlyPages++; continue; }
      result.comparablePages++;
      if (!compared.total) continue;
      result.changedPages.push(page);
      if (compared.crops.length < compared.total) result.partial = true;
      if (!compared.crops.length) continue;
      const ocr = async png => {
        const output = await recognizePdfPage(() => Buffer.from(png.slice('data:image/png;base64,'.length), 'base64'), directory,
          { structured: true, runtime: ocrRuntime, signal }).catch(() => null);
        signal?.throwIfAborted();
        return output?.ocrStatus === 'complete' ? output.lines : [];
      };
      const beforeLines = await ocr(compared.before);
      const afterLines = await ocr(compared.after);
      for (const { box, before, after } of compared.crops) {
        if (before.length + after.length > budget) { result.partial = true; continue; }
        budget -= before.length + after.length;
        const beforeText = matchedLine(beforeLines, box);
        const afterText = matchedLine(afterLines, box);
        const label = [beforeText, afterText].map(text => text?.match(fieldLabel)?.[1].trim()).find(Boolean);
        result.regions.push({ page, box: box.map((value, index) => value / (index % 2 ? compared.height : compared.width)),
          beforeText, afterText, label });
        images.push({ before, after });
      }
    }
    return { layers: result, images, visibleBoxes, catalogAttachments };
  }, { label: 'PDF layer comparison', timeout: 15_000, signal, temporarySourceSha256: sourceSha256 });
}

export function comparePdfParsers(report, comparison) {
  comparePdfCatalogAttachments(report, comparison?.catalogAttachments);
  const tree = report.pdfPageTree;
  const verdict = (status, detail) => report.checks.push({ name: 'PDF parser agreement', status, detail });
  if (!tree || tree.coverage !== 'complete') {
    const status = ['limit', 'unsupported', 'unavailable'].includes(tree?.coverage) ? tree.coverage : 'partial';
    verdict(status, 'The structure reader could not establish a complete page tree.');
    return;
  }
  if (!Number.isSafeInteger(comparison?.layers?.pages) || comparison.layers.pages < 1) {
    verdict('unavailable', 'PDF.js could not supply a page count for the comparison.');
    return;
  }
  const finding = (title, evidence) => report.findings.push({
    code: 'parserDisagreement', title, confidence: 'observed',
    source: 'PDF page tree and PDF.js', evidence,
  });
  const renderedPages = comparison.layers.pages;
  if (tree.pages !== renderedPages) {
    finding('PDF parsers report different page counts', { metric: 'pageCount',
      pageTreeCount: tree.pages, pdfJsCount: renderedPages });
    verdict('partial', 'Compared page counts. Page geometry comparison requires matching page counts.');
    return;
  }
  let checked = 0;
  const boxes = [];
  for (const [index, structure] of tree.visibleBoxes.entries()) {
    const rendering = comparison.visibleBoxes?.[index];
    if (!structure || !rendering) continue;
    checked++;
    if (structure.some((value, axis) => Math.abs(value - rendering[axis]) > Math.max(0.001, Math.abs(value) * 1e-7))) {
      boxes.push({ page: index + 1, pageTreeBox: structure, pdfJsBox: rendering });
    }
  }
  if (boxes.length) finding('PDF parsers report different visible page bounds', { metric: 'visiblePageBounds', pages: boxes });
  verdict(checked === tree.pages ? 'complete' : 'partial', checked === tree.pages
    ? 'Compared the independently read page count and every visible page box.'
    : 'Compared the page count and the readable page boxes within the page budget.');
}

function comparePdfCatalogAttachments(report, pdfJsEntries) {
  const catalog = report.pdfCatalogAttachments;
  const check = (status, detail) => report.checks.push({ name: 'PDF catalog attachment agreement', status, detail });
  if (catalog?.coverage !== 'complete') {
    const status = ['limit', 'unsupported', 'unavailable'].includes(catalog?.coverage) ? catalog.coverage : 'partial';
    check(status, 'The structure reader could not establish a complete EmbeddedFiles name tree.');
    return;
  }
  if (!Number.isSafeInteger(pdfJsEntries) || pdfJsEntries < 0) {
    check('unavailable', 'PDF.js could not count the attachments it exposes from the catalog.');
    return;
  }
  if (pdfJsEntries > catalogAttachmentLimit) {
    check('limit', 'The PDF.js catalog exceeded the attachment comparison budget.');
    return;
  }
  if (catalog.entries !== pdfJsEntries) {
    report.findings.push({
      code: 'parserDisagreement', title: 'PDF readers expose different counts for catalog attachments', confidence: 'observed',
      source: 'PDF catalog EmbeddedFiles tree and PDF.js catalog attachment map',
      evidence: { metric: 'catalogAttachmentCount', catalogEntries: catalog.entries, pdfJsEntries },
    });
    check('complete', 'The counts of encoded catalog keys and names exposed by PDF.js differ.');
  } else {
    check('complete', 'Compared catalog attachment counts. Associated files and residual objects are outside this check.');
  }
}
