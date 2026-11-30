
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { AssetFormat, AssetSelection, AudioScopeData } from './project-api';

export const audioFormats = ['wav', 'mp3', 'flac', 'aac', 'm4a'];
export function audioScopeFormat(format: AssetFormat) {
  return audioFormats.includes(format) || ['mp4', 'mov', 'mkv', 'webm'].includes(format);
}

export type AudioScopeSource = AssetSelection & { name: string };
export type AudioMeasurement = Omit<AudioScopeData, 'spectrum' | 'envelope'> & {
  spectrum: Uint8Array;
  envelope: Int16Array;
};
type Result = { data?: AudioMeasurement; error?: string };
const cache = new Map<string, Promise<Result>>();
const positions = new Map<string, number>();
const listeners = new Map<string, Set<() => void>>();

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

function decode(data: AudioScopeData): AudioMeasurement {
  return {
    ...data,
    spectrum: Uint8Array.from(atob(data.spectrum), char => char.charCodeAt(0)),
    envelope: new Int16Array(Uint8Array.from(atob(data.envelope), char => char.charCodeAt(0)).buffer),
  };
}

export function useAudioMeasurement(source: AudioScopeSource | undefined, active: boolean) {
  const { projectId, nodeId, versionId } = source ?? {};
  const key = source && keyOf(source);
  const [result, setResult] = useState<{ key: string; value: Result }>();
  useEffect(() => {
    const api = window.forge?.project;
    if (!api || !active || !key || !projectId || !nodeId || !versionId) return;
    let current = true;
    let request = cache.get(key);
    if (!request) {
      request = api.audioScope({ projectId, nodeId, versionId }).then(reply =>
        reply.ok ? { data: decode(reply.value) } : { error: reply.error.message }
      ).catch(() => ({ error: 'Could not analyze the audio track.' }));
      cache.set(key, request);
      if (cache.size > 32) cache.delete(cache.keys().next().value!);
      void request.then(reply => { if (reply.error && cache.get(key) === request) cache.delete(key); });
    }
    void request.then(value => { if (current) setResult({ key, value }); });
    return () => { current = false; };
  }, [active, key, projectId, nodeId, versionId]);
  return result?.key === key ? result?.value : undefined;
}
