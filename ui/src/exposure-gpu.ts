import { displayLinearLookup, exposureDisplayWeights, exposurePercentile, exposureRegion, monitorProfile, zebraChannels, zebraDirections,
  type ExposureKind, type ExposureSettings, type ExposureSummary } from './exposure-analysis';
import { exposureCanvasSize } from './exposure-render';
import { requestScopeDevice, scopeAccelerationVersion, subscribeScopeAcceleration, withGpuDeadline } from './scope-device';
import shader from './exposure-gpu.wgsl?raw';

const scale = 2 ** 52;
const word = 2 ** 24;
const maxFrames = 3;
const frameBudget = 96 * 1024 ** 2;
const signalEnd = 2_550_001;
const countFields = 48;
const ruleWords = 168;
const histogramBins = 256;
const statsBytes = (countFields + histogramBins) * 4;
const float = new Float32Array(1);
const bits = new Uint32Array(float.buffer);
const linearTable = new Uint32Array(3 * 256 * 2);
const kinds = { falseColor: 0, stopZone: 1, zebra: 2 } as const;
const ruleCache = new WeakMap<ExposureSettings, Map<ExposureKind, Uint32Array<ArrayBuffer>>>();

function split(value: number) {
  return [Math.floor(value / word), value % word] as const;
}

for (const [channel, weight] of exposureDisplayWeights.entries()) {
  displayLinearLookup.forEach((value, code) => {
    linearTable.set(split(Math.round(value * weight * scale)), (channel * 256 + code) * 2);
  });
}

function firstMatching(end: number, matches: (index: number) => boolean) {
  let first = 0;
  while (first < end) {
    const middle = Math.floor((first + end) / 2);
    if (matches(middle)) end = middle;
    else first = middle + 1;
  }
  return first;
}

function signalCutoff(limit: number, strict = false) {
  // The weighted sum of RGB codes is integral before converting it to IRE.
  return firstMatching(signalEnd, key => {
    const ire = Math.fround(key / 25_500);
    return strict ? ire > limit : ire >= limit;
  });
}

function stopCutoff(stop: number, gray: number, strict = false) {
  const end = 0x3f800001;
  const first = firstMatching(end, code => {
    bits[0] = code;
    const value = Math.fround(Math.log2(float[0] / gray));
    return strict ? value > stop : value >= stop;
  });
  if (!first) return split(0);
  if (first === end) return split(2 * scale);
  // The CPU rounds linear luminance to Float32 before taking log2. Move the
  // threshold to the midpoint between the two Float32 values, with ties to even.
  bits[0] = first - 1;
  const below = float[0];
  bits[0] = first;
  const midpoint = (below + float[0]) * .5 * scale;
  return split(first % 2 ? Math.floor(midpoint) + 1 : Math.ceil(midpoint));
}

function exposureRules(kind: ExposureKind, settings: ExposureSettings) {
  let cached = ruleCache.get(settings);
  if (!cached) { cached = new Map(); ruleCache.set(settings, cached); }
  const existing = cached.get(kind);
  if (existing) return existing;
  const result = new Uint32Array(ruleWords);
  const profile = monitorProfile(kind, 'display', settings);
  const cutoff = (value: number, strict = false) => kind === 'stopZone'
    ? stopCutoff(value, settings.grey, strict) : [signalCutoff(value, strict), 0];
  const packedColor = (hex: string) => Number.parseInt(hex.slice(1), 16);
  profile.zones.forEach(({ low, high, color }, index) => {
    const includeHigh = kind === 'stopZone' && index === profile.zones.length - 1;
    result.set([...cutoff(low ?? -Infinity), ...cutoff(high ?? Infinity, includeHigh), packedColor(color)], index * 6);
  });
  if (kind === 'stopZone') {
    result.set([...cutoff(settings.stopPalette[0].value), ...cutoff(settings.stopPalette.at(-1)!.value, true)], 144);
    const { black, below, above } = settings.stopSpecial;
    result.set([packedColor(black), packedColor(below), packedColor(above)], 160);
  }
  if (kind === 'zebra') settings.zebras.forEach((rule, index) => {
    if (!rule.enabled) return;
    const low = rule.mode === 'below' ? 0 : signalCutoff(rule.low);
    const high = rule.mode === 'above' ? signalEnd : signalCutoff(rule.high, true);
    result.set([rule.mode === 'outside' ? 2 : 1, low, high, packedColor(rule.color)], 144 + index * 4);
    result[156 + index] = zebraChannels.indexOf(rule.channel);
    result[158 + index] = zebraDirections.indexOf(rule.orientation);
  });
  result.set([firstMatching(256, code => code / 255 * 100 >= settings.highLimit),
    firstMatching(256, code => code / 255 * 100 > settings.lowLimit), profile.zones.length], 152);
  result.set([signalCutoff(settings.lowLimit), signalCutoff(settings.highLimit, true)], 164);
  cached.set(kind, result);
  return result;
}

export class ExposureGpu {
  private readonly contexts = new WeakSet<GPUCanvasContext>();
  private readonly frames = new Map<ImageData, GPUBuffer>();
  private bytes = 0;
  private readonly lookup: GPUBuffer;
  private readonly params: GPUBuffer;
  private readonly rules: GPUBuffer;

  constructor(private readonly device: GPUDevice, private readonly pipeline: GPURenderPipeline,
    private readonly summaryPipeline: GPUComputePipeline, private readonly distributionPipeline: GPUComputePipeline,
    private readonly format: GPUTextureFormat) {
    this.lookup = device.createBuffer({ size: linearTable.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.params = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.rules = device.createBuffer({ size: ruleWords * Uint32Array.BYTES_PER_ELEMENT, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.lookup, 0, linearTable);
    void device.lost.then(() => { this.frames.clear(); this.bytes = 0; });
  }

  private bindings(layout: GPUBindGroupLayout, input: GPUBuffer, output?: GPUBuffer) {
    const buffers = [this.params, input, this.rules, this.lookup];
    if (output) buffers.push(output);
    return this.device.createBindGroup({ layout,
      entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) });
  }

  fits(image: ImageData) {
    return image.data.byteLength <= Math.min(frameBudget, this.device.limits.maxStorageBufferBindingSize);
  }

  private source(image: ImageData) {
    const cached = this.frames.get(image);
    if (cached) {
      this.frames.delete(image);
      this.frames.set(image, cached);
      return cached;
    }
    const { byteLength, byteOffset, buffer } = image.data;
    let reused: GPUBuffer | undefined;
    while (this.frames.size >= maxFrames || this.bytes + byteLength > frameBudget) {
      const [old, data] = this.frames.entries().next().value!;
      this.bytes -= data.size;
      this.frames.delete(old);
      if (!reused && data.size === byteLength) reused = data;
      else data.destroy();
    }
    // Every use is submitted before another frame can claim this buffer. The
    // queue orders this upload after any submitted reads of the old frame.
    const input = reused ?? this.device.createBuffer({ size: byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(input, 0, new Uint8Array(buffer as ArrayBuffer, byteOffset, byteLength));
    this.frames.set(image, input);
    this.bytes += byteLength;
    return input;
  }

  async draw(canvas: HTMLCanvasElement, image: ImageData, kind: ExposureKind, settings: ExposureSettings,
    overlay: boolean, phase: number, maxEdge: number) {
    if (!this.fits(image)) throw new Error('The source exceeds the GPU buffer limit.');
    const context = canvas.getContext('webgpu');
    if (!context) throw new Error('The WebGPU preview canvas is unavailable.');
    const target = exposureCanvasSize(image, Math.min(maxEdge, this.device.limits.maxTextureDimension2D));
    if (canvas.width !== target.width) canvas.width = target.width;
    if (canvas.height !== target.height) canvas.height = target.height;

    const settingsBuffer = exposureRules(kind, settings);
    const { left, top, right, bottom } = exposureRegion(image, settings.region);
    const params = new ArrayBuffer(80);
    const flags = Number(overlay) | (Number(settings.showLimits) << 1) | (Number(settings.opaqueOnly) << 2) |
      (Number(kind === 'falseColor' && settings.background === 'gray') << 3);
    new Uint32Array(params, 0, 12).set([image.width, image.height, target.width, target.height,
      left, top, right, bottom, kinds[kind], settingsBuffer[154], flags, 0]);
    new Float32Array(params, 48).set([settings.opacity, settings.stripeWidth, settings.duty, 0, phase, settings.grey]);

    const { device } = this;
    device.pushErrorScope('out-of-memory');
    device.pushErrorScope('validation');
    try {
      if (!this.contexts.has(context)) {
        context.configure({ device, format: this.format, alphaMode: 'premultiplied', colorSpace: 'srgb' });
        this.contexts.add(context);
      }
      const bindings = this.bindings(this.pipeline.getBindGroupLayout(0), this.source(image));
      device.queue.writeBuffer(this.params, 0, params);
      device.queue.writeBuffer(this.rules, 0, settingsBuffer);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({ colorAttachments: [{
        view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store',
      }] });
      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, bindings);
      pass.draw(3);
      pass.end();
      device.queue.submit([encoder.finish()]);
    } finally {
      const [validation, allocation] = await Promise.all([device.popErrorScope(), device.popErrorScope()]);
      if (validation || allocation) throw new Error((validation ?? allocation)?.message);
    }
    await withGpuDeadline(device.queue.onSubmittedWorkDone(), 750, 'WebGPU preview timed out.');
  }

  async statistics(image: ImageData, kind: ExposureKind, settings: ExposureSettings): Promise<ExposureSummary> {
    if (!this.fits(image)) throw new Error('The source exceeds the GPU buffer limit.');
    const { device } = this;
    const rules = exposureRules(kind, settings);
    const { left, top, right, bottom } = exposureRegion(image, settings.region);
    const params = new ArrayBuffer(80);
    new Uint32Array(params, 0, 12).set([image.width, image.height, 0, 0,
      left, top, right, bottom, kinds[kind], rules[154], Number(settings.opaqueOnly) << 2, 0]);
    new Float32Array(params, 68, 1)[0] = settings.grey;
    const initial = new Uint32Array(statsBytes / 4);
    initial[15] = 0xffffffff;
    const totals = device.createBuffer({ size: statsBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    const readback = device.createBuffer({ size: statsBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    try {
      device.pushErrorScope('out-of-memory');
      device.pushErrorScope('validation');
      try {
        const input = this.source(image);
        device.queue.writeBuffer(this.params, 0, params);
        device.queue.writeBuffer(this.rules, 0, rules);
        device.queue.writeBuffer(totals, 0, initial);
        const encoder = device.createCommandEncoder();
        const groups = Math.ceil((right - left) * (bottom - top) / 512);
        const columns = Math.min(groups, 256);
        for (const pipeline of [this.summaryPipeline, this.distributionPipeline]) {
          const pass = encoder.beginComputePass();
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, this.bindings(pipeline.getBindGroupLayout(0), input, totals));
          pass.dispatchWorkgroups(columns, Math.ceil(groups / columns));
          pass.end();
        }
        encoder.copyBufferToBuffer(totals, 0, readback, 0, statsBytes);
        device.queue.submit([encoder.finish()]);
      } finally {
        const [validation, allocation] = await Promise.all([device.popErrorScope(), device.popErrorScope()]);
        if (validation || allocation) throw new Error((validation ?? allocation)?.message);
      }
      await withGpuDeadline(readback.mapAsync(GPUMapMode.READ), 750, 'WebGPU statistics timed out.');
      const data = new Uint32Array(readback.getMappedRange());
      const [valid, finite, black, underPalette, overPalette, zebraA, zebraB, highR, highG, highB, lowR, lowG, lowB,
        anyHigh, allHigh, minimum, maximum, sumLow, sumHigh] = data;
      const metric = (key: number) => {
        bits[0] = key >= 0x80000000 ? key ^ 0x80000000 : ~key;
        return float[0];
      };
      const min = finite ? metric(minimum) : null;
      const max = finite ? metric(maximum) : null;
      const histogram = finite ? Array.from(data.subarray(countFields)) : [];
      const percentile = (fraction: number) => min !== null && max !== null
        ? exposurePercentile(histogram, finite, min, max, fraction) : null;
      const regionPixels = (right - left) * (bottom - top);
      const zones = Array.from(data.subarray(20, 20 + rules[154]));
      const [signalBelow, signalAbove, boundaryLow, boundaryHigh] = data.subarray(44, countFields);
      return { valid, omitted: image.width * image.height - valid, black, underPalette, overPalette, zebras: [zebraA, zebraB],
        high: [highR, highG, highB], low: [lowR, lowG, lowB], anyHigh, allHigh, nearClip: 0, noise: 0,
        zones, min, max, sourceClipped: 0, undefinedStops: 0, signalBelow, signalAbove, boundaryLow, boundaryHigh,
        outsideRegion: image.width * image.height - regionPixels, excludedInRegion: regionPixels - valid,
        unmapped: kind === 'falseColor' ? valid - zones.reduce((sum, count) => sum + count, 0) : 0,
        mean: finite ? (sumHigh * 2 ** 32 + sumLow) / finite / 1024 - 32 : null,
        p1: percentile(.01), p50: percentile(.5), p99: percentile(.99),
        histogram, histogramRange: min !== null && max !== null ? [min, max] : [0, 0] };
    } finally {
      totals.destroy();
      readback.destroy();
    }
  }
}

let initialization: Promise<ExposureGpu | undefined> | undefined;
subscribeScopeAcceleration(() => { initialization = undefined; });

export function requestExposureGpu() {
  const generation = scopeAccelerationVersion();
  return initialization ??= (async () => {
    const device = await requestScopeDevice();
    if (!device) return undefined;
    const format = navigator.gpu.getPreferredCanvasFormat();
    const module = device.createShaderModule({ code: shader });
    const [pipeline, statistics, distribution] = await Promise.all([
      device.createRenderPipelineAsync({
        layout: 'auto', vertex: { module, entryPoint: 'vertex' }, fragment: { module, entryPoint: 'overlay', targets: [{ format }] },
      }),
      device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'statistics' } }),
      device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'distribution' } }),
    ]);
    if (scopeAccelerationVersion() === generation) return new ExposureGpu(device, pipeline, statistics, distribution, format);
  })().catch(error => {
    console.debug('Exposure Monitor · CPU fallback during WebGPU initialization', error);
    return undefined;
  });
}
