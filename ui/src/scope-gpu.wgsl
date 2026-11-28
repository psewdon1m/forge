@group(0) @binding(0) var<storage, read> rgba: array<u32>;
@group(0) @binding(1) var<storage, read_write> counters: array<atomic<u32>>;
struct Parameters {
  source: vec4<u32>,
  region: vec4<u32>,
  chunk: vec4<u32>,
}
@group(0) @binding(2) var<uniform> params: Parameters;

const vectorStart = 768u;
const vectorSize = 641u;
const vectorMiddle = 320;
const waveformStart = vectorStart + vectorSize * vectorSize;
const signalRows = 513u;
const signalRange = signalRows - 1u;

fn rounded(a: u32, b: u32) -> u32 {
  return (a + b / 2u) / b;
}

fn signedOffset(value: i32, denominator: u32, maximum: u32) -> i32 {
  return sign(value) * i32(rounded(u32(abs(value)) * maximum, denominator));
}

@compute @workgroup_size(128)
fn measure(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= params.chunk.y) { return; }
  let index = params.chunk.x + id.x;
  let width = params.source.x;
  let col = index % width;
  let row = index / width;
  let region = params.region;
  if (col < region.x || row < region.y || col >= region.z || row >= region.w) { return; }
  let packed = rgba[id.x];
  if (packed >> 24u == 0u) { return; }
  let p = vec3<u32>(packed & 255u, (packed >> 8u) & 255u, (packed >> 16u) & 255u);
  let flags = params.source.z;
  if ((flags & 1u) != 0u) {
    atomicAdd(&counters[p.r], 1u);
    atomicAdd(&counters[256u + p.g], 1u);
    atomicAdd(&counters[512u + p.b], 1u);
  }
  if (flags == 1u) { return; }
  let luma = 2126u * p.r + 7152u * p.g + 722u * p.b;
  let cb = 10000 * i32(p.b) - i32(luma);
  let cr = 10000 * i32(p.r) - i32(luma);
  if ((flags & 2u) != 0u) {
    let u = u32(vectorMiddle + signedOffset(cb, 4731780u, vectorSize - 1u));
    let v = u32(vectorMiddle - signedOffset(cr, 4015740u, vectorSize - 1u));
    atomicAdd(&counters[vectorStart + v * vectorSize + u], 1u);
  }
  if ((flags & 28u) == 0u) { return; }
  let columns = params.source.y;
  let x = rounded(col * (columns - 1u), max(1u, width - 1u));
  let y = signalRange - rounded(luma * signalRange, 2550000u);
  if ((flags & 4u) != 0u) {
    atomicAdd(&counters[waveformStart + y * columns + x], 1u);
  }
  let field = columns * signalRows;
  let paradeStart = waveformStart + field;
  if ((flags & 8u) != 0u) {
    atomicAdd(&counters[paradeStart + (signalRange - rounded(p.r * signalRange, 255u)) * columns + x], 1u);
    atomicAdd(&counters[paradeStart + field + (signalRange - rounded(p.g * signalRange, 255u)) * columns + x], 1u);
    atomicAdd(&counters[paradeStart + 2u * field + (signalRange - rounded(p.b * signalRange, 255u)) * columns + x], 1u);
  }
  if ((flags & 16u) != 0u) {
    let yccStart = paradeStart + 3u * field;
    let cbRow = u32(256 - signedOffset(cb, 4731780u, signalRange));
    let crRow = u32(256 - signedOffset(cr, 4015740u, signalRange));
    atomicAdd(&counters[yccStart + y * columns + x], 1u);
    atomicAdd(&counters[yccStart + field + cbRow * columns + x], 1u);
    atomicAdd(&counters[yccStart + 2u * field + crRow * columns + x], 1u);
  }
}
