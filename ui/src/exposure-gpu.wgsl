struct Params {
  source: vec2u,
  outputSize: vec2u,
  region: vec4u,
  options: vec4u,
  style: vec4f,
  detail: vec4f,
}

struct Zone {
  low: vec2u,
  high: vec2u,
  color: u32,
  padding: u32,
}

struct Rules {
  zones: array<Zone, 24>,
  zebras: array<vec4u, 2>,
  channels: vec4u,
}

struct Measurement {
  signal: u32,
  linear: vec2u,
  flags: u32,
  zone: i32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> pixels: array<u32>;
@group(0) @binding(2) var<storage, read> rules: Rules;
@group(0) @binding(3) var<storage, read> linearLookup: array<vec2u>;
@group(0) @binding(4) var<storage, read_write> totals: array<atomic<u32>>;

const countFields = 44u;
const bins = 256u;
const lanes = 128u;
const groupPixels = lanes * 4u;
var<workgroup> groupCounts: array<atomic<u32>, countFields>;
var<workgroup> groupBins: array<atomic<u32>, bins>;

fn sourcePixel(at: vec2u) -> vec4u {
  let packed = pixels[at.y * params.source.x + at.x];
  return (vec4u(packed) >> vec4u(0, 8, 16, 24)) & vec4u(255);
}

fn inside(at: vec2u, alpha: u32) -> bool {
  return all(at >= params.region.xy) && all(at < params.region.zw) &&
    alpha != 0u && ((params.options.z & 4u) == 0u || alpha == 255u);
}

fn atLeast(value: vec2u, limit: vec2u) -> bool {
  return value.x > limit.x || (value.x == limit.x && value.y >= limit.y);
}

fn ordered(value: f32) -> u32 {
  let bits = bitcast<u32>(value);
  return select(bits ^ 0x80000000u, ~bits, (bits & 0x80000000u) != 0u);
}

fn fromOrdered(value: u32) -> f32 {
  return bitcast<f32>(select(~value, value ^ 0x80000000u, value >= 0x80000000u));
}

fn metric(sample: Measurement) -> f32 {
  if (params.options.x == 1u) {
    let linear = f32(sample.linear.x) * 0x1p-28 + f32(sample.linear.y) * 0x1p-52;
    return log2(linear / params.detail.y);
  }
  return f32(sample.signal) / 25500.0;
}

fn blackStop(sample: Measurement) -> bool {
  return params.options.x == 1u && all(sample.linear == vec2u(0u));
}

fn zebra(signal: u32, rule: vec4u) -> bool {
  let insideRange = signal >= rule.y && signal < rule.z;
  return (rule.x == 1u && insideRange) || (rule.x == 2u && !insideRange);
}

fn measure(at: vec2u, rgba: vec4u) -> Measurement {
  var result = Measurement(0u, vec2u(0u), 0u, -1);
  if (!inside(at, rgba.a)) { return result; }

  result.flags = 1u;
  result.signal = 2126u * rgba.r + 7152u * rgba.g + 722u * rgba.b;
  var value = vec2u(result.signal, 0u);
  if (params.options.x == 1u) {
    let sum = linearLookup[rgba.r] + linearLookup[256u + rgba.g] + linearLookup[512u + rgba.b];
    result.linear = vec2u(sum.x + (sum.y >> 24u), sum.y & 0xffffffu);
    value = result.linear;
  }
  for (var zone = 0u; zone < params.options.y; zone++) {
    if (atLeast(value, rules.zones[zone].low) && !atLeast(value, rules.zones[zone].high)) {
      result.zone = i32(zone);
      break;
    }
  }
  if (params.options.x == 2u) {
    if (zebra(result.signal, rules.zebras[0])) { result.flags |= 2u; }
    if (zebra(result.signal, rules.zebras[1])) { result.flags |= 4u; }
  }
  let high = rgba.rgb >= vec3u(rules.channels.x);
  let low = rgba.rgb < vec3u(rules.channels.y);
  result.flags |= dot(vec3u(high), vec3u(8u, 16u, 32u)) | dot(vec3u(low), vec3u(64u, 128u, 256u));
  return result;
}

fn indexPosition(index: u32, width: u32) -> vec2u {
  return params.region.xy + vec2u(index % width, index / width);
}

fn accumulate(sample: Measurement) {
  if (sample.flags == 0u) { return; }
  atomicAdd(&groupCounts[0], 1u);
  if (blackStop(sample)) {
    atomicAdd(&groupCounts[2], 1u);
  } else {
    let value = metric(sample);
    let key = ordered(value);
    atomicAdd(&groupCounts[1], 1u);
    atomicMin(&groupCounts[15], key);
    atomicMax(&groupCounts[16], key);
    atomicAdd(&groupCounts[17], u32(round((value + 32.0) * 1024.0)));
  }
  if (params.options.x == 1u) {
    if (!atLeast(sample.linear, rules.zebras[0].xy)) { atomicAdd(&groupCounts[3], 1u); }
    if (atLeast(sample.linear, rules.zebras[0].zw)) { atomicAdd(&groupCounts[4], 1u); }
  }
  if (sample.zone >= 0) { atomicAdd(&groupCounts[20u + u32(sample.zone)], 1u); }
  for (var flag = 1u; flag <= 8u; flag++) {
    if ((sample.flags & (1u << flag)) != 0u) { atomicAdd(&groupCounts[4u + flag], 1u); }
  }
  if ((sample.flags & 56u) != 0u) { atomicAdd(&groupCounts[13], 1u); }
  if ((sample.flags & 56u) == 56u) { atomicAdd(&groupCounts[14], 1u); }
}

@compute @workgroup_size(lanes)
fn statistics(@builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) group: vec3u,
    @builtin(num_workgroups) groups: vec3u) {
  if (lane == 0u) { atomicStore(&groupCounts[15], 0xffffffffu); }
  workgroupBarrier();
  let regionWidth = params.region.z - params.region.x;
  let regionSize = regionWidth * (params.region.w - params.region.y);
  let start = (group.y * groups.x + group.x) * groupPixels + lane;
  for (var index = start; index < min(start + groupPixels, regionSize); index += lanes) {
    let at = indexPosition(index, regionWidth);
    accumulate(measure(at, sourcePixel(at)));
  }
  workgroupBarrier();
  if (lane >= countFields) { return; }
  let value = atomicLoad(&groupCounts[lane]);
  if (lane == 15u) { atomicMin(&totals[lane], value); }
  else if (lane == 16u) { atomicMax(&totals[lane], value); }
  else if (value != 0u) {
    let previous = atomicAdd(&totals[lane], value);
    if (lane == 17u && previous > 0xffffffffu - value) { atomicAdd(&totals[18], 1u); }
  }
}

@compute @workgroup_size(lanes)
fn distribution(@builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) group: vec3u,
    @builtin(num_workgroups) groups: vec3u) {
  let minimum = fromOrdered(atomicLoad(&totals[15]));
  let maximum = fromOrdered(atomicLoad(&totals[16]));
  let step = select((maximum - minimum) / f32(bins), 1.0, maximum == minimum);
  let regionWidth = params.region.z - params.region.x;
  let regionSize = regionWidth * (params.region.w - params.region.y);
  let start = (group.y * groups.x + group.x) * groupPixels + lane;
  for (var index = start; index < min(start + groupPixels, regionSize); index += lanes) {
    let at = indexPosition(index, regionWidth);
    let sample = measure(at, sourcePixel(at));
    if (sample.flags != 0u && !blackStop(sample)) {
      let bin = min(bins - 1u, u32(max(0.0, (metric(sample) - minimum) / step)));
      atomicAdd(&groupBins[bin], 1u);
    }
  }
  workgroupBarrier();
  for (var bin = lane; bin < bins; bin += lanes) {
    let count = atomicLoad(&groupBins[bin]);
    if (count != 0u) { atomicAdd(&totals[countFields + bin], count); }
  }
}

fn rgb8(packed: u32) -> vec3f {
  return vec3f((vec3u(packed) >> vec3u(16, 8, 0)) & vec3u(255));
}

@vertex fn vertex(@builtin(vertex_index) vertexIndex: u32) -> @builtin(position) vec4f {
  let points = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(points[vertexIndex], 0.0, 1.0);
}

fn stripe(position: i32, phase: f32) -> bool {
  let location = f32(position) * params.style.w + phase;
  let width = params.style.y;
  return (location - floor(location / width) * width) < width * params.style.z;
}

@fragment fn overlay(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let screen = vec2u(position.xy);
  let at = ((screen * 2u + 1u) * params.source) / (params.outputSize * 2u);
  let rgba = sourcePixel(at);
  var color = vec3f(rgba.rgb);
  if ((params.options.z & 1u) != 0u) {
    let sample = measure(at, rgba);
    if ((sample.flags & 1u) != 0u) {
      var paint = sample.zone >= 0;
      var tint = vec3f(0.0);
      if (paint) { tint = rgb8(rules.zones[u32(sample.zone)].color); }
      let x = i32(screen.x);
      let y = i32(screen.y);
      if ((sample.flags & 2u) != 0u && stripe(x + y, params.detail.x)) {
        tint = rgb8(rules.zebras[0].w);
        paint = true;
      }
      if ((sample.flags & 4u) != 0u && stripe(x - y, -params.detail.x)) {
        tint = rgb8(rules.zebras[1].w);
        paint = true;
      }
      if ((params.options.z & 2u) != 0u && (sample.flags & 56u) != 0u &&
          ((x + y) % 6 == 0 || (x - y) % 6 == 0)) {
        tint = vec3f(255.0, 86.0, 63.0);
        paint = true;
      }
      if ((params.options.z & 8u) != 0u) {
        color = vec3f(f32(sample.signal) / 10000.0);
      }
      if (paint) { color = mix(color, tint, params.style.x); }
    }
  }
  let alpha = f32(rgba.a) / 255.0;
  return vec4f(round(color) / 255.0 * alpha, alpha);
}
