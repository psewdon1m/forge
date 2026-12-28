
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { AssetFormat, AssetSelection, AudioScopeData, OscilloscopeData } from './project-api';

export const audioFormats = ['wav', 'mp3', 'flac', 'aac', 'm4a'];
export function audioScopeFormat(format: AssetFormat) {
  return audioFormats.includes(format) || ['mp4', 'mov', 'mkv', 'webm'].includes(format);
}

export type AudioScopeSource = AssetSelection & { name: string };
export type AudioMeasurement = Omit<AudioScopeData, 'spectrum' | 'envelope'> & {
  spectrum: Int16Array;
  envelope: Float32Array;
};
type Result = { data?: AudioMeasurement; error?: string };
export type OscilloscopeSegment = Omit<OscilloscopeData, 'samples'> & { samples: Float32Array };
type SegmentResult = { data?: OscilloscopeSegment; error?: string };
const cache = new Map<string, Promise<Result>>();
const segments = new Map<string, Promise<SegmentResult>>();
const positions = new Map<string, number>();
const listeners = new Map<string, Set<() => void>>();
export type SpectrumChannel = 'left' | 'right' | 'power' | 'mid' | 'side' | 'overlay';
type SpectrumSettings = { fftSize: number; channel: SpectrumChannel; linear: boolean };
const spectralDefaults: SpectrumSettings = { fftSize: 4096, channel: 'power', linear: false };
const spectralSettings = new Map<string, SpectrumSettings>();
const spectralListeners = new Set<() => void>();

export function useSpectrumSettings(source?: AudioScopeSource) {
  const key = source && keyOf(source);
  const current = useSyncExternalStore(
    listener => { spectralListeners.add(listener); return () => spectralListeners.delete(listener); },
    () => (key && spectralSettings.get(key)) || spectralDefaults,
  );
  return [current, (change: Partial<SpectrumSettings>) => {
    if (!key) return;
    spectralSettings.set(key, { ...current, ...change });
    if (spectralSettings.size > 128) spectralSettings.delete(spectralSettings.keys().next().value!);
    for (const listener of spectralListeners) listener();
  }] as const;
}

function keyOf({ projectId, versionId }: AssetSelection) {
  return projectId + ':' + versionId;
}

export function publishAudioPosition(projectId: string, versionId: string, time: number) {
  if (!Number.isFinite(time)) return;
  const key = projectId + ':' + versionId;
  if (positions.get(key) === time) return;
  positions.delete(key);
  positions.set(key, time);
  if (positions.size > 256) {
    const idle = Array.from(positions.keys()).find(id => !listeners.has(id));
    if (idle) positions.delete(idle);
  }
  for (const listener of listeners.get(key) ?? []) listener();
}

export function useAudioPosition(source: AudioScopeSource | undefined, active: boolean) {
  const key = source && keyOf(source);
  const subscribe = useCallback((listener: () => void) => {
    if (!key || !active) return () => {};
    let callbacks = listeners.get(key);
    if (!callbacks) listeners.set(key, callbacks = new Set());
    callbacks.add(listener);
    return () => {
      callbacks.delete(listener);
      if (!callbacks.size) listeners.delete(key);
    };
  }, [key, active]);
  return useSyncExternalStore(subscribe, () => key ? positions.get(key) ?? 0 : 0);
}

export function decodeAudioMeasurement(data: AudioScopeData): AudioMeasurement {
  return {
    ...data,
    spectrum: new Int16Array(base64Buffer(data.spectrum)),
    envelope: new Float32Array(base64Buffer(data.envelope)),
  };
}

export function base64Buffer(value: string) {
  const bytes = Uint8Array as typeof Uint8Array & { fromBase64?: (encoded: string) => Uint8Array<ArrayBuffer> };
  return (bytes.fromBase64?.(value) ?? Uint8Array.from(atob(value), char => char.charCodeAt(0))).buffer;
}

export function useOscilloscopeSegment(source: AudioScopeSource | undefined, active: boolean, time: number) {
  const { projectId, nodeId, versionId } = source ?? {};
  const key = source && keyOf(source);
  const second = Math.max(0, Math.floor(time));
  const prefetch = time - second >= .55;
  const [result, setResult] = useState<{ key: string; second: number; value: SegmentResult }>();
  useEffect(() => {
    const api = window.forge?.project;
    if (!api || !active || !key || !projectId || !nodeId || !versionId) return;
    let current = true;
    const read = (at: number) => {
      const segmentKey = key + ':' + at;
      let request = segments.get(segmentKey);
      if (!request) {
        request = api.oscilloscopeSegment({ projectId, nodeId, versionId, second: at }).then(reply => reply.ok ? {
          data: { ...reply.value, samples: new Float32Array(base64Buffer(reply.value.samples)) },
        } : { error: reply.error.message }).catch(() => ({ error: 'Could not read the audio samples.' }));
        segments.set(segmentKey, request);
        if (segments.size > 8) segments.delete(segments.keys().next().value!);
        void request.then(reply => { if (reply.error && segments.get(segmentKey) === request) segments.delete(segmentKey); });
      }
      return request;
    };
    const load = () => void read(second).then(value => {
      if (!current) return;
      setResult({ key, second, value });
      if (prefetch && value.data && second + 1 < value.data.duration) void read(second + 1);
    });
    // Buffered samples are immediate. A short delay coalesces slider drags into one read.
    const timer = segments.has(key + ':' + second) ? (load(), undefined) : setTimeout(load, 24);
    return () => { current = false; clearTimeout(timer); };
  }, [active, key, projectId, nodeId, versionId, second, prefetch]);
  if (result?.key !== key) return undefined;
  if (result?.second === second) return result.value;
  // Retain the trace while the next segment loads.
  return result?.value.data ? { data: result.value.data } : undefined;
}

export function useAudioMeasurement(source: AudioScopeSource | undefined, active: boolean, fftSize: number): (Result & { pending?: boolean }) | undefined {
  const { projectId, nodeId, versionId } = source ?? {};
  const sourceKey = source && keyOf(source);
  const key = sourceKey && sourceKey + ':' + fftSize;
  const [result, setResult] = useState<{ key: string; sourceKey: string; value: Result }>();
  useEffect(() => {
    const api = window.forge?.project;
    if (!api || !active || !key || !sourceKey || !projectId || !nodeId || !versionId) return;
    let current = true;
    let request = cache.get(key);
    if (!request) {
      request = api.audioScope({ projectId, nodeId, versionId, fftSize }).then(reply =>
        reply.ok ? { data: decodeAudioMeasurement(reply.value) } : { error: reply.error.message }
      ).catch(() => ({ error: 'Could not analyze the audio track.' }));
      void request.then(reply => { if (reply.error && cache.get(key) === request) cache.delete(key); });
    }
    cache.delete(key);
    cache.set(key, request);
    if (cache.size > 5) cache.delete(cache.keys().next().value!);
    void request.then(value => { if (current) setResult({ key, sourceKey, value }); });
    return () => { current = false; };
  }, [active, key, sourceKey, projectId, nodeId, versionId, fftSize]);
  if (result?.key === key) return result?.value;
  return result?.sourceKey === sourceKey && result?.value.data ? { data: result.value.data, pending: true } : undefined;
}
