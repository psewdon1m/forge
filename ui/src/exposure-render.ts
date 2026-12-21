import { exposureFlags, stopSpecialKey, type ExposureKind, type ExposureResult, type ExposureSettings, type ZebraRule } from './exposure-analysis';

function rgb(hex: string) {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

export function exposureCanvasSize({ width, height }: { width: number; height: number }, maxEdge: number) {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function stripeCoordinate(orientation: ZebraRule['orientation'], x: number, y: number) {
  switch (orientation) {
    case 'backward': return x - y;
    case 'horizontal': return y;
    case 'vertical': return x;
    default: return x + y;
  }
}

export function renderExposure(canvas: HTMLCanvasElement, source: ImageData, result: ExposureResult,
  kind: ExposureKind, settings: ExposureSettings, overlay: boolean, phase = 0, maxEdge = 960) {
  const { width, height } = exposureCanvasSize(result, maxEdge);
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const image = ctx.createImageData(width, height);
  const palette = result.profile.zones.map(zone => rgb(zone.color));
  const [zebraA, zebraB] = settings.zebras.map(z => rgb(z.color));
  const specials = { black: rgb(settings.stopSpecial.black), below: rgb(settings.stopSpecial.below), above: rgb(settings.stopSpecial.above) };
  const [first, second] = settings.zebras;
  const period = settings.stripeWidth;
  const stripe = (position: number) => ((position % period) + period) % period < period * settings.duty;
  const f = exposureFlags;
  const limit = f.highR | f.highG | f.highB;
  for (let y = 0; y < height; y++) {
    const sy = Math.floor((y + .5) * source.height / height);
    const my = Math.floor((y + .5) * result.height / height) * result.width;
    for (let x = 0; x < width; x++) {
      const at = my + Math.floor((x + .5) * result.width / width);
      const sx = Math.floor((x + .5) * source.width / width);
      const from = 4 * (sy * source.width + sx), to = 4 * (y * width + x);
      const flags = result.flags[at];
      const zone = result.ids[at];
      let colors: number[] | undefined;
      if (overlay && flags & f.valid) {
        if (zone >= 0) colors = palette[zone];
        else if (kind === 'stopZone') {
          const special = stopSpecialKey(flags);
          if (special) colors = specials[special];
        }
        if (kind === 'zebra') {
          if (flags & f.zebraA && stripe(stripeCoordinate(first.orientation, sx, sy) + phase)) colors = zebraA;
          if (flags & f.zebraB && stripe(stripeCoordinate(second.orientation, sx, sy) - phase)) colors = zebraB;
        }
        if (settings.showLimits && (flags & (limit | f.nearClip | f.noise)) &&
          ((sx + sy) % 6 === 0 || (sx - sy) % 6 === 0)) {
          colors = flags & (limit | f.nearClip) ? [255, 86, 63] : [103, 110, 255];
        }
      }
      const gray = overlay && flags & f.valid && (result.profile.calibrated || kind === 'falseColor' && settings.background === 'gray')
        ? Math.min(255, Math.max(0, 2.55 * result.signal[at])) : undefined;
      for (let channel = 0; channel < 3; channel++) {
        const base = gray ?? source.data[from + channel];
        image.data[to + channel] = colors ? base + (colors[channel] - base) * settings.opacity : base;
      }
      image.data[to + 3] = source.data[from + 3];
    }
  }
  ctx.putImageData(image, 0, 0);
}

export function downloadExposure(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function exposureMapFile(result: ExposureResult, trace: object) {
  const maps = [
    { name: 'signal_ire', data: result.signal, type: 'float32' },
    { name: 'linear_y', data: result.linearY, type: 'float32' },
    { name: 'stops_from_grey', data: result.stopsFromGrey, type: 'float32' },
    { name: 'zone_id', data: result.ids, type: 'int16' },
    { name: 'flags', data: result.flags, type: 'uint16' },
    ...(result.headroom ? [{ name: 'headroom_stops', data: result.headroom, type: 'float32' }] : []),
  ];
  let offset = 0;
  const fields = maps.map(({ name, data, type }) => {
    const field = { name, type, offset, bytes: data.byteLength };
    offset += data.byteLength;
    return field;
  });
  const json = new TextEncoder().encode(JSON.stringify({
    ...trace, width: result.width, height: result.height, byteOrder: 'littleEndian', rowOrder: 'topToBottom',
    fields, flagBits: exposureFlags, invalidFloat: 'NaN', zeroStops: '-Infinity', unmappedZone: -1,
  }));
  const header = new ArrayBuffer(8);
  new Uint8Array(header).set([70, 69, 77, 49]);
  new DataView(header).setUint32(4, json.byteLength, true);
  return new Blob([header, json, ...maps.map(({ data }) => new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength))],
    { type: 'application/octet-stream' });
}
