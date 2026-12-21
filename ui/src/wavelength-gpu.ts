import { requestScopeDevice, scopeAccelerationVersion, subscribeScopeAcceleration, withGpuDeadline } from './scope-device';
import { visitWavelengthSamples, wavelengthBins, wavelengthByDirection, wavelengthClass, wavelengthColor,
  wavelengthDefaults, wavelengthDistribution, wavelengthLinear, wavelengthSampleLimit,
  type WavelengthDistribution, type WavelengthOptions } from './wavelength-analysis';
import { measureExactWavelengths } from './wavelength-work';
import shader from './wavelength-gpu.wgsl?raw';

type Distribution = WavelengthDistribution;
type Measurement = { distribution: Distribution; backend: 'cpu' | 'gpu' };
const largeFramePixels = 3840 * 2160;
const corrections = wavelengthBins + 5;
const correctionLimit = 16_384;
const resultBytes = (corrections + correctionLimit) * 4;

export class WavelengthGpu {
  busy = false;
  private readonly samples = new Uint32Array(wavelengthSampleLimit);
  private readonly input: GPUBuffer;
  private readonly result: GPUBuffer;
  private readonly readback: GPUBuffer;
  private readonly bindings: GPUBindGroup;

  constructor(private readonly device: GPUDevice, private readonly pipeline: GPUComputePipeline) {
    const upload = (data: Float32Array<ArrayBuffer> | Int32Array<ArrayBuffer>) => {
      const buffer = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(buffer, 0, data);
      return buffer;
    };
    this.input = device.createBuffer({ size: this.samples.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.result = device.createBuffer({ size: resultBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    this.readback = device.createBuffer({ size: resultBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const entries = [this.input, upload(Float32Array.from(wavelengthLinear)), upload(Int32Array.from(wavelengthByDirection)), this.result]
      .map((buffer, binding) => ({ binding, resource: { buffer } }));
    this.bindings = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
  }

  async measure(pixels: ImageData): Promise<Distribution | undefined> {
    this.busy = true;
    const { device } = this;
    try {
      const size = pixels.width * pixels.height;
      const data = new Uint32Array(pixels.data.buffer, pixels.data.byteOffset, size);
      let sample = 0;
      const population = visitWavelengthSamples(pixels, 'preview', undefined, index => {
        this.samples[sample++] = data[index];
      });
      device.queue.writeBuffer(this.input, 0, this.samples);
      const encoder = device.createCommandEncoder();
      encoder.clearBuffer(this.result);
      const pass = encoder.beginComputePass();
      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, this.bindings);
      pass.dispatchWorkgroups(this.samples.length / 128);
      pass.end();
      encoder.copyBufferToBuffer(this.result, 0, this.readback, 0, resultBytes);
      device.queue.submit([encoder.finish()]);
      await withGpuDeadline(this.readback.mapAsync(GPUMapMode.READ), 250, 'Wavelength GPU analysis timed out.');
      const values = new Uint32Array(this.readback.getMappedRange());
      const count = values[corrections - 1];
      if (count > correctionLimit) return undefined;
      const counts = values.slice(0, wavelengthBins);
      let neutral = values[wavelengthBins], purple = values[wavelengthBins + 1];
      let undefinedCount = values[wavelengthBins + 2];
      const excluded = values[wavelengthBins + 3];
      for (const color of values.subarray(corrections, corrections + count)) {
        const { bin } = wavelengthColor(color & 255, color >>> 8 & 255, color >>> 16 & 255);
        if (bin === wavelengthClass.neutral) neutral++;
        else if (bin === wavelengthClass.purple) purple++;
        else if (bin === wavelengthClass.undefined) undefinedCount++;
        else counts[bin]++;
      }
      const spectral = counts.reduce((sum, value) => sum + value, 0);
      return { ...population, counts, spectral, neutral, purple, undefinedCount, excluded, weights: undefined, weightTotal: 0 };
    } finally {
      this.readback.unmap();
      this.busy = false;
    }
  }
}

let renderer: WavelengthGpu | undefined;
let initialization: Promise<WavelengthGpu | undefined> | undefined;
let cached = new WeakMap<ImageData, Promise<Measurement>>();
let cpuMs = 0;
let trials = 0;
let wins = 0;
let losses = 0;
let useGpu = false;
let rejected = false;

subscribeScopeAcceleration(() => {
  renderer = undefined;
  initialization = undefined;
  cached = new WeakMap();
  cpuMs = trials = wins = losses = 0;
  useGpu = rejected = false;
});

export function prepareWavelengthGpu() {
  const generation = scopeAccelerationVersion();
  return initialization ??= (async () => {
    const device = await requestScopeDevice();
    if (!device) return undefined;
    const pipeline = await device.createComputePipelineAsync({
      layout: 'auto', compute: { module: device.createShaderModule({ code: shader }), entryPoint: 'wavelength' },
    });
    if (scopeAccelerationVersion() !== generation) return undefined;
    return renderer = new WavelengthGpu(device, pipeline);
  })().catch(() => undefined);
}

function sameDistribution(left: Distribution, right: Distribution) {
  return left.total === right.total && left.neutral === right.neutral && left.purple === right.purple &&
    left.undefinedCount === right.undefinedCount && left.excluded === right.excluded &&
    left.counts.every((value, index) => value === right.counts[index]);
}

async function analyze(pixels: ImageData): Promise<Measurement> {
  if (pixels.width * pixels.height < largeFramePixels || rejected) {
    return { distribution: wavelengthDistribution(pixels), backend: 'cpu' };
  }
  if (!renderer) void prepareWavelengthGpu();
  const gpu = renderer;
  const generation = scopeAccelerationVersion();
  if (!gpu || gpu.busy || !useGpu) {
    const start = performance.now();
    const distribution = wavelengthDistribution(pixels);
    const elapsed = performance.now() - start;
    cpuMs = cpuMs ? cpuMs * .75 + elapsed * .25 : elapsed;
    if (gpu && !gpu.busy && trials < 3) {
      const started = performance.now();
      void gpu.measure(pixels).then(candidate => {
        if (generation !== scopeAccelerationVersion()) return;
        if (!candidate || !sameDistribution(candidate, distribution)) {
          rejected = true;
          return;
        }
        trials++;
        if (performance.now() - started < cpuMs * .9) wins++;
        if (trials === 3) {
          useGpu = wins >= 2;
          rejected = !useGpu;
        }
      }, error => {
        if (generation !== scopeAccelerationVersion()) return;
        rejected = true;
        console.debug('Wavelength Monitor · CPU fallback during WebGPU calibration', error);
      });
    }
    return { distribution, backend: 'cpu' };
  }
  const start = performance.now();
  try {
    const distribution = await gpu.measure(pixels);
    if (generation === scopeAccelerationVersion()) {
      losses = !distribution || performance.now() - start >= cpuMs ? losses + 1 : 0;
      if (losses >= 3) rejected = true;
      else if (distribution) return { distribution, backend: 'gpu' };
    }
  } catch (error) {
    if (generation === scopeAccelerationVersion()) rejected = true;
    console.debug('Wavelength Monitor · CPU fallback during WebGPU analysis', error);
  }
  return { distribution: wavelengthDistribution(pixels), backend: 'cpu' };
}

export async function requestWavelengthAnalysis(pixels: ImageData, options: WavelengthOptions = wavelengthDefaults): Promise<Measurement> {
  if (options.mode === 'exact') return { distribution: await measureExactWavelengths(pixels, options), backend: 'cpu' };
  if (options.weighting !== 'pixels' || options.region || options.neutralDistance !== wavelengthDefaults.neutralDistance ||
      options.minimumLuminance !== wavelengthDefaults.minimumLuminance) {
    return { distribution: wavelengthDistribution(pixels, options), backend: 'cpu' };
  }
  const previous = cached.get(pixels);
  if (previous) return previous;
  const request = analyze(pixels);
  cached.set(pixels, request);
  return request;
}
