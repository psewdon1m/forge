import { withDocumentRenderer } from './document-renderer.mjs';
import { recognizePdfPage } from './workflow-ocr.mjs';

const pageLimit = 8;
const regionLimit = 32;
const imageBudget = 2 * 1024 * 1024;
const fieldLabel = /^([\p{L}\p{M}][\p{L}\p{M}\s()._-]{1,62})\s*[:;>|]\s*\S/u;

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

export async function inspectPdfLayers(rendererDirectory, source, directory, ocrRuntime, { signal } = {}) {
  return withDocumentRenderer(rendererDirectory, 'workflow-pdf.html', source, async ({ size, evaluate }) => {
    async function invoke(method, args) {
      const result = await evaluate(`window.workflowPdf.${method}(...${JSON.stringify(args)})`);
      if ('error' in result) throw new Error(result.error);
      return result.value;
    }
    const pages = await invoke('open', [size]);
    const result = { pages, scannedPages: 0, rasterOnlyPages: 0, comparablePages: 0, partial: pages > pageLimit, regions: [] };
    const images = [];
    let budget = imageBudget;
    for (let page = 1; page <= Math.min(pages, pageLimit); page++) {
      const compared = await invoke('layers', [page, regionLimit - result.regions.length]);
      result.scannedPages++;
      if (!compared) continue;
      if (compared.rasterOnly) { result.rasterOnlyPages++; continue; }
      result.comparablePages++;
      if (!compared.total) continue;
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
    return { layers: result, images };
  }, { label: 'PDF layer comparison', timeout: 15_000, signal });
}
