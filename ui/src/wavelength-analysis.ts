import { cie1931Locus } from './cie1931-locus.mjs';
import type { Region, ScopePixels } from './scope-analysis';

export const firstWavelength = 380;
export const wavelengthStep = 5;
export const wavelengthBins = cie1931Locus.length;
export const wavelengthAngleBins = 4096;
export const wavelengthSampleLimit = 65_536;
export const wavelengthClass = { purple: -1, neutral: -2, undefined: -3, refine: -4 } as const;
export type WavelengthOptions = { mode: 'preview' | 'exact'; weighting: 'pixels' | 'luminance';
  neutralDistance: number; minimumLuminance: number; region?: Region };
export const wavelengthDefaults: WavelengthOptions = {
  mode: 'preview', weighting: 'pixels', neutralDistance: .004, minimumLuminance: 0,
};

const fullCircle = 2 * Math.PI;
const whiteX = .3127;
const whiteY = .3290;
export const wavelengthLinear = Float64Array.from({ length: 256 }, (_, value) => {
  const channel = value / 255;
  return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
});

const edges = cie1931Locus.map(([nm, x, y], index) => {
  const [, nextX, nextY] = cie1931Locus[(index + 1) % wavelengthBins];
  return { nm, x: x - whiteX, y: y - whiteY, dx: nextX - x, dy: nextY - y };
});

function angularIndex(x: number, y: number) {
  const angle = Math.atan2(y, x);
  return Math.floor((angle < 0 ? angle + fullCircle : angle) * wavelengthAngleBins / fullCircle) % wavelengthAngleBins;
}

function intersectLocus(x: number, y: number) {
  let boundary = Infinity;
  let nm: number = wavelengthClass.undefined;
  for (const [index, edge] of edges.entries()) {
    const cross = x * edge.dy - y * edge.dx;
    if (Math.abs(cross) < 1e-12) continue;
    const along = (edge.x * y - edge.y * x) / cross;
    const distance = (edge.x * edge.dy - edge.y * edge.dx) / cross;
    if (distance <= 0 || distance >= boundary || along < -1e-10 || along > 1 + 1e-10) continue;
    boundary = distance;
    nm = index === wavelengthBins - 1 ? wavelengthClass.purple : edge.nm + Math.max(0, Math.min(1, along)) * wavelengthStep;
  }
  return nm;
}

function band(nm: number) {
  return nm < 0 ? nm : Math.round((nm - firstWavelength) / wavelengthStep);
}

export const wavelengthByDirection = Int16Array.from({ length: wavelengthAngleBins }, (_, index) => {
  const angle = (index + .5) * fullCircle / wavelengthAngleBins;
  return band(intersectLocus(Math.cos(angle), Math.sin(angle)));
});
// Half-band intersections can fall inside a LUT sector. Refine those sectors against the locus.
for (const edge of edges) {
  wavelengthByDirection[angularIndex(edge.x + edge.dx / 2, edge.y + edge.dy / 2)] = wavelengthClass.refine;
}
for (const index of [0, wavelengthBins - 1]) {
  const { x, y } = edges[index];
  wavelengthByDirection[angularIndex(x, y)] = wavelengthClass.refine;
}

export function wavelengthColor(red: number, green: number, blue: number,
  { neutralDistance, minimumLuminance }: WavelengthOptions = wavelengthDefaults, estimate = false) {
  const r = wavelengthLinear[red], g = wavelengthLinear[green], b = wavelengthLinear[blue];
  const luminance = .2126729 * r + .7151522 * g + .0721750 * b;
  if (luminance <= 0 || luminance < minimumLuminance) return { bin: wavelengthClass.undefined, luminance };
  if (red === green && green === blue) return { bin: wavelengthClass.neutral, luminance };
  const x = .4124564 * r + .3575761 * g + .1804375 * b;
  const z = .0193339 * r + .1191920 * g + .9503041 * b;
  const sum = x + luminance + z;
  const dx = x / sum - whiteX, dy = luminance / sum - whiteY;
  if (dx * dx + dy * dy <= neutralDistance ** 2) return { bin: wavelengthClass.neutral, luminance };
  const lookup = wavelengthByDirection[angularIndex(dx, dy)];
  if (!estimate && lookup !== wavelengthClass.refine) return { bin: lookup, luminance };
  const nm = intersectLocus(dx, dy);
  return { bin: band(nm), luminance, wavelength: nm >= 0 ? nm : undefined };
}

type PixelBounds = { left: number; top: number; width: number; height: number };

function wavelengthArea(pixels: ScopePixels, selection?: Region): PixelBounds {
  const { width, height } = pixels;
  if (!selection) return { left: 0, top: 0, width, height };
  const left = Math.min(width - 1, Math.max(0, Math.floor(selection.x * width)));
  const top = Math.min(height - 1, Math.max(0, Math.floor(selection.y * height)));
  const right = Math.max(left + 1, Math.min(width, Math.ceil((selection.x + selection.width) * width)));
  const bottom = Math.max(top + 1, Math.min(height, Math.ceil((selection.y + selection.height) * height)));
  return { left, top, width: right - left, height: bottom - top };
}

export function visitWavelengthSamples(pixels: ScopePixels, mode: WavelengthOptions['mode'], region: Region | undefined,
  visit: (index: number) => void) {
  const area = wavelengthArea(pixels, region);
  const size = area.width * area.height;
  const total = mode === 'exact' ? size : Math.min(wavelengthSampleLimit, size);
  if (total === size) {
    for (let y = area.top; y < area.top + area.height; y++) {
      const row = y * pixels.width;
      for (let x = area.left; x < area.left + area.width; x++) visit(row + x);
    }
  } else {
    const proportional = Math.round(Math.sqrt(total * area.height / area.width));
    const rows = Math.max(Math.ceil(total / area.width), Math.min(area.height, total, proportional));
    for (let row = 0; row < rows; row++) {
      const columns = Math.floor((row + 1) * total / rows) - Math.floor(row * total / rows);
      const sourceRow = (area.top + Math.floor((row + .5) * area.height / rows)) * pixels.width;
      const phase = row % 2 ? .75 : .25;
      for (let column = 0; column < columns; column++) {
        visit(sourceRow + area.left + Math.floor((column + phase) * area.width / columns));
      }
    }
  }
  return { total, areaPixels: size, outsideRegion: pixels.width * pixels.height - size };
}

export function wavelengthDistribution(pixels: ScopePixels, options: WavelengthOptions = wavelengthDefaults) {
  const counts = new Uint32Array(wavelengthBins);
  const weights = options.weighting === 'luminance' ? new Float64Array(wavelengthBins) : undefined;
  let spectral = 0, neutral = 0, purple = 0, undefinedCount = 0, excluded = 0, weightTotal = 0;
  const { data } = pixels;
  const sample = visitWavelengthSamples(pixels, options.mode, options.region, index => {
    const offset = index * 4;
    if (!data[offset + 3]) { excluded++; return; }
    const { bin, luminance } = wavelengthColor(data[offset], data[offset + 1], data[offset + 2], options);
    if (weights) weightTotal += luminance;
    if (bin === wavelengthClass.neutral) neutral++;
    else if (bin === wavelengthClass.purple) purple++;
    else if (bin === wavelengthClass.undefined) undefinedCount++;
    else {
      counts[bin]++;
      spectral++;
      if (weights) weights[bin] += luminance;
    }
  });
  return { ...sample, counts, weights, spectral, neutral, purple, undefinedCount, excluded, weightTotal };
}

export type WavelengthDistribution = ReturnType<typeof wavelengthDistribution>;

export function smoothWavelengthBands(values: ArrayLike<number>) {
  const smoothed = new Float64Array(values.length);
  for (let index = 0; index < values.length; index++) {
    const share = values[index] / 4;
    smoothed[index] += 2 * share;
    smoothed[Math.max(0, index - 1)] += share;
    smoothed[Math.min(values.length - 1, index + 1)] += share;
  }
  return smoothed;
}
