/// <reference types="@webgpu/types" />

import { accumulateScopes, maxColumns, measurementKinds, pixelRegion, scopeLayout, unpackScopes,
  type MeasureKind, type PixelRegion, type Region, type ScopeAnalysis, type ScopePixels } from './scope-analysis';
import shader from './scope-gpu.wgsl?raw';
import { requestScopeDevice, scopeAccelerationVersion, subscribeScopeAcceleration } from './scope-device';
export { scopeAccelerationVersion, setScopeAcceleration, subscribeScopeAcceleration } from './scope-device';

type Result = { analysis: ScopeAnalysis; backend: 'cpu' | 'gpu' };
type Request = { kind: MeasureKind; resolve: (value: Result) => void; reject: (reason: unknown) => void };
type RegionRequests = { results: Map<MeasureKind, Promise<Result>>; pending?: Request[] };
const chunkPixels = 4 * 1024 * 1024;

class ScopeGpu {
  private input?: GPUBuffer;
  private readonly counts: GPUBuffer;
  private readonly readback: GPUBuffer;
  private readonly params: GPUBuffer;
  busy = false;

  constructor(private readonly device: GPUDevice, private readonly pipeline: GPUComputePipeline) {
    const allocation = scopeLayout(maxColumns, new Set(measurementKinds)).size * 4;
    this.counts = device.createBuffer({ size: allocation,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    this.readback = device.createBuffer({ size: allocation, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    this.params = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  async measure(pixels: ScopePixels, requested: Set<MeasureKind>, region: PixelRegion) {
    const { width, data } = pixels;
    const { columns, size } = scopeLayout(width, requested);
    const count = size * 4;
    const capacity = Math.min(chunkPixels * 4, data.byteLength);
    if (!this.input || this.input.size < capacity) {
      this.input?.destroy();
      this.input = this.device.createBuffer({ size: capacity, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    }
    const { device } = this;
    const flags = measurementKinds.reduce((bits, kind, i) => bits | (requested.has(kind) ? 1 << i : 0), 0);
    const params = new Uint32Array([width, columns, flags, 0, region.left, region.top, region.right, region.bottom, 0, 0, 0, 0]);
    const bindings = device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0), entries: [this.input, this.counts, this.params].map(
        (buffer, binding) => ({ binding, resource: { buffer } })),
    });
    // Keep uploads within the binding and dispatch limits while accumulating every source pixel.
    for (let offset = 0; offset < data.length; offset += capacity) {
      const bytes = Math.min(capacity, data.length - offset);
      params[8] = offset / 4;
      params[9] = bytes / 4;
      device.queue.writeBuffer(this.input, 0, new Uint8Array(data.buffer, data.byteOffset + offset, bytes));
      device.queue.writeBuffer(this.params, 0, params);
      const encoder = device.createCommandEncoder();
      if (offset === 0) encoder.clearBuffer(this.counts, 0, count);
      const pass = encoder.beginComputePass();
      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, bindings);
      pass.dispatchWorkgroups(Math.ceil(bytes / 4 / 128));
      pass.end();
      if (offset + bytes === data.length) encoder.copyBufferToBuffer(this.counts, 0, this.readback, 0, count);
      device.queue.submit([encoder.finish()]);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([this.readback.mapAsync(GPUMapMode.READ, 0, count),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('GPU readback timed out')), 8000); })]);
      const bins = new Uint32Array(this.readback.getMappedRange(0, count)).slice();
      return unpackScopes(bins, width, requested);
    } finally {
      clearTimeout(timer);
      this.readback.unmap();
    }
  }

  destroy() {
    this.input?.destroy();
    this.counts.destroy();
    this.readback.destroy();
    this.params.destroy();
  }
}

let initialization: Promise<void> | undefined;
let gpu: ScopeGpu | undefined;
let frames = new WeakMap<ScopePixels, Map<string, RegionRequests>>();
subscribeScopeAcceleration(() => {
  gpu?.destroy();
  gpu = undefined;
  initialization = undefined;
  frames = new WeakMap();
});

export function prepareScopeAcceleration() { void warmup(); }

function warmup() {
  const requestedGeneration = scopeAccelerationVersion();
  return initialization ??= (async () => {
    const device = await requestScopeDevice();
    if (!device) return;
    const module = device.createShaderModule({ code: shader });
    const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'measure' } });
    if (scopeAccelerationVersion() === requestedGeneration) gpu = new ScopeGpu(device, pipeline);
  })().catch(() => {});
}

let worker: Worker | undefined;
let sequence = 0;
const waiting = new Map<number, {
  resolve: (value: Uint32Array) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}>();

function resetScopeWorker(error: unknown) {
  worker?.terminate();
  worker = undefined;
  for (const job of waiting.values()) {
    clearTimeout(job.timer);
    job.reject(error);
  }
  waiting.clear();
}

function measureCpu(pixels: ScopePixels, kinds: Set<MeasureKind>, region: PixelRegion) {
  try {
    if (!worker) {
      worker = new Worker(new URL('./scope-worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => {
        const job = waiting.get(data.id);
        waiting.delete(data.id);
        clearTimeout(job?.timer);
        if (data.error) job?.reject(new Error('The scope could not be analyzed.'));
        else job?.resolve(data.counts);
      };
      worker.onerror = resetScopeWorker;
      worker.onmessageerror = resetScopeWorker;
    }
    const activeWorker = worker;
    return new Promise<Uint32Array>((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => resetScopeWorker(new Error('Scope analysis timed out.')), 8_000);
      waiting.set(id, { resolve, reject, timer });
      try {
        activeWorker.postMessage({ id, pixels, kinds: [...kinds], region });
      } catch (error) {
        waiting.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  } catch {
    return Promise.resolve(accumulateScopes(pixels, kinds, region));
  }
}

async function measure(pixels: ScopePixels, region: PixelRegion, batch: Request[]) {
  const kinds = new Set(batch.map(({ kind }) => kind));
  const eligible = pixels.width * pixels.height >= 65_536 && (kinds.size !== 1 || !kinds.has('histogram'));
  if (eligible && !gpu) {
    const init = warmup();
    if (init) {
      let timeout;
      await Promise.race([init, new Promise(resolve => { timeout = setTimeout(resolve, 250); })]);
      clearTimeout(timeout);
    }
  }
  const renderer = gpu;
  if (eligible && renderer && !renderer.busy) {
    renderer.busy = true;
    try {
      const results = await renderer.measure(pixels, kinds, region);
      for (const { kind, resolve } of batch) resolve({ analysis: results.get(kind)!, backend: 'gpu' });
      return;
    } catch {
      if (gpu === renderer) gpu = undefined;
      renderer.destroy();
    } finally {
      renderer.busy = false;
    }
  }
  try {
    const results = unpackScopes(await measureCpu(pixels, kinds, region), pixels.width, kinds);
    for (const { kind, resolve } of batch) resolve({ analysis: results.get(kind)!, backend: 'cpu' });
  } catch (error) {
    try {
      const results = unpackScopes(accumulateScopes(pixels, kinds, region), pixels.width, kinds);
      for (const { kind, resolve } of batch) resolve({ analysis: results.get(kind)!, backend: 'cpu' });
    } catch {
      for (const { reject } of batch) reject(error);
    }
  }
}

export function requestScopeAnalysis(kind: MeasureKind, pixels: ScopePixels, selection?: Region): Promise<Result> {
  const region = pixelRegion(pixels, selection);
  const key = [region.left, region.top, region.right, region.bottom].join(',');
  let regions = frames.get(pixels);
  if (!regions) { regions = new Map(); frames.set(pixels, regions); }
  let entry = regions.get(key);
  if (!entry) {
    if (regions.size >= 4) regions.delete(regions.keys().next().value!);
    entry = { results: new Map() };
    regions.set(key, entry);
  }
  const cached = entry;
  const existing = cached.results.get(kind);
  if (existing) return existing;
  const result = new Promise<Result>((resolve, reject) => {
    if (cached.pending) cached.pending.push({ kind, resolve, reject });
    else {
      const batch = [{ kind, resolve, reject }];
      cached.pending = batch;
      queueMicrotask(() => {
        cached.pending = undefined;
        void measure(pixels, region, batch);
      });
    }
  });
  cached.results.set(kind, result);
  void result.catch(() => cached.results.delete(kind));
  return result;
}
