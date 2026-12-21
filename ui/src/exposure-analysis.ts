import type { Region } from './scope-analysis';

export const exposureLabels = { falseColor: 'False Color', stopZone: 'Stop Zone Map', zebra: 'Zebra' } as const;
export type ExposureKind = keyof typeof exposureLabels;
export const exposureKind = (kind: string): kind is ExposureKind => Object.hasOwn(exposureLabels, kind);

export type ExposureEncoding = 'srgb' | 'rec709' | 'linear' | 'slog3' | 'logc3' | 'logc4' | 'pq' | 'hlg';
export type ExposureGamut = '709' | '2020' | 'p3' | 'acescg' | 'sgamut3' | 'sgamut3cine' | 'awg3' | 'awg4';
export type ExposureInput = 'display' | 'linear' | 'encoded' | 'native';
export type ExposureRead = 'analysis' | 'native';
export type ExposureZone = { label: string; low: number | null; high: number | null; color: string };
export type StopAnchor = { value: number; color: string };
export const zebraChannels = ['luma', 'red', 'green', 'blue', 'any', 'all'] as const;
export const zebraDirections = ['forward', 'backward', 'horizontal', 'vertical'] as const;
export type ZebraRule = {
  enabled: boolean; mode: 'above' | 'below' | 'range' | 'outside'; low: number; high: number; color: string;
  channel: typeof zebraChannels[number]; orientation: typeof zebraDirections[number];
};
export type ExposureSettings = {
  source: 'auto' | 'native'; encoding: ExposureEncoding; gamut: ExposureGamut; stage: 'preLut' | 'postLut';
  alpha: 'straight' | 'premultiplied'; range: 'full' | 'legal'; bits: 8 | 10 | 12 | 16; grey: number; opaqueOnly: boolean;
  falseProfile: 'fixed' | 'spectrum' | 'custom' | 'redVideo' | 'arri3' | 'arri35' | 'arri265'; ei: number;
  zones: ExposureZone[]; spectrumLow: number; spectrumHigh: number;
  stopPalette: StopAnchor[]; stopSpecial: { black: string; below: string; above: string };
  zebras: [ZebraRule, ZebraRule]; opacity: number; background: 'gray' | 'image'; showLimits: boolean;
  lowLimit: number; highLimit: number; clip: number | null; noise: number | null;
  stripeWidth: number; duty: number; animate: boolean; region?: Region;
};
export type ExposurePixels = {
  width: number; height: number; data: Uint8ClampedArray | Float32Array; input: ExposureInput;
};

export const exposureDisplayWeights = [.2126, .7152, .0722] as const;
const weights: Record<ExposureGamut, readonly [number, number, number]> = {
  '709': exposureDisplayWeights, '2020': [.2627, .6780, .0593], p3: [.22897456, .69173852, .07928691],
  acescg: [.27222872, .67408177, .05368952], sgamut3: [.21507582, .8850685, -.10014432],
  sgamut3cine: [.2866948, .84297913, -.12967393], awg3: [.29195378, .82384104, -.11579482],
  awg4: [.25452418, .78147773, -.03600191],
};
const fixed = [
  ['Deep shadows', null, 2.5, '#8256c9'],
  ['Shadows', 2.5, 4, '#447eff'],
  ['Midtones', 38, 42, '#4bb76e'],
  ['Brighter midtones', 52, 56, '#f59bb6'],
  ['High signal', 97, 99, '#ffd539'],
  ['Very high signal', 99, null, '#fa4746'],
] satisfies [string, number | null, number | null, string][];
const makeZones = (rows: ReadonlyArray<readonly [string, number | null, number | null, string]>) =>
  rows.map(([label, low, high, color]) => ({ label, low, high, color }));
// RED KOMODO Video Mode specifies integer IRE bands. A fractional level
// belongs to the band of its nearest integer, with half-step ties rounded up.
const redVideoZones = makeZones([
  ['Purple', 0, 4.5, '#8927c6'], ['Blue', 4.5, 5.5, '#2647ed'], ['Teal', 9.5, 12.5, '#21a9aa'],
  ['Green', 40.5, 48.5, '#42b454'], ['Pink', 60.5, 70.5, '#f396bd'], ['Straw', 91.5, 93.5, '#f2e3a3'],
  ['Yellow', 93.5, 95.5, '#ffd925'], ['Orange', 95.5, 98.5, '#f58425'], ['Red', 98.5, 100.5, '#e63134'],
]);
const stopCenters = [-6, -5, -4, -3, -2, -1, -.5, 0, .5, 1, 2, 3, 4, 5, 6];
const stopColors = ['#211727', '#7036ac', '#334ac5', '#279fc0', '#066e5c', '#179b62', '#79cc63',
  '#909095', '#f2e45f', '#f5bf55', '#f09648', '#ec6e38', '#df4747', '#fc9185', '#fff2e3'];
const stopZones = (anchors: StopAnchor[]) => anchors.map(({ value, color }, i) => ({
  label: (value > 0 ? '+' : '') + value + ' stops',
  low: i ? (anchors[i - 1].value + value) / 2 : value,
  high: i < anchors.length - 1 ? (value + anchors[i + 1].value) / 2 : value,
  color,
}));

export const exposureDefaults: ExposureSettings = {
  source: 'auto', encoding: 'slog3', gamut: 'sgamut3cine', stage: 'preLut', alpha: 'straight', range: 'full', bits: 10,
  grey: .18, opaqueOnly: false, falseProfile: 'fixed', ei: 800, zones: makeZones(fixed), spectrumLow: 0, spectrumHigh: 100,
  stopPalette: stopCenters.map((value, i) => ({ value, color: stopColors[i] })),
  stopSpecial: { black: '#050506', below: '#152451', above: '#ffe3f5' },
  zebras: [
    { enabled: true, mode: 'above', low: 90, high: 100, color: '#fff3a0', channel: 'luma', orientation: 'forward' },
    { enabled: false, mode: 'range', low: 65, high: 75, color: '#60d9ff', channel: 'luma', orientation: 'backward' },
  ],
  opacity: .85, background: 'gray', showLimits: false, lowLimit: 0, highLimit: 100, clip: null, noise: null,
  stripeWidth: 10, duty: .5, animate: false,
};

const between = (n: unknown, lo: number, hi: number): n is number => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;
const color = (value: unknown): value is string => typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export function exposureSettings(value: unknown): ExposureSettings {
  const d = exposureDefaults;
  if (!record(value)) return d;
  const number = (key: keyof ExposureSettings, min: number, max: number, fallback: number) =>
    between(value[key], min, max) ? value[key] : fallback;
  const choice = <T extends string>(key: keyof ExposureSettings, values: readonly T[], fallback: T): T =>
    values.includes(value[key] as T) ? value[key] as T : fallback;
  const region = value.region;
  const settings: ExposureSettings = {
    source: choice('source', ['auto', 'native'], d.source),
    encoding: choice('encoding', ['srgb', 'rec709', 'linear', 'slog3', 'logc3', 'logc4', 'pq', 'hlg'], d.encoding),
    gamut: choice('gamut', Object.keys(weights) as ExposureGamut[], d.gamut),
    stage: choice('stage', ['preLut', 'postLut'], d.stage), range: choice('range', ['full', 'legal'], d.range),
    alpha: choice('alpha', ['straight', 'premultiplied'], d.alpha),
    bits: value.bits === 8 || value.bits === 12 || value.bits === 16 ? value.bits : 10,
    grey: number('grey', .000001, 10000, d.grey), opaqueOnly: value.opaqueOnly === true,
    falseProfile: choice('falseProfile', ['fixed', 'spectrum', 'custom', 'redVideo', 'arri3', 'arri35', 'arri265'], d.falseProfile),
    ei: number('ei', 160, 6400, d.ei), zones: d.zones,
    stopPalette: d.stopPalette, stopSpecial: d.stopSpecial,
    spectrumLow: number('spectrumLow', -100, 200, 0), spectrumHigh: number('spectrumHigh', -100, 200, 100),
    zebras: [...d.zebras], opacity: number('opacity', 0, 1, d.opacity), background: choice('background', ['image', 'gray'], d.background),
    showLimits: value.showLimits === true, lowLimit: number('lowLimit', -100, 200, 0), highLimit: number('highLimit', -100, 200, 100),
    clip: between(value.clip, .000001, 10000) ? value.clip : null, noise: between(value.noise, .000001, 10000) ? value.noise : null,
    stripeWidth: number('stripeWidth', 3, 50, d.stripeWidth), duty: number('duty', .1, .9, d.duty), animate: value.animate === true,
    region: record(region) && between(region.x, 0, 1) && between(region.y, 0, 1) &&
      between(region.width, Number.EPSILON, 1 - region.x + 1e-9) && between(region.height, Number.EPSILON, 1 - region.y + 1e-9)
      ? { x: region.x, y: region.y, width: region.width, height: region.height } : undefined,
  };
  if (Array.isArray(value.zebras)) for (const i of [0, 1] as const) {
    const z: unknown = value.zebras[i];
    if (record(z) && (z.mode === 'above' || z.mode === 'below' || z.mode === 'range' || z.mode === 'outside') &&
      between(z.low, -100, 200) && between(z.high, -100, 200) && (z.mode !== 'range' && z.mode !== 'outside' || z.low <= z.high) &&
      color(z.color)) settings.zebras[i] = { enabled: z.enabled === true, mode: z.mode, low: z.low, high: z.high, color: z.color,
        channel: zebraChannels.find(key => key === z.channel) ?? d.zebras[i].channel,
        orientation: zebraDirections.find(key => key === z.orientation) ?? d.zebras[i].orientation };
  }
  const palette = value.stopPalette;
  if (Array.isArray(palette) && palette.length >= 2 && palette.length <= 24 &&
    palette.every((item, i) => record(item) && color(item.color) && between(item.value, -32, 32) &&
      (!i || palette[i - 1].value < item.value))) {
    settings.stopPalette = palette.map(({ value, color }) => ({ value, color }));
  }
  const special = value.stopSpecial;
  if (record(special) && color(special.black) && color(special.below) && color(special.above)) {
    settings.stopSpecial = { black: special.black, below: special.below, above: special.above };
  }
  if (Array.isArray(value.zones) && value.zones.length > 0 && value.zones.length <= 24) {
    const zones: ExposureZone[] = [];
    for (const z of value.zones as unknown[]) {
      if (!record(z) || typeof z.label !== 'string' || !z.label.trim() || z.label.length > 48 || !color(z.color) ||
        z.low !== null && !between(z.low, -100, 200) || z.high !== null && !between(z.high, -100, 200)) break;
      const lo = z.low ?? -Infinity, hi = z.high ?? Infinity;
      if (!(lo < hi) || zones.length && lo < (zones.at(-1)!.high ?? Infinity)) break;
      zones.push({ label: z.label.trim(), color: z.color, low: z.low, high: z.high });
    }
    if (zones.length === value.zones.length) settings.zones = zones;
  }
  return settings;
}

export const toSrgb = (value: number) => value <= .0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - .055;
const logc4A = (2 ** 18 - 16) / 117.45, logc4B = (1023 - 95) / 1023, logc4C = 95 / 1023;
const logc4S = 7 * Math.LN2 * 2 ** (7 - 14 * logc4C / logc4B) / (logc4A * logc4B);
const logc4T = (2 ** (6 - 14 * logc4C / logc4B) - 64) / logc4A;
export function decodeExposure(value: number, encoding: ExposureEncoding): number {
  switch (encoding) {
    case 'linear': return value;
    case 'srgb': return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
    case 'rec709': return value <= .081 ? value / 4.5 : ((value + .099) / 1.099) ** (1 / .45);
    case 'slog3': {
      const code = value * 1023;
      return code >= 171.2102946929 ? .19 * 10 ** ((code - 420) / 261.5) - .01
        : (code - 95) * .01125 / (171.2102946929 - 95);
    }
    case 'logc3': return value > .149658
      ? (10 ** ((value - .385537) / .247190) - .052272) / 5.555556 : (value - .092809) / 5.367655;
    case 'logc4': return value >= 0 ? (2 ** (14 * (value - logc4C) / logc4B + 6) - 64) / logc4A : value * logc4S + logc4T;
    case 'pq': {
      const p = Math.max(0, value) ** (32 / 2523);
      const divisor = 2413 / 128 - p * 2392 / 128;
      return divisor > 0 ? (Math.max(0, p - 3424 / 4096) / divisor) ** (16384 / 2610) : NaN;
    }
    case 'hlg': return value <= .5 ? value * Math.abs(value) / 3
      : (Math.exp((value - .55991073) / .17883277) + .28466892) / 12;
  }
}

const bounds = (range: ExposureSettings['range'], bits: ExposureSettings['bits']) => {
  const max = 2 ** bits - 1;
  const s = 2 ** (bits - 8);
  return range === 'legal' ? { black: 16 * s / max, span: 219 * s / max } : { black: 0, span: 1 };
};

export const zebraMatches = (rule: ZebraRule, value: number) => rule.enabled && Number.isFinite(value) &&
  (rule.mode === 'above' ? value >= rule.low : rule.mode === 'below' ? value <= rule.high
    : rule.mode === 'range' ? value >= rule.low && value <= rule.high : value < rule.low || value > rule.high);

function zebraPixel(rule: ZebraRule, luma: number, red: number, green: number, blue: number) {
  switch (rule.channel) {
    case 'red': return zebraMatches(rule, red);
    case 'green': return zebraMatches(rule, green);
    case 'blue': return zebraMatches(rule, blue);
    case 'any': return zebraMatches(rule, red) || zebraMatches(rule, green) || zebraMatches(rule, blue);
    case 'all': return zebraMatches(rule, red) && zebraMatches(rule, green) && zebraMatches(rule, blue);
    default: return zebraMatches(rule, luma);
  }
}

type ArriRows = Record<number, readonly [number, number, number, number]>;
// Blue start/end and yellow/red start, measured in native 10-bit codes (ARRI LogC False Color tables 2–15).
const alexa3Full: ArriRows = {
  160: [97, 102, 777, 804], 200: [97, 103, 799, 827], 250: [98, 105, 821, 848],
  320: [98, 108, 845, 871], 400: [99, 111, 865, 892], 500: [100, 115, 885, 911],
  640: [101, 121, 907, 932], 800: [103, 127, 926, 951], 1000: [105, 134, 944, 969],
  1280: [107, 144, 963, 988], 1600: [110, 156, 977, 1000], 2000: [114, 170, 983, 1003],
  2560: [119, 188, 988, 1006], 3200: [124, 206, 992, 1008],
};
const alexa3Legal: ArriRows = {
  160: [147, 151, 729, 753], 200: [147, 153, 748, 772], 250: [148, 154, 767, 790],
  320: [148, 157, 787, 810], 400: [149, 159, 805, 827], 500: [150, 163, 822, 844],
  640: [151, 167, 840, 862], 800: [152, 172, 857, 878], 1000: [154, 179, 872, 894],
  1280: [156, 188, 889, 910], 1600: [158, 197, 900, 920], 2000: [161, 210, 906, 923],
  2560: [166, 225, 910, 926], 3200: [170, 241, 914, 927],
};
const arriEIs = [160, 200, 250, 320, 400, 500, 640, 800, 1000, 1280, 1600, 2000, 2560, 3200, 4000, 5120, 6400];
export function exposureIndices(profile: ExposureSettings['falseProfile']) {
  return profile === 'arri3' ? Object.keys(alexa3Full).map(Number) : arriEIs;
}
export function isArri(profile: ExposureSettings['falseProfile']) {
  return profile === 'arri3' || profile === 'arri35' || profile === 'arri265';
}

function arriZones(s: ExposureSettings): ExposureZone[] {
  const ei = s.ei;
  if (!exposureIndices(s.falseProfile).includes(ei)) return [];
  let cuts: readonly [number, number, number, number], grey: readonly [number, number, number, number];
  if (s.falseProfile === 'arri3') {
    const table = s.range === 'legal' ? alexa3Legal : alexa3Full;
    const grayCodes = s.range === 'legal' ? [397, 415, 461, 480] as const : [389, 410, 464, 486] as const;
    const normalized = (code: number) => s.range === 'legal' ? (code - 64) / 876 : code / 1023;
    const [a, b, c, d] = table[ei], [e, f, g, h] = grayCodes;
    cuts = [normalized(a), normalized(b), normalized(c), normalized(d)];
    grey = [normalized(e), normalized(f), normalized(g), normalized(h)];
  } else {
    const large = s.falseProfile === 'arri35';
    // Camera sensor bounds from the ARRI False Color spec. The 35 and 265 use different sensor limits.
    const hardware = (value: number, gain: number) => (Math.log2((2 ** 18 - 16) * gain / 800 * value / 260991 + 64) - 6) / 14 * logc4B + logc4C;
    cuts = [
      hardware(large ? 3 : 2.57916, ei), hardware(large ? 12 : 10.31664, ei),
      hardware(large ? 164414.02737 : 40619.22469, Math.min(3200, ei)), hardware(large ? 207148.69398 : 51177.01621, Math.min(3200, ei)),
    ];
    grey = [hardware(720, 400), hardware(880, 400), hardware(1440, 400), hardware(1760, 400)];
  }
  const [p, b, y, r] = cuts.map(x => x * 100);
  const [g0, g1, p0, p1] = grey.map(x => x * 100);
  return makeZones([
    ['Noise warning', 0, p, '#ff00ff'], ['Shadow detail', p, b, '#0000ff'], ['Middle gray', g0, g1, '#00ff00'],
    ['One stop over gray', p0, p1, '#ffb3b3'], ['Highlight warning', y, r, '#ffff00'], ['Near saturation', r, 100, '#ff0000'],
  ]);
}

function spectrumZones(lo: number, hi: number) {
  const colors = ['#6941bc', '#346ce4', '#2aa9de', '#29b9a2', '#67b354', '#d0c74a', '#efaa3e', '#e96b37', '#e24351'];
  const range = hi > lo ? [lo, hi] : [0, 100];
  const at = (i: number) => range[0] + i * (range[1] - range[0]) / colors.length;
  return colors.map((color, i) => ({ label: Math.round(at(i)) + '–' + Math.round(at(i + 1)) + ' IRE',
    low: i ? at(i) : null, high: i < colors.length - 1 ? at(i + 1) : null, color }));
}

export function monitorProfile(kind: ExposureKind, input: ExposureInput, s: ExposureSettings) {
  const native = input === 'native';
  const encoding: ExposureEncoding = native ? s.encoding : input === 'linear' ? 'linear' : 'srgb';
  const calibrated = kind === 'falseColor' && isArri(s.falseProfile) && native && s.stage === 'preLut' && exposureIndices(s.falseProfile).includes(s.ei) &&
    encoding === (s.falseProfile === 'arri3' ? 'logc3' : 'logc4');
  const scene = input === 'linear' || native && s.stage === 'preLut' && encoding !== 'pq' && encoding !== 'hlg';
  const zones = kind === 'stopZone' ? stopZones(s.stopPalette) : kind === 'zebra' ? [] : calibrated ? arriZones(s)
    : s.falseProfile === 'custom' ? s.zones : s.falseProfile === 'redVideo' ? redVideoZones
      : s.falseProfile === 'spectrum' ? spectrumZones(s.spectrumLow, s.spectrumHigh) : makeZones(fixed);
  const unit = kind === 'stopZone' ? 'stops' : 'IRE';
  const primaries: ExposureGamut = native ? s.gamut : '709';
  const analysisSpace = { signalTransfer: input === 'linear' ? 'srgb' as const : encoding,
    linearization: encoding, signalPrimaries: calibrated ? '709' as const : primaries, linearPrimaries: primaries,
    range: native ? s.range : 'full' as const, ...(native ? { bitDepth: s.bits, stage: s.stage, alpha: s.alpha } : {}) };
  return { zones, encoding, unit, scene, calibrated, analysisSpace, status:
    calibrated ? 'camera_calibrated' as const : kind === 'stopZone' ? scene ? 'relative_exposure' as const : 'display_relative' as const : 'signal_only' as const };
}

export type ExposureSummary = {
  valid: number; omitted: number; min: number | null; max: number | null;
  mean: number | null; p1: number | null; p50: number | null; p99: number | null; black: number;
  zones: number[]; zebras: [number, number]; high: [number, number, number]; low: [number, number, number];
  anyHigh: number; allHigh: number; nearClip: number; noise: number;
  histogram: number[]; histogramRange: [number, number]; underPalette: number; overPalette: number;
  outsideRegion: number; excludedInRegion: number; unmapped: number; undefinedStops: number;
  signalBelow: number; signalAbove: number; boundaryLow: number; boundaryHigh: number; sourceClipped: number;
};

export type ExposureResult = {
  width: number; height: number; signal: Float32Array; linearY: Float32Array; stopsFromGrey: Float32Array;
  ids: Int16Array; flags: Uint16Array; summary: ExposureSummary; profile: ReturnType<typeof monitorProfile>;
  headroom?: Float32Array;
};

export const exposureFlags = { valid: 1, zebraA: 2, zebraB: 4, highR: 8, highG: 16, highB: 32,
  lowR: 64, lowG: 128, lowB: 256, noise: 512, nearClip: 1024, underPalette: 2048, overPalette: 4096,
  black: 8192, undefinedStops: 16384, sourceClipped: 32768 } as const;

export const stopSpecialLabels = { black: 'Black · EV undefined', below: 'Below palette', above: 'Above palette' } as const;
export function stopSpecialKey(flags: number) {
  if (flags & exposureFlags.black) return 'black';
  if (flags & exposureFlags.underPalette) return 'below';
  if (flags & exposureFlags.overPalette) return 'above';
}

const snapPixelEdge = (value: number) => Math.abs(value - Math.round(value)) < 1e-7 ? Math.round(value) : value;

export function exposureRegion({ width, height }: { width: number; height: number }, box?: Region) {
  const left = box ? Math.min(width - 1, Math.floor(snapPixelEdge(box.x * width))) : 0;
  const top = box ? Math.min(height - 1, Math.floor(snapPixelEdge(box.y * height))) : 0;
  const right = box ? Math.max(left + 1, Math.min(width, Math.ceil(snapPixelEdge((box.x + box.width) * width)))) : width;
  const bottom = box ? Math.max(top + 1, Math.min(height, Math.ceil(snapPixelEdge((box.y + box.height) * height)))) : height;
  return { left, top, right, bottom };
}

export const displayLinearLookup = Float32Array.from({ length: 256 }, (_, i) => decodeExposure(i / 255, 'srgb'));

export function exposurePercentile(bins: ArrayLike<number>, finite: number, minimum: number, maximum: number, fraction: number) {
  if (maximum === minimum) return minimum;
  const rank = Math.max(1, Math.ceil(finite * fraction));
  const step = (maximum - minimum) / bins.length;
  let found = 0;
  for (let i = 0; i < bins.length; i++) {
    if ((found += bins[i]) >= rank) return Math.min(maximum, minimum + (i + .5) * step);
  }
  return maximum;
}

export function measureExposure(kind: ExposureKind, p: ExposurePixels, settings: ExposureSettings): ExposureResult {
  const s = settings;
  const size = p.width * p.height;
  if (p.data.length !== size * 4) throw new Error('Invalid exposure pixels.');
  const data8 = p.data instanceof Uint8ClampedArray;
  const divisor = data8 ? 255 : 1;
  const f = exposureFlags;
  const signal = new Float32Array(size).fill(NaN), linearY = new Float32Array(size).fill(NaN);
  const stopsFromGrey = new Float32Array(size).fill(NaN);
  const flags = new Uint16Array(size);
  const ids = new Int16Array(size).fill(-1);
  const profile = monitorProfile(kind, p.input, s);
  const headroom = profile.scene && s.clip ? new Float32Array(size).fill(NaN) : undefined;
  const region = exposureRegion(p, s.region);
  const regionPixels = (region.right - region.left) * (region.bottom - region.top);
  const lowStop = s.stopPalette[0].value, highStop = s.stopPalette.at(-1)!.value;
  const { black, span } = bounds(p.input === 'native' ? s.range : 'full', s.bits);
  const blackCode = Math.fround(black), whiteCode = Math.fround(black + span);
  const level = (value: number, code: number) => code === blackCode ? 0 : code === whiteCode ? 1 : (value - black) / span;
  const [rw, gw, bw] = weights[p.input === 'native' ? s.gamut : '709'];
  const [er, eg, eb] = profile.calibrated ? weights['709'] : [rw, gw, bw];
  const out = { valid: 0, omitted: size, min: null, max: null, mean: null, p1: null, p50: null, p99: null,
    black: 0, zones: Array<number>(profile.zones.length).fill(0), zebras: [0, 0], high: [0, 0, 0], low: [0, 0, 0],
    anyHigh: 0, allHigh: 0, nearClip: 0, noise: 0, histogram: [], histogramRange: [0, 0], underPalette: 0, overPalette: 0,
    outsideRegion: size - regionPixels, excludedInRegion: 0, unmapped: 0, undefinedStops: 0,
    signalBelow: 0, signalAbove: 0, boundaryLow: 0, boundaryHigh: 0, sourceClipped: 0 } satisfies ExposureSummary;
  const summary: ExposureSummary = out;
  let minimum = Infinity, maximum = -Infinity, sum = 0, finite = 0;
  const encoding = profile.encoding;
  const lut = data8 && p.input !== 'native' ? encoding === 'srgb' ? displayLinearLookup
    : Float32Array.from({ length: 256 }, (_, i) => decodeExposure(i / 255, encoding)) : undefined;
  const linear = (value: number, source: number) => lut ? lut[source] :
    decodeExposure(encoding === 'slog3' && s.range === 'legal' ? (value * 876 + 64) / 1023 : value, encoding);
  const unpremultiply = p.input === 'native' && s.alpha === 'premultiplied';
  for (let y = region.top; y < region.bottom; y++) for (let x = region.left; x < region.right; x++) {
    const i = y * p.width + x, o = i * 4, a = p.data[o + 3] / divisor;
    if (!Number.isFinite(a) || a <= 0 || s.opaqueOnly && a < 1) continue;
    const factor = divisor * (unpremultiply ? a : 1);
    const redCode = p.data[o] / factor, greenCode = p.data[o + 1] / factor, blueCode = p.data[o + 2] / factor;
    const rCode = Math.fround(redCode), gCode = Math.fround(greenCode), bCode = Math.fround(blueCode);
    const r0 = level(redCode, rCode), g0 = level(greenCode, gCode), b0 = level(blueCode, bCode);
    const r = p.input === 'linear' ? toSrgb(r0) : r0, g = p.input === 'linear' ? toSrgb(g0) : g0, b = p.input === 'linear' ? toSrgb(b0) : b0;
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) continue;
    const ire = Math.fround(100 * (er * r + eg * g + eb * b));
    if (!Number.isFinite(ire)) continue;
    signal[i] = ire;
    const lr = linear(r0, p.data[o]), lg = linear(g0, p.data[o + 1]), lb = linear(b0, p.data[o + 2]);
    const yy = Math.fround(rw * lr + gw * lg + bw * lb);
    if (Number.isFinite(yy)) linearY[i] = yy;
    const stop = yy > 0 ? Math.fround(Math.log2(yy / s.grey)) : yy === 0 ? -Infinity : NaN;
    stopsFromGrey[i] = stop;
    const metric = kind === 'stopZone' ? stop : ire;
    summary.valid++;
    let flagsAt = f.valid;
    if (Number.isFinite(metric)) { minimum = Math.min(minimum, metric); maximum = Math.max(maximum, metric); sum += metric; finite++; }
    if (kind === 'stopZone' && stop === -Infinity) { flagsAt |= f.black; summary.black++; }
    else if (kind === 'stopZone' && !Number.isFinite(stop)) { flagsAt |= f.undefinedStops; summary.undefinedStops++; }
    else if (kind === 'stopZone' && stop < lowStop) { flagsAt |= f.underPalette; summary.underPalette++; }
    else if (kind === 'stopZone' && stop > highStop) { flagsAt |= f.overPalette; summary.overPalette++; }
    else if (kind !== 'zebra') {
      const zone = profile.zones.findIndex((z, index) => metric >= (z.low ?? -Infinity) &&
        (metric < (z.high ?? Infinity) || kind === 'stopZone' && index === profile.zones.length - 1 && metric === z.high));
      if (zone >= 0) { ids[i] = zone; summary.zones[zone]++; }
      else if (kind === 'falseColor') summary.unmapped++;
    }
    if (kind === 'zebra') {
      const red = Math.fround(r * 100), green = Math.fround(g * 100), blue = Math.fround(b * 100);
      if (zebraPixel(s.zebras[0], ire, red, green, blue)) { flagsAt |= f.zebraA; summary.zebras[0]++; }
      if (zebraPixel(s.zebras[1], ire, red, green, blue)) { flagsAt |= f.zebraB; summary.zebras[1]++; }
    }
    if (ire < s.lowLimit) summary.signalBelow++;
    if (ire > s.highLimit) summary.signalAbove++;
    if (rCode === blackCode || gCode === blackCode || bCode === blackCode) summary.boundaryLow++;
    if (rCode === whiteCode || gCode === whiteCode || bCode === whiteCode) summary.boundaryHigh++;
    if (r * 100 >= s.highLimit) { flagsAt |= f.highR; summary.high[0]++; }
    if (g * 100 >= s.highLimit) { flagsAt |= f.highG; summary.high[1]++; }
    if (b * 100 >= s.highLimit) { flagsAt |= f.highB; summary.high[2]++; }
    if (r * 100 <= s.lowLimit) { flagsAt |= f.lowR; summary.low[0]++; }
    if (g * 100 <= s.lowLimit) { flagsAt |= f.lowG; summary.low[1]++; }
    if (b * 100 <= s.lowLimit) { flagsAt |= f.lowB; summary.low[2]++; }
    const highs = flagsAt & (f.highR | f.highG | f.highB);
    if (highs) summary.anyHigh++;
    if (highs === (f.highR | f.highG | f.highB)) summary.allHigh++;
    if (headroom && s.clip && Math.max(lr, lg, lb) > 0) {
      const peak = Math.max(lr, lg, lb);
      headroom[i] = Math.log2(s.clip / peak);
      if (peak >= s.clip) { flagsAt |= f.sourceClipped; summary.sourceClipped++; }
      if (headroom[i] <= 2 / 3) { flagsAt |= f.nearClip; summary.nearClip++; }
    }
    if (profile.scene && s.noise && yy >= 0 && yy <= s.noise) { flagsAt |= f.noise; summary.noise++; }
    flags[i] = flagsAt;
  }
  summary.omitted -= summary.valid;
  summary.excludedInRegion = regionPixels - summary.valid;
  if (finite > 0) {
    summary.min = minimum; summary.max = maximum; summary.mean = sum / finite;
    const bins = new Uint32Array(256), values = kind === 'stopZone' ? stopsFromGrey : signal;
    const step = (maximum - minimum) / bins.length || 1;
    for (let i = 0; i < size; i++) {
      if (flags[i] & f.valid && Number.isFinite(values[i])) bins[Math.min(bins.length - 1, Math.floor((values[i] - minimum) / step))]++;
    }
    summary.histogram = Array.from(bins);
    summary.histogramRange = [minimum, maximum];
    summary.p1 = exposurePercentile(bins, finite, minimum, maximum, .01);
    summary.p50 = exposurePercentile(bins, finite, minimum, maximum, .5);
    summary.p99 = exposurePercentile(bins, finite, minimum, maximum, .99);
  }
  return { width: p.width, height: p.height, signal, linearY, stopsFromGrey, ids, flags, summary, profile, headroom };
}
