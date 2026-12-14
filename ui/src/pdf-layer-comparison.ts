import { AnnotationMode, OPS, type PDFPageProxy } from 'pdfjs-dist';

type Box = [number, number, number, number];

function rasterAnchor(operators: Awaited<ReturnType<PDFPageProxy['getOperatorList']>>, viewport: ReturnType<PDFPageProxy['getViewport']>) {
  let matrix = new DOMMatrix(viewport.transform);
  const stack: DOMMatrix[] = [];
  for (const [index, op] of operators.fnArray.entries()) {
    const args = operators.argsArray[index];
    if (op === OPS.save || op === OPS.paintFormXObjectBegin) stack.push(matrix);
    if (op === OPS.restore || op === OPS.paintFormXObjectEnd) matrix = stack.pop() ?? matrix;
    const transform = op === OPS.transform ? args : op === OPS.paintFormXObjectBegin ? args?.[0] : null;
    if (transform?.length === 6) matrix = matrix.multiply(new DOMMatrix(transform));
    if (op !== OPS.paintImageXObject && op !== OPS.paintInlineImageXObject) continue;
    const corners = [new DOMPoint(0, 0), new DOMPoint(0, 1), new DOMPoint(1, 0), new DOMPoint(1, 1)]
      .map(point => matrix.transformPoint(point));
    const left = Math.max(0, Math.ceil(Math.min(...corners.map(point => point.x))));
    const top = Math.max(0, Math.ceil(Math.min(...corners.map(point => point.y))));
    const right = Math.min(Math.floor(viewport.width), Math.floor(Math.max(...corners.map(point => point.x))));
    const bottom = Math.min(Math.floor(viewport.height), Math.floor(Math.max(...corners.map(point => point.y))));
    if ([left, top, right, bottom].every(Number.isFinite) && right > left && bottom > top &&
      (right - left) * (bottom - top) >= .6 * viewport.width * viewport.height) {
      return { index, bounds: [left, top, right, bottom] as Box };
    }
  }
}

function baselineOperations(operators: number[], anchor: number) {
  const closers = new Map([[OPS.save, OPS.restore], [OPS.paintFormXObjectBegin, OPS.paintFormXObjectEnd],
    [OPS.beginGroup, OPS.endGroup], [OPS.beginMarkedContent, OPS.endMarkedContent], [OPS.beginMarkedContentProps, OPS.endMarkedContent]]);
  const stack: { end: number; index: number }[] = [];
  const kept = new Set<number>();
  for (const [index, operation] of operators.entries()) {
    const end = closers.get(operation);
    if (end !== undefined) stack.push({ end, index });
    else if (stack.at(-1)?.end === operation) {
      const open = stack.pop()!;
      if (open.index <= anchor) kept.add(index);
    }
  }
  return (index: number) => index <= anchor || kept.has(index);
}

function regions(before: ImageData, after: ImageData, [left, top, right, bottom]: Box, scale: number) {
  const mask = new Uint8Array(before.width * before.height);
  const bands: { from: number; to: number }[] = [];
  const verticalGap = Math.max(3, Math.round(scale * 2));
  const horizontalGap = Math.max(14, Math.round(scale * 12));
  for (let y = top; y < bottom; y++) {
    let count = 0;
    for (let x = left; x < right; x++) {
      const offset = (y * before.width + x) * 4;
      for (let channel = offset; channel < offset + 3; channel++) {
        if (Math.abs(before.data[channel] - after.data[channel]) >= 42) {
          mask[y * before.width + x] = 1;
          count++;
          break;
        }
      }
    }
    if (count < 2) continue;
    const recent = bands.at(-1);
    if (recent && y - recent.to <= verticalGap) recent.to = y;
    else bands.push({ from: y, to: y });
  }
  const boxes: Box[] = [];
  for (const { from, to } of bands) {
    let start = -1, last = -1, hits = 0;
    function finish() {
      if (hits >= Math.max(9, scale ** 2 * 4)) boxes.push([start, from, last + 1, to + 1]);
      hits = 0;
    }
    for (let x = left; x < right; x++) {
      let column = 0;
      for (let y = from; y <= to; y++) column += mask[y * before.width + x];
      if (!column) continue;
      if (start < 0 || x - last > horizontalGap) { finish(); start = x; }
      last = x;
      hits += column;
    }
    finish();
  }
  return boxes;
}

function crop(canvas: HTMLCanvasElement, [left, top, right, bottom]: Box, scale: number) {
  const x = Math.max(0, left - Math.ceil(scale * 62)), y = Math.max(0, top - Math.ceil(scale * 4));
  const width = Math.min(canvas.width, right + Math.ceil(scale * 62)) - x;
  const height = Math.min(canvas.height, bottom + Math.ceil(scale * 4)) - y;
  const fragment = document.createElement('canvas');
  const fit = Math.min(1, 880 / width, 320 / height);
  fragment.width = Math.max(1, Math.round(width * fit));
  fragment.height = Math.max(1, Math.round(height * fit));
  fragment.getContext('2d')!.drawImage(canvas, x, y, width, height, 0, 0, fragment.width, fragment.height);
  return fragment.toDataURL('image/jpeg', .94);
}

export async function comparePdfLayers(page: PDFPageProxy, limit: number, fullPage = false) {
  const natural = page.getViewport({ scale: 1 });
  const scale = Math.min(200 / 72, 2100 / Math.max(natural.width, natural.height));
  if (!(scale > 0 && Number.isFinite(scale))) throw new Error('The PDF page has invalid dimensions.');
  const options = { annotationMode: AnnotationMode.ENABLE };
  const viewport = page.getViewport({ scale });
  const operators = await page.getOperatorList(options);
  const anchor = rasterAnchor(operators, viewport);
  if (!anchor) return null;
  if (operators.fnArray.every((operation, index) => index === anchor.index || operation === OPS.dependency ||
    operation === OPS.save || operation === OPS.restore || operation === OPS.transform)) return { rasterOnly: true } as const;
  const render = async (operationsFilter?: (index: number) => boolean) => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const task = page.render({ ...options, canvas, viewport, background: '#fff', operationsFilter,
      recordImages: Boolean(operationsFilter) });
    await task.promise;
    return { canvas, images: task.imageCoordinates };
  };
  const baseline = await render(baselineOperations(operators.fnArray, anchor.index));
  const { canvas: before } = baseline;
  // Reject an invisible or heavily clipped image even if its transform covers the page.
  const coordinates = baseline.images?.slice(-6);
  if (coordinates?.length !== 6) return null;
  const [x0, y0, x1, y1, x2, y2] = coordinates;
  if (Math.abs((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)) < .55) return null;
  const { canvas: after } = await render();
  if (fullPage) return { before: before.toDataURL('image/jpeg', .94), after: after.toDataURL('image/jpeg', .94) };
  const pixels = (canvas: HTMLCanvasElement) => canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
  const differences = regions(pixels(before), pixels(after), anchor.bounds, scale);
  return {
    width: before.width, height: before.height, total: differences.length,
    crops: differences.slice(0, limit).map(box => ({ box, before: crop(before, box, scale), after: crop(after, box, scale) })),
    ...(differences.length && limit > 0 ? { before: before.toDataURL(), after: after.toDataURL() } : {}),
  };
}
