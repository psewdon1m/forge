const grainPeriod = 4093;
const xCoefficients = [263, 73, 953, 101];
const yCoefficients = [1093, 137, 1487, 251];
const mixCoefficients = [191, 701, 307];
const outputCoefficients = [173, 89];

// Mix both spatial axes before the last permutation. Folding the higher
// coordinates into the other axis keeps the field from repeating at the period.
function grainCell(x, y, channel) {
  const p = grainPeriod;
  const u = x % p, v = y % p;
  const [a, b, c, d] = xCoefficients;
  const [e, f, g, k] = yCoefficients;
  const hx = (u * u + a * u + b * Math.floor(y / p) + c * channel + d) % p;
  const hy = (v * v + e * v + f * Math.floor(x / p) + g * channel + k) % p;
  const h = (hx * hy + mixCoefficients[0] * u + mixCoefficients[1] * v + mixCoefficients[2] * channel) % p;
  return (h * h + outputCoefficients[0] * h + outputCoefficients[1]) % p / (p - 1) - .5;
}

const grainGain = 1.4;

export function grainSample(x, y, size, channel) {
  if (size === 1) return grainCell(x, y, channel);
  const u = (x + .5) / size, v = (y + .5) / size;
  const left = Math.floor(u), top = Math.floor(v);
  const tx = u - left, ty = v - top;
  const near = (1 - tx) * grainCell(left, top, channel) + tx * grainCell(left + 1, top, channel);
  const far = (1 - tx) * grainCell(left, top + 1, channel) + tx * grainCell(left + 1, top + 1, channel);
  return Math.max(-.5, Math.min(.5, grainGain * ((1 - ty) * near + ty * far)));
}

// The WebGL and FFmpeg forms use the same coefficients as the software preview.
export const grainShader = `
float grainCell(uvec2 xy, uint channel) {
  const uint p = ${grainPeriod}u;
  uvec2 low = xy % p;
  uvec2 high = xy / p;
  uint a = (low.x * low.x + ${xCoefficients[0]}u * low.x + ${xCoefficients[1]}u * high.y +
    ${xCoefficients[2]}u * channel + ${xCoefficients[3]}u) % p;
  uint b = (low.y * low.y + ${yCoefficients[0]}u * low.y + ${yCoefficients[1]}u * high.x +
    ${yCoefficients[2]}u * channel + ${yCoefficients[3]}u) % p;
  uint h = (a * b + ${mixCoefficients[0]}u * low.x + ${mixCoefficients[1]}u * low.y + ${mixCoefficients[2]}u * channel) % p;
  return float((h * h + ${outputCoefficients[0]}u * h + ${outputCoefficients[1]}u) % p) / float(p - 1u) - .5;
}
float grainSample(vec2 pixel, uint channel) {
  if (grainSize == 1.) return grainCell(uvec2(pixel), channel);
  vec2 uv = (pixel + .5) / grainSize;
  uvec2 cell = uvec2(uv);
  vec2 t = fract(uv);
  float near = mix(grainCell(cell, channel), grainCell(cell + uvec2(1, 0), channel), t.x);
  float far = mix(grainCell(cell + uvec2(0, 1), channel), grainCell(cell + uvec2(1, 1), channel), t.x);
  return clamp(${grainGain} * mix(near, far, t.y), -.5, .5);
}`;
