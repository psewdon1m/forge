import { detectVisibleFaces, recognizeVisiblePage } from './workflow-ocr.mjs';

function rectangle(box, width, height, padding) {
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isSafeInteger)) return;
  const [x, y, w, h] = box;
  if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > width || y + h > height) return;
  return { x0: Math.max(0, x - padding), y0: Math.max(0, y - padding),
    x1: Math.min(width, x + w + padding), y1: Math.min(height, y + h + padding) };
}

const searchable = text => text.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();

export async function findRedactionMasks({ png, width, height, compareNativeText }, request, { runtime, scratch, signal }) {
  if (request.kind === 'faces') {
    const detected = await detectVisibleFaces(png, scratch, signal);
    const suggestions = [];
    for (const face of detected.boxes) {
      const region = rectangle(face.box, width, height, 4);
      if (region) suggestions.push({ region });
    }
    return { kind: request.kind, status: suggestions.length === detected.boxes.length ? detected.status : 'incomplete', suggestions };
  }

  let lines;
  try {
    lines = await recognizeVisiblePage(png, runtime, signal);
  } catch (error) {
    signal.throwIfAborted();
    return { kind: request.kind, status: error.code === 'SEMANTIC_OCR_UNAVAILABLE' ? 'unavailable' : 'incomplete',
      suggestions: [], ...(compareNativeText && { alternativeText: 'unchecked' }) };
  }
  let status = lines.length ? 'complete' : 'incomplete';
  const query = searchable(request.query);
  const suggestions = [];
  for (const line of lines) {
    const region = rectangle(line.box, width, height, 4);
    if (!region || line.confidence < 70) status = 'incomplete';
    if (region && searchable(line.text).includes(query)) suggestions.push({ region, label: line.text.slice(0, 256) });
  }
  let alternativeText;
  if (compareNativeText) {
    try {
      const visible = lines.map(line => line.text).join('\n');
      alternativeText = await compareNativeText(visible) ? 'different' : 'matches';
    } catch {
      signal.throwIfAborted();
      alternativeText = 'unchecked';
    }
    if (alternativeText !== 'matches') status = 'incomplete';
  }
  return { kind: request.kind, status, suggestions, alternativeText };
}
