/// <reference types="@webgpu/types" />

let enabled = true;
let generation = 0;
let device: GPUDevice | undefined;
let opening: Promise<GPUDevice | undefined> | undefined;
const listeners = new Set<() => void>();

export function scopeAccelerationVersion() { return generation; }
export function scopeAccelerationEnabled() { return enabled; }

export function subscribeScopeAcceleration(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function changed() {
  generation++;
  for (const listener of listeners) listener();
}

export function setScopeAcceleration(value: boolean) {
  if (enabled === value) return;
  enabled = value;
  device?.destroy();
  device = undefined;
  opening = undefined;
  changed();
}

export function requestScopeDevice() {
  if (!enabled || !navigator.gpu) return Promise.resolve(undefined);
  const requestedGeneration = generation;
  return opening ??= (async () => {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter || adapter.info.isFallbackAdapter) return undefined;
    const next = await adapter.requestDevice();
    if (generation !== requestedGeneration) {
      next.destroy();
      return undefined;
    }
    device = next;
    void next.lost.then(() => {
      if (device !== next) return;
      device = undefined;
      opening = Promise.resolve(undefined);
      changed();
    });
    return next;
  })().catch(() => undefined);
}

export async function withGpuDeadline<T>(task: Promise<T>, timeoutMs: number, message: string) {
  let timer: number | undefined;
  try {
    return await Promise.race([task, new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error(message)), timeoutMs);
    })]);
  } finally {
    window.clearTimeout(timer);
  }
}
