import type { RedactionRegion } from './project-api';

export async function canvasBytes(canvas: HTMLCanvasElement, format: 'png' | 'jpeg') {
  const image = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not encode the rendered page.')), 'image/' + format, .95);
  });
  return new Uint8Array(await image.arrayBuffer());
}

export async function opaquePageRgb(canvas: HTMLCanvasElement, regions: RedactionRegion[] | undefined, preview: boolean) {
  const { width, height } = canvas;
  const context = canvas.getContext('2d')!;
  const pixels = context.getImageData(0, 0, width, height);
  const rgba = pixels.data;
  if (regions) {
    if (regions.length > 256 || regions.some(({ x0, y0, x1, y1 }) =>
      ![x0, y0, x1, y1].every(Number.isSafeInteger) || x0 < 0 || y0 < 0 || x0 >= x1 || y0 >= y1 || x1 > width || y1 > height)) {
      throw new Error('The mask is outside the canonical page.');
    }
    const stride = width * 4;
    const sorted = [...regions].sort((a, b) => a.x0 - b.x0);
    for (let row = 0; row < height; row++) {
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
  const bytes = new Uint8Array(width * height * 3);
  for (let source = 0, target = 0; source < rgba.length; source += 4, target += 3) {
    if (rgba[source + 3] !== 255) throw new Error('The rendered page is not opaque.');
    bytes[target] = rgba[source];
    bytes[target + 1] = rgba[source + 1];
    bytes[target + 2] = rgba[source + 2];
  }
  if (!preview) return { bytes };
  context.putImageData(pixels, 0, 0);
  return { bytes, preview: await canvasBytes(canvas, 'png') };
}
