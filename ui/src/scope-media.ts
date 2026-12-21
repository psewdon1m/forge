import type { AssetRef, AssetSelection } from './project-api';
import { toSrgb, type ExposurePixels, type ExposureRead } from './exposure-analysis';

export type ScopeSource = AssetSelection & { asset: Pick<AssetRef, 'name' | 'format'>; viewer?: boolean };
export type ScopeBufferSource = { key: string; family: string; name: string; read: () => Promise<ScopeFrame>;
  readFull?: () => Promise<ScopeFrame>; readExposure?: (sample: ExposureRead) => Promise<ScopeFrame> };
type ScopePixelsReply = ReturnType<NonNullable<Window['forge']>['project']['scopePixels']>;

export async function loadScopePixels(request: ScopePixelsReply): Promise<ScopeFrame> {
  const reply = await request;
  if (!reply.ok) throw Object.assign(new Error(reply.error.message), { code: reply.error.code });
  const { src } = reply.value;
  try {
    const response = await fetch(src);
    if (!response.ok) throw new Error('The source pixels are unavailable.');
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength < 8) throw new Error('The source pixels are incomplete.');
    const view = new DataView(buffer);
    const width = view.getUint32(0, true);
    const height = view.getUint32(4, true);
    const end = 8 + width * height * 4;
    if (width && height && buffer.byteLength === 16 + width * height * 16 && view.getUint32(8, false) === 0x46455831) {
      const encoding = view.getUint32(12, true);
      if (encoding < 1 || encoding > 3) throw new Error('Unknown exposure sample encoding.');
      const data = new Float32Array(buffer, 16, width * height * 4);
      const input = encoding === 1 ? 'linear' : encoding === 2 ? 'encoded' : 'native';
      const scale = Math.min(1, 960 / Math.max(width, height));
      const pixels = new ImageData(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
      for (let y = 0; y < pixels.height; y++) for (let x = 0; x < pixels.width; x++) {
        const from = 4 * (Math.floor(y * height / pixels.height) * width + Math.floor(x * width / pixels.width));
        const to = (y * pixels.width + x) * 4;
        for (let channel = 0; channel < 3; channel++) {
          const sample = data[from + channel];
          pixels.data[to + channel] = (input === 'linear' ? toSrgb(sample) : sample) * 255;
        }
        pixels.data[to + 3] = 255 * data[from + 3];
      }
      return { pixels, exposure: { width, height, data, input } };
    }
    const hasSceneRange = buffer.byteLength === end + 16 &&
      String.fromCharCode(...new Uint8Array(buffer, end, 4)) === 'FSR1';
    if (!width || !height || (buffer.byteLength !== end && !hasSceneRange)) {
      throw new Error('The source pixel dimensions are invalid.');
    }
    const sceneRange = hasSceneRange ? {
      aboveWhite: view.getUint32(end + 4, true),
      belowBlack: view.getUint32(end + 8, true),
      peak: view.getFloat32(end + 12, true),
    } : undefined;
    return { pixels: new ImageData(new Uint8ClampedArray(buffer, 8, end - 8), width, height), sceneRange };
  } finally {
    void window.forge?.project.releaseImage(src).catch(() => {});
  }
}
export type ScopeFrame = {
  pixels: ImageData;
  exposure?: ExposurePixels;
  time?: number;
  sceneRange?: { aboveWhite: number; belowBlack: number; peak: number };
};

type ScopeMedia = { frame?: ScopeFrame; error?: string };
type Entry = {
  value?: ScopeMedia;
  pending?: Promise<void>;
  playerFrame?: boolean;
  listeners: Set<() => void>;
};

const entries = new Map<string, Entry>();
let videoSources = new Set<string>();
const additionalVideoSources = new Map<string, number>();

export function trackScopeVideo(key: string) {
  additionalVideoSources.set(key, (additionalVideoSources.get(key) ?? 0) + 1);
  return () => {
    const count = (additionalVideoSources.get(key) ?? 1) - 1;
    if (count) additionalVideoSources.set(key, count);
    else additionalVideoSources.delete(key);
    const entry = entries.get(key);
    if (entry) removeUnused(key, entry);
  };
}

export function scopeMediaKey({ projectId, versionId }: AssetSelection) {
  return projectId + ':' + versionId;
}

export function updateScopeVideoSources(sources: Iterable<ScopeSource>) {
  videoSources = new Set(Array.from(sources)
    .filter(source => ['mp4', 'mov', 'webm', 'mkv'].includes(source.asset.format))
    .map(scopeMediaKey));
  for (const [key, entry] of entries) removeUnused(key, entry);
}

function removeUnused(key: string, entry: Entry) {
  if (!entry.listeners.size && !entry.pending && !tracksScopeVideo(key)) entries.delete(key);
}

export function tracksScopeVideo(key: string) {
  return videoSources.has(key) || additionalVideoSources.has(key);
}

export function getScopeMedia(key: string) {
  return entries.get(key)?.value;
}

function mediaEntry(key: string) {
  const existing = entries.get(key);
  if (existing) return existing;
  const entry: Entry = { listeners: new Set() };
  entries.set(key, entry);
  return entry;
}

export function subscribeScopeMedia(key: string, listener: () => void) {
  const entry = mediaEntry(key);
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
    removeUnused(key, entry);
  };
}

function publish(entry: Entry, value: ScopeMedia) {
  entry.value = value;
  for (const listener of entry.listeners) listener();
}

export function readScopeMedia(key: string, decode: () => Promise<ScopeFrame>) {
  const entry = mediaEntry(key);
  if (entry.value?.frame || entry.pending) return;
  const transient = new Set(['CORE_BUSY', 'PROJECT_BUSY', 'PREVIEW_SUPERSEDED', 'SOURCE_CHANGED']);
  async function decodeAvailable() {
    for (let attempt = 0; ; attempt++) {
      try { return await decode(); }
      catch (error) {
        if (entry.value?.frame) return entry.value.frame;
        if (attempt >= 4 || !entry.listeners.size || !error || typeof error !== 'object' ||
            !('code' in error) || typeof error.code !== 'string' || !transient.has(error.code)) throw error;
        await new Promise(resolve => window.setTimeout(resolve, 150 * 2 ** attempt));
      }
    }
  }
  entry.pending = decodeAvailable().then(frame => {
    if (!entry.value?.frame) publish(entry, { frame });
  }, error => {
    if (!entry.value?.frame) publish(entry, {
      error: error instanceof Error ? error.message : 'The source could not be read.',
    });
  }).finally(() => {
    entry.pending = undefined;
    removeUnused(key, entry);
  });
}

export function videoFrameTime(time: number) {
  const milliseconds = Math.round(time * 1000);
  const minutes = Math.floor(milliseconds / 60_000);
  const seconds = (Math.floor(milliseconds / 1000) % 60).toString().padStart(2, '0');
  return minutes + ':' + seconds + '.' + (milliseconds % 1000).toString().padStart(3, '0');
}

export function sampleScopeFrame(canvas: HTMLCanvasElement, source: CanvasImageSource, width: number, height: number) {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('The source could not be sampled.');
  context.clearRect(0, 0, width, height);
  context.imageSmoothingEnabled = false;
  context.drawImage(source, 0, 0);
  return context.getImageData(0, 0, width, height, { colorSpace: 'srgb' });
}

export function publishScopeVideoFrame(key: string, canvas: HTMLCanvasElement, video: HTMLVideoElement, time: number) {
  if (!tracksScopeVideo(key) || video.seeking || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
    !video.videoWidth || !video.videoHeight || !Number.isFinite(time)) return;
  const entry = mediaEntry(key);
  if (entry.playerFrame && entry.value?.frame?.time === time) return;
  try {
    const pixels = sampleScopeFrame(canvas, video, video.videoWidth, video.videoHeight);
    entry.playerFrame = true;
    publish(entry, { frame: { pixels, time } });
  } catch {
    if (!entry.value?.frame) publish(entry, { error: 'The displayed video frame could not be sampled.' });
  }
}
