@group(0) @binding(0) var<storage, read> pixels: array<u32>;
@group(0) @binding(1) var<storage, read> rgb: array<f32>;
@group(0) @binding(2) var<storage, read> lut: array<i32>;
@group(0) @binding(3) var<storage, read_write> result: array<atomic<u32>>;

const neutral = 81u;
const purple = 82u;
const undefinedColor = 83u;
const excluded = 84u;
const edgeCount = 85u;
const edges = 86u;
var<workgroup> local: array<atomic<u32>, 85>;

fn deferColor(color: u32) {
  let index = atomicAdd(&result[edgeCount], 1u);
  if (index + edges < arrayLength(&result)) { atomicStore(&result[index + edges], color); }
}

fn classify(color: u32) {
  let ri = color & 255u;
  let gi = (color >> 8u) & 255u;
  let bi = (color >> 16u) & 255u;
  if ((ri | gi | bi) == 0u) { atomicAdd(&local[undefinedColor], 1u); return; }
  if (ri == gi && gi == bi) { atomicAdd(&local[neutral], 1u); return; }
  let r = rgb[ri];
  let g = rgb[gi];
  let b = rgb[bi];
  let x = .4124564 * r + .3575761 * g + .1804375 * b;
  let y = .2126729 * r + .7151522 * g + .0721750 * b;
  let z = .0193339 * r + .1191920 * g + .9503041 * b;
  let sum = x + y + z;
  let delta = vec2f(x, y) / sum - vec2f(.3127, .3290);
  let distance = dot(delta, delta);
  if (abs(distance - .000016) < 0.00000001) { deferColor(color); return; }
  if (distance < .000016) { atomicAdd(&local[neutral], 1u); return; }

  let angle = atan2(delta.y, delta.x);
  let direction = select(angle, angle + 6.283185307179586, angle < 0.0) * (4096.0 / 6.283185307179586);
  let index = u32(floor(direction)) % 4096u;
  let fraction = fract(direction);
  let value = lut[index];
  // Recheck only samples close to an actual spectral band boundary in Float64.
  if (value == -4 || (fraction < .05 && lut[(index + 4095u) % 4096u] != value) ||
      (fraction > .95 && lut[(index + 1u) % 4096u] != value)) {
    deferColor(color);
  } else {
    atomicAdd(&local[select(select(undefinedColor, purple, value == -1), u32(value), value >= 0)], 1u);
  }
}

@compute @workgroup_size(128)
fn wavelength(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32) {
  let color = pixels[id.x];
  if (color >> 24u != 0u) {
    classify(color);
  } else {
    atomicAdd(&local[excluded], 1u);
  }
  workgroupBarrier();
  if (lane < 85u) {
    let count = atomicLoad(&local[lane]);
    if (count != 0u) { atomicAdd(&result[lane], count); }
  }
}
