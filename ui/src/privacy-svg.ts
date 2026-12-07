import { opaquePageRgb } from './privacy-page-raster';

const svgNamespace = 'http://www.w3.org/2000/svg';
const xlinkNamespace = 'http://www.w3.org/1999/xlink';
const chunkSize = 1024 * 1024;

declare global {
  interface Window { renderPrivacySvg: typeof renderPrivacySvg }
}

async function decode(source: string) {
  const image = new Image();
  image.src = source;
  await image.decode();
  return image;
}

async function validateEmbeddedImages(svg: Element) {
  const sources = new Set<string>();
  for (const node of svg.getElementsByTagNameNS(svgNamespace, 'image')) {
    const source = node.getAttribute('href') ?? node.getAttributeNS(xlinkNamespace, 'href');
    if (!source || !/^data:image\/(png|jpeg);base64,/u.test(source)) throw new Error('Unsupported SVG image source.');
    sources.add(source);
  }
  if (sources.size > 32) throw new Error('Too many embedded images.');
  let pixels = 0;
  for (const source of sources) {
    const image = await decode(source);
    pixels += image.naturalWidth * image.naturalHeight;
    if (!(image.naturalWidth > 0 && image.naturalHeight > 0 && pixels <= 32_000_000)) throw new Error('Embedded image limit reached.');
  }
}

async function renderPrivacySvg(size: number, width: number, height: number) {
  if (![size, width, height].every(value => Number.isSafeInteger(value) && value > 0) || size > 8 * chunkSize
      || Math.max(width, height) > 16_384 || width * height > 16_000_000) throw new Error('SVG rendering limit reached.');
  const bytes = new Uint8Array(size);
  for (let offset = 0; offset < size; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, size);
    const chunk = await window.workflowPdfSource.read(offset, end);
    if (chunk.byteLength !== end - offset) throw new Error('The prepared SVG is incomplete.');
    bytes.set(chunk, offset);
  }
  const document = new DOMParser().parseFromString(new TextDecoder('utf-8', { fatal: true }).decode(bytes), 'image/svg+xml');
  const svg = document.documentElement;
  if (document.doctype || svg.localName !== 'svg' || svg.namespaceURI !== svgNamespace) throw new Error('Invalid SVG.');
  await validateEmbeddedImages(svg);
  svg.setAttribute('width', `${width}px`);
  svg.setAttribute('height', `${height}px`);
  const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(blob);
  // Keep the XML detached and render exclusively through the image decoder.
  const canvas = window.document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const image = await decode(url);
    if (image.naturalWidth !== width || image.naturalHeight !== height) throw new Error('The SVG viewport differs from its reviewed dimensions.');
    const context = canvas.getContext('2d', { alpha: false, colorSpace: 'srgb' });
    if (!context) throw new Error('SVG pixel canvas is unavailable.');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0);
    return (await opaquePageRgb(canvas, undefined, false)).bytes;
  } finally {
    canvas.width = canvas.height = 0;
    URL.revokeObjectURL(url);
  }
}

window.renderPrivacySvg = renderPrivacySvg;
