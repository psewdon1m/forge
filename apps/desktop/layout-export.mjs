import { BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { open, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import pdfLib from 'pdf-lib';
import { artworkBounds, defaultTypography, layoutFontFamily } from './layout-artwork.mjs';
import { layoutEffects } from './layout-effects.mjs';
import { layoutFrames, renderLayout } from './workflow-layout.mjs';

const { PDFDocument } = pdfLib;

export function layoutData(frame) {
  const elements = [];
  function collect(items, parentId, origin, parentHidden, parentLocked) {
    items.forEach(({ children, ...layer }, index) => {
      const position = { x: origin.x + layer.x, y: origin.y + layer.y };
      const hidden = parentHidden || layer.hidden === true;
      const locked = parentLocked || layer.locked === true;
      const typography = layer.kind === 'text' ? {
        ...defaultTypography, ...layer.typography, fontSize: layer.fontSize ?? 32,
        resolvedFamily: layoutFontFamily(layer.typography?.family ?? defaultTypography.family),
      } : undefined;
      elements.push({
        id: layer.id, parentId, index, kind: layer.kind, name: layer.name ?? layer.kind,
        settings: { opacity: 100, rotation: 0, fillEnabled: true, flipX: false, flipY: false, radius: 0, ...layer,
          effects: layoutEffects(layer), ...(typography && { typography }) },
        effectiveHidden: hidden, effectiveLocked: locked,
        boundsInFrame: artworkBounds({ ...layer, ...position }),
      });
      if (children) collect(children, layer.id, position, hidden, locked);
    });
  }
  collect(frame.items, null, { x: 0, y: 0 }, false, false);
  function gap(start, end, otherStart, otherEnd) {
    return Math.max(start, otherStart) - Math.min(end, otherEnd);
  }
  const { items, ...properties } = frame;
  return { version: 1, unit: 'px', frame: { ...properties, x: frame.x ?? 0, y: frame.y ?? 0 }, elements: elements.map(element => {
    const a = element.boundsInFrame;
    const spacingInFrame = { left: a.x, top: a.y, right: frame.width - a.x - a.width, bottom: frame.height - a.y - a.height };
    const spacingToElements = elements.filter(other => other !== element).map(other => {
      const b = other.boundsInFrame;
      const horizontalGap = gap(a.x, a.x + a.width, b.x, b.x + b.width);
      const verticalGap = gap(a.y, a.y + a.height, b.y, b.y + b.height);
      return { id: other.id, offsetX: b.x - a.x, offsetY: b.y - a.y, horizontalGap, verticalGap,
        distance: Math.hypot(Math.max(0, horizontalGap), Math.max(0, verticalGap)),
        overlaps: horizontalGap < 0 && verticalGap < 0 };
    });
    return { ...element, spacingInFrame, spacingToElements };
  }) };
}

async function withExportPage(frame, scratch, run) {
  const file = path.join(scratch, 'layout-' + randomUUID() + '.html');
  const { width, height } = frame;
  const csp = "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:";
  const markup = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">
    <style>@page{size:${width}px ${height}px;margin:0}html,body{margin:0;padding:0}svg{display:block}${frame.css ?? ''}</style></head>
    <body>${frame.svg}</body></html>`;
  await writeFile(file, markup, { flag: 'wx' });
  const window = new BrowserWindow({ show: false, webPreferences: {
    sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false,
    partition: 'forge-layout-export',
  } });
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-frame-navigate', event => event.preventDefault());
  try {
    await window.loadFile(file);
    await contents.executeJavaScript('document.fonts.ready.then(() => true)');
    return await run(contents);
  } finally {
    window.destroy();
    await unlink(file).catch(() => {});
  }
}

export async function printVectorCanvas(frame, scratch) {
  return withExportPage(frame, scratch, contents =>
    contents.printToPDF({ printBackground: true, preferCSSPageSize: true, pageRanges: '1' }));
}

async function rasterFrame(frame, file, scratch, opaque) {
  return withExportPage(frame, scratch, async contents => {
    const count = await contents.executeJavaScript(`(async () => {
      const markup = new XMLSerializer().serializeToString(document.querySelector('body > svg'));
      const url = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml' }));
      try {
        const image = new Image();
        image.src = url;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = ${Math.round(frame.width)};
        canvas.height = ${Math.round(frame.height)};
        const context = canvas.getContext('2d');
        if (${opaque}) {
          context.fillStyle = 'white';
          context.fillRect(0, 0, canvas.width, canvas.height);
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        window.layoutPng = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        return window.layoutPng?.size ?? 0;
      } finally { URL.revokeObjectURL(url); }
    })()`);
    if (!Number.isSafeInteger(count) || count <= 0 || count > 512 * 1024 * 1024) throw new Error('Could not rasterize the Framework frame at full size.');
    const output = await open(file, 'wx');
    try {
      for (let offset = 0; offset < count; offset += 2 * 1024 * 1024) {
        const data = await contents.executeJavaScript(`new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result.split(',')[1]);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(window.layoutPng.slice(${offset}, ${Math.min(count, offset + 2 * 1024 * 1024)}));
        })`);
        await output.writeFile(Buffer.from(data, 'base64'));
      }
    } finally { await output.close(); }
  });
}

export async function rasterizeLayoutArtwork(image, destination, scratch) {
  const png = 'data:image/png;base64,';
  if (image.src.startsWith(png)) {
    await writeFile(destination, Buffer.from(image.src.slice(png.length), 'base64'), { flag: 'wx' });
    return;
  }
  if (!/^data:image\/svg\+xml;base64,[a-zA-Z0-9+/=]+$/.test(image.src)) throw new Error('Could not rasterize the Framework artwork.');
  const scale = Math.min(1, 8192 / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  await rasterFrame({ width, height, svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <image href="${image.src}" width="${width}" height="${height}" preserveAspectRatio="none"/></svg>` },
    destination, scratch, false);
}

const rasterEncoders = {
  jpeg: ['-c:v', 'mjpeg', '-q:v', '1', '-pix_fmt', 'yuvj444p'],
  webp: ['-c:v', 'libwebp', '-pix_fmt', 'bgra', '-lossless', '1', '-compression_level', '6'],
  tiff: ['-c:v', 'tiff', '-compression_algo', 'deflate', '-pix_fmt', 'rgba'],
};

export function layoutArtifactNames(job, frames) {
  const filename = job.pdfName?.trim().replace(/\.pdf$/i, '').trim();
  if (job.kind === 'presentation') {
    if (!filename) throw new Error('Enter a PDF presentation name.');
    return [filename + '.pdf'];
  }
  const extension = job.kind === 'layout-data' ? 'json' : job.format;
  return frames.map(frame => frame.name.trim() + '.' + extension);
}

export async function writeLayoutJob(job, config, frames, names, input, compatibleImage, resultFile, scratch, media) {
  if (job.kind === 'layout-data') {
    const result = [];
    for (const [index, frame] of frames.entries()) {
      const name = names[index];
      const file = await resultFile(name);
      await writeFile(file, JSON.stringify(layoutData(frame), null, 2), { flag: 'wx' });
      result.push({ file, name });
    }
    return result;
  }
  const fullResolution = job.kind !== 'presentation' || job.resolution !== 'screen';
  const renderFrame = async id => (await renderLayout(config, input, compatibleImage, { frameIds: [id], fullResolution }))[0];
  if (job.kind === 'presentation') {
    const pdf = await PDFDocument.create();
    for (const { id } of frames) {
      const page = await PDFDocument.load(await printVectorCanvas(await renderFrame(id), scratch));
      const [copy] = await pdf.copyPages(page, [0]);
      pdf.addPage(copy);
    }
    const [name] = names;
    pdf.setTitle(name.slice(0, -4));
    const file = await resultFile(name);
    await writeFile(file, await pdf.save(), { flag: 'wx' });
    return [{ file, name }];
  }
  const result = [];
  for (const [index, { id }] of frames.entries()) {
    const frame = await renderFrame(id);
    const name = names[index];
    const file = await resultFile(name);
    if (job.format === 'svg') await writeFile(file, frame.svg, { flag: 'wx' });
    else if (job.format === 'pdf') await writeFile(file, await printVectorCanvas(frame, scratch), { flag: 'wx' });
    else if (job.format === 'png') await rasterFrame(frame, file, scratch, false);
    else {
      const png = path.join(scratch, 'layout-' + randomUUID() + '.png');
      await rasterFrame(frame, png, scratch, job.format === 'jpeg');
      await media(['-i', png, '-frames:v', '1', ...rasterEncoders[job.format], file], scratch);
    }
    result.push({ file, name });
  }
  return result;
}

export { layoutFrames };
