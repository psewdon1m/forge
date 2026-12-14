import type { PlotScopeKind } from './data-links';

export type MeasureKind = PlotScopeKind | 'ycbcr';
export type ScopePixels = Pick<ImageData, 'width' | 'height' | 'data'>;
export type Region = { x: number; y: number; width: number; height: number };
export type PixelRegion = { left: number; top: number; right: number; bottom: number };
export type Density = { columns: number; rows: number; counts: Uint32Array; channel?: number };
export type Histogram = { counts: Uint32Array[]; peak: number; total: number };
export type ScopeAnalysis = { histogram: Histogram } | { density: Density[] };

export const codeLevels = 256;
export const signalLevels = 513;
export const vectorSize = 641;
export const maxColumns = 640;
export const measurementKinds = ['histogram', 'vectorscope', 'waveform', 'rgbParade', 'ycbcr'] as const;
const rgbCodes = 3 * codeLevels;
const vectorCells = vectorSize * vectorSize;
const lumaScale = 10_000;
const cbDenominator = 255 * 18556;
const crDenominator = 255 * 15748;

export function signalLuma(r: number, g: number, b: number) {
  return 2126 * r + 7152 * g + 722 * b;
}

export function chroma(r: number, g: number, b: number) {
  const y = signalLuma(r, g, b) / lumaScale;
  return { cb: (b - y) / 1.8556, cr: (r - y) / 1.5748 };
}

export function pixelRegion({ width, height }: Pick<ScopePixels, 'width' | 'height'>, region?: Region): PixelRegion {
  if (!region) return { left: 0, top: 0, right: width, bottom: height };
  const left = Math.min(width - 1, Math.max(0, Math.floor(region.x * width)));
  const top = Math.min(height - 1, Math.max(0, Math.floor(region.y * height)));
  return {
    left, top,
    right: Math.max(left + 1, Math.min(width, Math.ceil((region.x + region.width) * width))),
    bottom: Math.max(top + 1, Math.min(height, Math.ceil((region.y + region.height) * height))),
  };
}

export function scopeLayout(width: number, requested: Set<MeasureKind>) {
  const columns = Math.min(width, maxColumns);
  const field = columns * signalLevels;
  const vector = rgbCodes;
  const waveform = vector + vectorCells;
  const parade = waveform + field;
  const ycbcr = parade + 3 * field;
  const size = requested.has('ycbcr') ? ycbcr + 3 * field
    : requested.has('rgbParade') ? ycbcr
      : requested.has('waveform') ? parade : requested.has('vectorscope') ? waveform : vector;
  return { columns, field, vector, waveform, parade, ycbcr, size };
}

function rounded(numerator: number, denominator: number) {
  return Math.floor((numerator + Math.floor(denominator / 2)) / denominator);
}

function signedOffset(numerator: number, denominator: number, max: number) {
  return Math.sign(numerator) * rounded(Math.abs(numerator) * max, denominator);
}

export function accumulateScopes(pixels: ScopePixels, requested: Set<MeasureKind>, region: PixelRegion) {
  const { width, data } = pixels;
  const { columns, field, vector, waveform, parade, ycbcr, size } = scopeLayout(width, requested);
  const counts = new Uint32Array(size);
  const histogram = requested.has('histogram');
  const vectorscope = requested.has('vectorscope');
  const wave = requested.has('waveform');
  const rgb = requested.has('rgbParade');
  const ycc = requested.has('ycbcr');
  const pitch = Math.max(1, width - 1);
  const range = signalLevels - 1;
  const vectorMiddle = (vectorSize - 1) / 2;
  const signalMiddle = range / 2;
  const spatial = wave || rgb || ycc;
  for (let row = region.top; row < region.bottom; row++) {
    let i = (row * width + region.left) * 4;
    for (let col = region.left; col < region.right; col++, i += 4) {
      if (!data[i + 3]) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (histogram) {
        counts[r]++;
        counts[256 + g]++;
        counts[512 + b]++;
      }
      const y = vectorscope || wave || ycc ? signalLuma(r, g, b) : 0;
      const cb = lumaScale * b - y, cr = lumaScale * r - y;
      if (vectorscope) {
        const x = vectorMiddle + signedOffset(cb, cbDenominator, vectorSize - 1);
        const v = vectorMiddle - signedOffset(cr, crDenominator, vectorSize - 1);
        counts[vector + v * vectorSize + x]++;
      }
      if (!spatial) continue;
      const x = rounded(col * (columns - 1), pitch);
      const yRow = range - rounded(y * range, 255 * lumaScale);
      if (wave) counts[waveform + yRow * columns + x]++;
      if (rgb) {
        counts[parade + (range - rounded(r * range, 255)) * columns + x]++;
        counts[parade + field + (range - rounded(g * range, 255)) * columns + x]++;
        counts[parade + 2 * field + (range - rounded(b * range, 255)) * columns + x]++;
      }
      if (ycc) {
        counts[ycbcr + yRow * columns + x]++;
        counts[ycbcr + field + (signalMiddle - signedOffset(cb, cbDenominator, range)) * columns + x]++;
        counts[ycbcr + 2 * field + (signalMiddle - signedOffset(cr, crDenominator, range)) * columns + x]++;
      }
    }
  }
  return counts;
}

export function unpackScopes(bins: Uint32Array, width: number, requested: Set<MeasureKind>) {
  const { columns, field, vector, waveform, parade, ycbcr } = scopeLayout(width, requested);
  const results = new Map<MeasureKind, ScopeAnalysis>();
  if (requested.has('histogram')) {
    const counts = [0, 256, 512].map(start => bins.subarray(start, start + codeLevels));
    results.set('histogram', { histogram: {
      counts, peak: Math.max(1, ...bins.subarray(0, rgbCodes)), total: counts[0].reduce((a, b) => a + b, 0),
    } });
  }
  if (requested.has('vectorscope')) results.set('vectorscope', { density: [
    { columns: vectorSize, rows: vectorSize, counts: bins.subarray(vector, waveform) },
  ] });
  if (requested.has('waveform')) results.set('waveform', { density: [
    { columns, rows: signalLevels, counts: bins.subarray(waveform, parade) },
  ] });
  for (const [kind, start] of [['rgbParade', parade], ['ycbcr', ycbcr]] as const) {
    if (!requested.has(kind)) continue;
    results.set(kind, { density: [0, 1, 2].map(channel => ({
      columns, rows: signalLevels, channel,
      counts: bins.subarray(start + channel * field, start + (channel + 1) * field),
    })) });
  }
  return results;
}
