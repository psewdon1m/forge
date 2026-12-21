import { nativeImage } from 'electron';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { videoFormats } from './asset-formats.mjs';
import { layoutMediaFormats } from './layout-media-source.mjs';
import { runWorkflowMedia } from './media-decoder.mjs';
import { layoutRasterArguments } from './workflow-layout.mjs';
import { convertWorkflowPdf } from './workflow-pdf.mjs';

export * from './layout-media-source.mjs';

function svgDimensions(bytes) {
  const tag = /<svg\b[^>]*>/i.exec(bytes.toString('utf8'))?.[0] ?? '';
  const attrs = Object.fromEntries([...tag.matchAll(/\s([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)]
    .map(match => [match[1], match[3] ?? match[4]]));
  const positive = value => Number.isFinite(value) && value > 0 ? value : 0;
  const number = value => /^(?:\d+\.?\d*|\.\d+)(?:px)?$/i.test(value?.trim() ?? '') ? positive(parseFloat(value)) : 0;
  const [, , vw, vh] = (attrs.viewBox ?? '').trim().split(/[\s,]+/).map(Number);
  const width = number(attrs.width), height = number(attrs.height);
  const ratio = positive(vw) && positive(vh) ? positive(vw / vh) : 0;
  return { width: width || positive(height * ratio) || positive(vw) || 300,
    height: height || positive(width / ratio) || positive(vh) || 150 };
}

export async function layoutImage({ file, format }, scratch, rendererDirectory, fullResolution = false) {
  if (!layoutMediaFormats.includes(format)) throw new Error('Choose a Framework image or video.');
  if (format === 'svg' || format === 'svgz') {
    const stored = await readFile(file);
    const bytes = format === 'svgz' ? gunzipSync(stored, { maxOutputLength: 64 * 1024 * 1024 }) : stored;
    return { src: 'data:image/svg+xml;base64,' + bytes.toString('base64'), ...svgDimensions(bytes) };
  }
  let raster = file;
  if (format !== 'jpeg' && format !== 'png') {
    raster = path.join(scratch, 'layout-raster.png');
    if (format === 'pdf' || format === 'ai') {
      await convertWorkflowPdf(rendererDirectory, file, 'png', 1,
        (_page, _total, bytes) => writeFile(raster, bytes, { flag: 'wx' }), { prefix: true });
    } else if (format === 'eps') {
      const gs = process.env.FORGE_VECTOR_GHOSTSCRIPT || (process.platform === 'win32' ? 'gswin64c' : 'gs');
      await promisify(execFile)(gs, ['-q', '-dSAFER', '-dBATCH', '-dNOPAUSE', '-dEPSCrop', '-dFirstPage=1', '-dLastPage=1',
        '-sDEVICE=pngalpha', fullResolution ? '-r300' : '-r144', '-sOutputFile=' + raster, '-f', file],
      { cwd: scratch, timeout: 20000, windowsHide: true }).catch(error => {
        if (error.code === 'ENOENT') throw new Error('Ghostscript is required to render this EPS.');
        throw error;
      });
    } else {
      await runWorkflowMedia(layoutRasterArguments(file, raster, videoFormats.includes(format), fullResolution), scratch);
    }
  }
  const image = nativeImage.createFromPath(raster);
  if (image.isEmpty()) throw new Error('Could not decode the artwork.');
  const dimensions = image.getSize();
  const scale = fullResolution ? 1 : Math.min(1, 2048 / Math.max(dimensions.width, dimensions.height));
  const bitmap = scale < 1 ? image.resize({ width: Math.max(1, Math.round(dimensions.width * scale)),
    height: Math.max(1, Math.round(dimensions.height * scale)) }) : image;
  return { src: bitmap.toDataURL(), ...bitmap.getSize() };
}
