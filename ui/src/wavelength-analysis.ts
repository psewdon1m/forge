import { cie1931Locus } from './cie1931-locus.mjs';

export const firstWavelength = 380;
export const wavelengthStep = 5;
export const wavelengthBins = cie1931Locus.length;
export const wavelengthAngleBins = 4096;
export const wavelengthSampleLimit = 65_536;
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
export const wavelengthByDirection = Int16Array.from({ length: wavelengthAngleBins }, (_, index) => {
  const angle = (index + .5) * fullCircle / wavelengthAngleBins;
  const x = Math.cos(angle), y = Math.sin(angle);
  let boundary = Infinity;
  let bin = -1;
  for (const [edgeIndex, edge] of edges.entries()) {
    const cross = x * edge.dy - y * edge.dx;
    if (Math.abs(cross) < 1e-10) continue;
    const alongEdge = (edge.x * y - edge.y * x) / cross;
    const distance = (edge.x * edge.dy - edge.y * edge.dx) / cross;
    if (distance <= 0 || distance >= boundary || alongEdge < 0 || alongEdge > 1) continue;
    boundary = distance;
    bin = edgeIndex === wavelengthBins - 1 ? -1 : edgeIndex + Math.round(alongEdge);
  }
  return bin;
});

export function wavelengthBin(red: number, green: number, blue: number) {
  const r = wavelengthLinear[red], g = wavelengthLinear[green], b = wavelengthLinear[blue];
  const x = .4124564 * r + .3575761 * g + .1804375 * b;
  const y = .2126729 * r + .7151522 * g + .0721750 * b;
  const z = .0193339 * r + .1191920 * g + .9503041 * b;
  const sum = x + y + z || 1;
  const dx = x / sum - whiteX, dy = y / sum - whiteY;
  if (!(x || y || z) || dx * dx + dy * dy < .004 ** 2) return -2;
  const angle = Math.atan2(dy, dx);
  return wavelengthByDirection[Math.floor((angle < 0 ? angle + fullCircle : angle) * wavelengthAngleBins / fullCircle) % wavelengthAngleBins];
}

export function wavelengthDistribution(pixels: ImageData) {
  const counts = new Uint32Array(wavelengthBins);
  const size = pixels.width * pixels.height;
  const samples = Math.min(size, wavelengthSampleLimit);
  let total = 0, neutral = 0, purple = 0;
  for (let sample = 0; sample < samples; sample++) {
    const offset = 4 * Math.floor((sample + .5) * size / samples);
    if (!pixels.data[offset + 3]) continue;
    total++;
    const bin = wavelengthBin(pixels.data[offset], pixels.data[offset + 1], pixels.data[offset + 2]);
    if (bin === -2) neutral++;
    else if (bin < 0) purple++;
    else counts[bin]++;
  }
  return { counts, total, neutral, purple };
}
