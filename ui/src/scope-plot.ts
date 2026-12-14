import type { PlotScopeKind } from './data-links';
import { chroma, codeLevels, vectorSize, type Density, type Histogram, type Region, type ScopeAnalysis } from './scope-analysis';

const rgb = ['R', 'G', 'B'];
const ycc = ['Y′', 'Cb', 'Cr'];
const colors = ['#ff726c', '#81e6a9', '#7ba6ff'];
const yccColors = ['#d5e7f5', '#7ba6ff', '#ff726c'];
const neutral = '#d5e7f5';
const backdrop = '#161616';
const number = new Intl.NumberFormat();
const compactNumber = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

export type HistogramScale = 'linear' | 'sqrt' | 'log' | 'normalized';
export type SignalRange = 'full' | 'video';
export type ParadeMode = 'parade' | 'overlay' | 'ycbcr';
export type ScopeSettings = {
  histogramScale: HistogramScale; signalRange: SignalRange; paradeMode: ParadeMode;
  intensity: number; skinLine: boolean; region?: Region;
};
export const defaultScopeSettings: ScopeSettings = {
  histogramScale: 'sqrt', signalRange: 'full', paradeMode: 'parade', intensity: 1, skinLine: false,
};
export type LevelSelection = [number, number];
export type Plot = { x: number; y: number; width: number; height: number };

function bin(position: number, size: number) {
  return Math.min(size - 1, Math.max(0, Math.round(position * (size - 1))));
}

export function scopePlot(kind: PlotScopeKind, width: number, height: number): Plot {
  if (kind === 'vectorscope') {
    const margin = height < 200 ? 20 : 64;
    const size = Math.max(1, Math.min(width, height) - margin);
    return { x: (width - size) / 2, y: (height - size) / 2, width: size, height: size };
  }
  const left = width < 340 ? 30 : kind === 'histogram' ? 62 : 51;
  const right = width < 340 ? 11 : kind === 'rgbParade' ? 45 : 29;
  const top = height < 170 ? 15 : 27;
  const bottom = height < 170 ? 19 : 32;
  return { x: left, y: top, width: Math.max(1, width - left - right), height: Math.max(1, height - top - bottom) };
}

export function histogramHeight(count: number, peak: number, scale: HistogramScale) {
  switch (scale) {
    case 'sqrt': return Math.sqrt(count / peak);
    case 'log': return Math.log1p(count) / Math.log1p(peak);
    default: return count / peak;
  }
}

export function histogramCount(height: number, peak: number, scale: HistogramScale) {
  switch (scale) {
    case 'sqrt': return peak * height ** 2;
    case 'log': return Math.expm1(height * Math.log1p(peak));
    default: return peak * height;
  }
}

export function histogramRangeCounts(histogram: Histogram, [start, end]: LevelSelection) {
  return histogram.counts.map(values => {
    let count = 0;
    for (let i = Math.min(start, end); i <= Math.max(start, end); i++) count += values[i];
    return count;
  });
}

function histogramLabel(count: number, total: number, scale: HistogramScale, compact: boolean) {
  return scale === 'normalized' ? (total ? count * 100 / total : 0).toFixed(compact ? 1 : 2) + '%'
    : (compact ? compactNumber : number).format(Math.round(count));
}

export function signalIRE(code: number, range: SignalRange) {
  return range === 'video' ? (code * 255 - 16) * 100 / 219 : code * 100;
}

function signalCode(ire: number, range: SignalRange) {
  return range === 'video' ? (ire * 219 / 100 + 16) / 255 : ire / 100;
}

const targets: [string, number, number, number][] = [
  ['R', .75, 0, 0], ['G', 0, .75, 0], ['B', 0, 0, .75],
  ['Y', .75, .75, 0], ['C', 0, .75, .75], ['M', .75, 0, .75],
];

function drawVectorGrid(ctx: CanvasRenderingContext2D, { x, y, width, height }: Plot, compact: boolean, skinLine: boolean) {
  const cx = x + width / 2, cy = y + height / 2;
  ctx.beginPath();
  for (const value of [.125, .25, .375, .5]) {
    const radius = value * width;
    ctx.moveTo(cx + radius, cy);
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  }
  ctx.moveTo(x, cy); ctx.lineTo(x + width, cy);
  ctx.moveTo(cx, y); ctx.lineTo(cx, y + height);
  ctx.stroke();
  if (skinLine) {
    const angle = 123 * Math.PI / 180;
    ctx.save();
    ctx.strokeStyle = '#d4a580';
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(angle) * width / 2, cy - Math.sin(angle) * height / 2);
    ctx.stroke();
    ctx.restore();
  }
  const half = compact ? 3 : 6;
  for (const [label, r, g, b] of targets) {
    const { cb, cr } = chroma(r, g, b);
    const tx = cx + cb * width, ty = cy - cr * height;
    ctx.strokeRect(tx - half, ty - half, half * 2, half * 2);
    ctx.fillText(label, tx + half + 3, ty);
  }
  if (compact) return;
  ctx.fillText('+Cb', x + width + 5, cy);
  ctx.textAlign = 'right';
  ctx.fillText('−Cb', x - 5, cy);
  ctx.textAlign = 'center';
  ctx.fillText('+Cr', cx, y - 13);
  ctx.fillText('−Cr', cx, y + height + 13);
  ctx.textAlign = 'left';
  ctx.fillText('75% targets', x, y + 2);
  for (const value of [.125, .25, .375, .5]) {
    const radius = value * width;
    const lx = cx + radius * .707, ly = cy + radius * .707;
    const label = value.toFixed(3);
    ctx.save();
    ctx.lineWidth = 3;
    ctx.strokeStyle = backdrop;
    ctx.strokeText(label, lx + 3, ly + 5);
    ctx.fillText(label, lx + 3, ly + 5);
    ctx.restore();
  }
}

function drawGrid(ctx: CanvasRenderingContext2D, kind: PlotScopeKind, plot: Plot, compact: boolean,
  settings: ScopeSettings, histogram?: Histogram) {
  const { x, y, width, height } = plot;
  ctx.font = (compact ? 9 : 12) + 'px monospace';
  ctx.fillStyle = '#b9b9b9';
  ctx.strokeStyle = '#424242';
  ctx.lineWidth = 1;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  if (kind === 'vectorscope') {
    drawVectorGrid(ctx, plot, compact, settings.skinLine);
    return;
  }
  const isHistogram = kind === 'histogram';
  const isYcc = kind === 'rgbParade' && settings.paradeMode === 'ycbcr';
  const split = kind === 'rgbParade' && settings.paradeMode !== 'overlay';
  const lumaWidth = isYcc ? width / 3 : width;
  const middle = compact ? 9 : 13;
  ctx.textAlign = 'right';
  ctx.beginPath();
  for (let i = 0; i <= 4; i++) {
    const fraction = i / 4;
    const ire = 100 - i * 25;
    const at = y + height * (isHistogram ? fraction : 1 - signalCode(ire, settings.signalRange));
    ctx.moveTo(x, at);
    ctx.lineTo(x + lumaWidth, at);
    const label = isHistogram
      ? histogram && histogramLabel(histogramCount(1 - fraction, histogram.peak, settings.histogramScale),
        histogram.total, settings.histogramScale, true)
      : String(ire);
    if (label) ctx.fillText(label, x - 5, at);
    if (isYcc) {
      const chromaAt = y + height * fraction;
      ctx.moveTo(x + lumaWidth, chromaAt);
      ctx.lineTo(x + width, chromaAt);
      if (!compact) {
        ctx.textAlign = 'left';
        ctx.fillText((.5 - fraction).toFixed(2), x + width + 3, chromaAt);
        ctx.textAlign = 'right';
      }
    }
  }
  if (!isHistogram && settings.signalRange === 'video' && !compact) {
    ctx.fillText(signalIRE(1, 'video').toFixed(1), x - 5, y);
    ctx.fillText(signalIRE(0, 'video').toFixed(1), x - 5, y + height);
  }
  ctx.fillText(isHistogram ? settings.histogramScale === 'normalized' ? '%' : compact ? 'px' : 'Pixels' : 'IRE', x - 5, y - middle);
  ctx.textAlign = 'center';
  const divisions = split ? 3 : 4;
  for (let i = 0; i <= divisions; i++) {
    const at = x + width * i / divisions;
    ctx.moveTo(at, y);
    ctx.lineTo(at, y + height);
    if (!split) {
      ctx.fillText(isHistogram ? String(Math.round(i * 255 / divisions)) : i * 25 + '%',
        at, y + height + middle);
    }
  }
  ctx.stroke();
  if (split) {
    (isYcc ? ycc : rgb).forEach((name, i) => {
      ctx.fillStyle = (isYcc ? yccColors : colors)[i];
      ctx.fillText(name, x + width * (i + .5) / 3, y + height + middle);
    });
  }
  ctx.textAlign = 'left';
}

const rasters = new WeakMap<Density, { key: string; canvas: HTMLCanvasElement }>();

const densityPeaks = new WeakMap<Density, number>();

function densityPeak(field: Density) {
  let peak = densityPeaks.get(field);
  if (peak !== undefined) return peak;
  peak = 1;
  for (const count of field.counts) peak = Math.max(peak, count);
  densityPeaks.set(field, peak);
  return peak;
}

function rasterize(field: Density, peak: number, intensity: number, yCbCr: boolean) {
  const key = [peak, intensity, yCbCr].join(':');
  const cached = rasters.get(field);
  if (cached?.key === key) return cached.canvas;
  const { columns, rows, counts, channel } = field;
  const canvas = document.createElement('canvas');
  canvas.width = columns;
  canvas.height = rows;
  const context = canvas.getContext('2d');
  if (!context) return canvas;
  const pixels = context.createImageData(columns, rows);
  const color = channel === undefined ? neutral : (yCbCr ? yccColors : colors)[channel];
  const [r, g, b] = [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16));
  const scale = 1 / Math.log1p(peak);
  const paint = (index: number, opacity: number) => {
    const offset = index * 4;
    const alpha = Math.min(255, opacity);
    if (pixels.data[offset + 3] >= alpha) return;
    pixels.data[offset] = r;
    pixels.data[offset + 1] = g;
    pixels.data[offset + 2] = b;
    pixels.data[offset + 3] = alpha;
  };
  counts.forEach((count, index) => {
    if (!count) return;
    const opacity = intensity * (42 + 213 * Math.sqrt(Math.log1p(count) * scale));
    paint(index, opacity);
    if (rows !== vectorSize) return;
    const x = index % columns, y = Math.floor(index / columns);
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const distance = dx * dx + dy * dy;
        if (distance > 4 || x + dx < 0 || x + dx >= columns || y + dy < 0 || y + dy >= rows) continue;
        paint(index + dy * columns + dx, opacity / (1 + distance / 2));
      }
    }
  });
  context.putImageData(pixels, 0, 0);
  rasters.set(field, { key, canvas });
  return canvas;
}

export function drawScope(ctx: CanvasRenderingContext2D, kind: PlotScopeKind, width: number, height: number,
  analysis: ScopeAnalysis | undefined, settings: ScopeSettings, levels?: LevelSelection) {
  ctx.fillStyle = backdrop;
  ctx.fillRect(0, 0, width, height);
  const plot = scopePlot(kind, width, height);
  const histogram = analysis && 'histogram' in analysis ? analysis.histogram : undefined;
  drawGrid(ctx, kind, plot, height < 200, settings, histogram);
  if (!analysis) return;
  const { x, y, width: span, height: rise } = plot;
  if ('density' in analysis) {
    const overlay = kind === 'rgbParade' && settings.paradeMode === 'overlay';
    const isYcc = kind === 'rgbParade' && settings.paradeMode === 'ycbcr';
    const pane = overlay ? span : span / analysis.density.length;
    const peak = Math.max(...analysis.density.map(densityPeak));
    ctx.save();
    if (overlay) ctx.globalCompositeOperation = 'lighter';
    ctx.imageSmoothingEnabled = true;
    analysis.density.forEach((field, i) => ctx.drawImage(rasterize(field, peak, settings.intensity, isYcc),
      x + (overlay ? 0 : pane * i), y, pane, rise));
    ctx.restore();
    return;
  }
  if (levels) {
    const left = Math.min(...levels), right = Math.max(...levels);
    ctx.fillStyle = '#ffffff22';
    ctx.fillRect(x + span * Math.max(0, left - .5) / 255, y,
      span * (Math.min(255, right + .5) - Math.max(0, left - .5)) / 255, rise);
  }
  const { counts, peak } = analysis.histogram;
  counts.forEach((values, channel) => {
    ctx.beginPath();
    values.forEach((count, i) => ctx.lineTo(x + span * i / 255,
      y + rise * (1 - histogramHeight(count, peak, settings.histogramScale))));
    ctx.strokeStyle = colors[channel];
    ctx.lineWidth = 1.25;
    ctx.lineJoin = 'round';
    ctx.stroke();
  });
}

export function histogramLevel(plot: Plot, x: number) {
  return bin((x - plot.x) / plot.width, codeLevels);
}

export function scopeReadout(kind: PlotScopeKind, plot: Plot, x: number, y: number,
  analysis: ScopeAnalysis | undefined, settings: ScopeSettings) {
  const horizontal = (x - plot.x) / plot.width, vertical = (y - plot.y) / plot.height;
  if (horizontal < 0 || horizontal > 1 || vertical < 0 || vertical > 1) return '';
  if (kind === 'histogram') {
    const code = histogramLevel(plot, x);
    if (!analysis || !('histogram' in analysis)) return 'Level ' + code;
    const { counts, peak, total } = analysis.histogram;
    const scale = settings.histogramScale;
    const cursor = histogramLabel(histogramCount(1 - vertical, peak, scale), total, scale, false);
    const value = counts.map((channel, i) => rgb[i] + ' ' + number.format(channel[code])).join(' · ');
    return 'Level ' + code + ' · ' + value + ' px | Y axis ' + cursor + (scale === 'normalized' ? '' : ' px');
  }
  const split = kind === 'rgbParade' && settings.paradeMode !== 'overlay';
  const channel = split ? Math.min(2, Math.floor(horizontal * 3)) : 0;
  const position = split ? horizontal * 3 - channel : horizontal;
  const isYcc = kind === 'rgbParade' && settings.paradeMode === 'ycbcr';
  const label = isYcc ? ycc[channel] : split ? rgb[channel] : '';
  const amount = (field: Density) => field.counts[bin(vertical, field.rows) * field.columns + bin(position, field.columns)];
  const fields = analysis && 'density' in analysis ? analysis.density : undefined;
  const samples = fields && (kind === 'rgbParade' && !split
    ? fields.map((field, i) => rgb[i] + ' ' + number.format(amount(field))).join(' · ')
    : number.format(amount(fields[channel])));
  const coordinates = kind === 'vectorscope'
    ? 'Cb ' + (horizontal - .5).toFixed(3) + ' · Cr ' + (.5 - vertical).toFixed(3)
    : (label ? label + ' · ' : '') + 'X ' + (position * 100).toFixed(1) + '% · ' +
      (isYcc && channel ? (.5 - vertical).toFixed(3) : signalIRE(1 - vertical, settings.signalRange).toFixed(1) + ' IRE');
  return coordinates + (samples === undefined ? '' : ' · ' + samples + ' px');
}
