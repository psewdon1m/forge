import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { Pause, Play } from 'lucide-react';
import { supportedSize } from './video-player';
import { vectorFormat, visualPreview } from './vector-preview';
import { publishAudioPosition } from './audio-scope-media';
import { MediaGuides, MediaViewControls, type MediaView, type MediaViewTool } from './media-view-tools';
import type { AssetFormat, AssetSelection, ComparisonMediaSelection, ComparisonVideoFrames, VideoFormat } from './project-api';

export type ComparisonMode = 'sideBySide' | 'horizontal' | 'vertical' | 'opacity';
export type ComparisonFile = { name: string; kind: 'image' | 'video'; selection: ComparisonMediaSelection };
export type ComparisonStageFile = ComparisonFile
  | { name: string; kind: 'image'; rendered: { src?: string; error?: string }; key: string }
  | { name: string; kind: 'image'; asset: AssetSelection & { format: AssetFormat }; key: string }
  | { name: string; kind: 'video'; asset: AssetSelection & { format: VideoFormat }; key: string };
export const comparisonModes = [
  ['sideBySide', 'Side by side'], ['horizontal', 'Horizontal split'], ['vertical', 'Vertical split'], ['opacity', 'Opacity'],
] as const;
export type ComparisonCamera = { scale: number; x: number; y: number };
export const comparisonFit: ComparisonCamera = { scale: 1, x: .5, y: .5 };
const maxComparisonScale = 64;

export function comparisonCamera(scale: number, x: number, y: number): ComparisonCamera {
  const unit = (value: number) => Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : .5;
  if (!(Number.isFinite(scale) && scale > 1)) return comparisonFit;
  return { scale: Math.min(maxComparisonScale, scale), x: unit(x), y: unit(y) };
}

function mediaSize(media: HTMLImageElement | HTMLVideoElement): [number, number] {
  return media instanceof HTMLVideoElement ? [media.videoWidth, media.videoHeight] : [media.naturalWidth, media.naturalHeight];
}

function framedMedia(stage: HTMLDivElement, target: EventTarget | null) {
  const layer = target instanceof Element && target.closest('.comparison-layer');
  const frame = layer || stage.querySelector('.comparison-layer');
  const media = frame?.querySelector<HTMLImageElement | HTMLVideoElement>('img,video');
  if (!media || !frame) return;
  const rect = frame.getBoundingClientRect();
  const [width, height] = mediaSize(media);
  if (!width || !height || !rect.width || !rect.height) return;
  const fit = Math.min(rect.width / width, rect.height / height);
  return { rect, width: width * fit, height: height * fit };
}

function setAspect(media: HTMLImageElement | HTMLVideoElement) {
  const [width, height] = mediaSize(media);
  if (width && height) media.parentElement?.style.setProperty('--comparison-aspect', String(width / height));
}

function useFile(file: ComparisonStageFile, compact: boolean, countFrames = false) {
  const [src, setSrc] = useState<string>();
  const [frames, setFrames] = useState<ComparisonVideoFrames>();
  const [error, setError] = useState('');
  const [compatible, setCompatible] = useState(false);
  const [failedMessage, setFailedMessage] = useState('');
  const thumbnail = compact && file.kind === 'image';
  const selection = 'selection' in file ? file.selection : undefined;
  const asset = 'asset' in file ? file.asset : undefined;
  const assetKey = asset && [asset.projectId, asset.nodeId, asset.versionId, asset.format].join(':');
  useEffect(() => {
    const api = window.forge?.project;
    if (!api || failedMessage || (!selection && !asset)) return;
    const controller = new AbortController();
    let active = true;
    let lease: string | undefined;
    const release = (url: string) => file.kind === 'video' ? api.videoRelease(url) : api.releaseImage(url);
    setSrc(undefined);
    setFrames(undefined);
    setError('');
    async function load() {
      try {
        const vector = asset && vectorFormat(asset.format);
        if ((selection && (thumbnail || vectorFormat(selection.format))) || vector) {
          const result = selection ? await api!.comparisonThumbnail(selection) : await api!.previewAsset(asset!);
          if (!active) return;
          if (!result.ok) { setError(result.error.message); return; }
          const image = await visualPreview(result.value, controller.signal, compact ? 384 : 1536);
          if (active && image) setSrc(image);
          else if (active) setError((selection ?? asset)?.format === 'eps' ? 'EPS preview needs Ghostscript or embedded TIFF artwork.' : 'Image unavailable.');
          return;
        }
        const playback = { compatibility: compatible ? 'playback' as const : undefined, countFrames: countFrames && file.kind === 'video' };
        const result = selection ? await api!.comparisonMediaOpen({ ...selection, ...playback })
          : 'asset' in file && file.kind === 'video' ? await api!.videoOpen({ ...file.asset, ...playback, inline: true })
          : await api!.viewerAsset(asset!);
        if (!result.ok) {
          if (active) setError(result.error.message);
          return;
        }
        if (!active) { await release(result.value.src); return; }
        lease = result.value.src;
        const frames = 'frames' in result.value ? result.value.frames : undefined;
        setFrames(frames && { ...frames, estimated: frames.estimated ?? false });
        setSrc(lease);
      } catch {
        if (active) setError('Media unavailable.');
      }
    }
    void load();
    return () => {
      active = false;
      controller.abort();
      if (lease) void release(lease).catch(() => {});
    };
  }, [assetKey, compact, compatible, countFrames, failedMessage, file.kind, selection, thumbnail]);
  if ('rendered' in file) return { ...file.rendered, frames: undefined, failed() {} };
  return { src, frames, error: failedMessage || error, failed(message?: string) {
    if (file.kind === 'video' && !compatible) setCompatible(true);
    else setFailedMessage(message ?? 'Media could not be decoded.');
    setSrc(undefined);
  } };
}

function Divider({ mode, amount, onAmount, compact }: {
  mode: 'horizontal' | 'vertical'; amount: number; onAmount: (amount: number) => void; compact: boolean;
}) {
  const horizontal = mode === 'horizontal';
  const style = horizontal ? { top: amount + '%' } : { left: amount + '%' };
  const change = (value: number) => onAmount(Math.round(Math.max(0, Math.min(100, value))));
  function point(event: PointerEvent<HTMLDivElement>) {
    const area = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!area?.width || !area.height) return;
    change(horizontal ? (event.clientY - area.top) * 100 / area.height : (event.clientX - area.left) * 100 / area.width);
  }
  const className = 'comparison-divider comparison-divider-' + mode;
  if (compact) return <div className={className} style={style} aria-hidden />;
  return <div className={className} style={style} role="slider" tabIndex={0} aria-label={horizontal ? 'Horizontal divider' : 'Vertical divider'}
    aria-valuenow={amount} aria-valuemin={0} aria-valuemax={100} aria-orientation={horizontal ? 'vertical' : 'horizontal'}
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      point(event);
    }} onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) point(event); }}
    onKeyDown={event => {
      const step = event.shiftKey ? 10 : 1;
      const increase = horizontal ? 'ArrowDown' : 'ArrowRight';
      const decrease = horizontal ? 'ArrowUp' : 'ArrowLeft';
      const value = event.key === increase ? amount + step : event.key === decrease ? amount - step
        : event.key === 'Home' ? 0 : event.key === 'End' ? 100 : undefined;
      if (value !== undefined) { event.preventDefault(); event.stopPropagation(); change(value); }
    }} />;
}

const playheads = new Map<string, number>();

function publishPlayback(file: ComparisonStageFile, position: number) {
  if (file.kind === 'video' && 'asset' in file) publishAudioPosition(file.asset.projectId, file.asset.versionId, position);
}

export function ComparisonStage({ pair, mode, amount, onAmount, compact, camera, onCamera, single = false, playbackId, views, onTool }: {
  pair: [ComparisonStageFile, ComparisonStageFile]; mode: ComparisonMode;
  amount: number; onAmount: (amount: number) => void; compact: boolean;
  camera: ComparisonCamera; onCamera: (change: (current: ComparisonCamera) => ComparisonCamera) => void;
  single?: boolean; playbackId?: string;
  views?: [MediaView, MediaView]; onTool?: (index: 0 | 1, key: MediaViewTool) => void;
}) {
  const videoA = pair[0].kind === 'video';
  const videoB = !single && pair[1].kind === 'video';
  const synced = videoA && videoB;
  const leadIndex = videoA ? 0 : videoB ? 1 : undefined;
  const a = useFile(pair[0], compact, !compact && leadIndex === 0);
  const b = useFile(pair[1], compact, !compact && leadIndex === 1);
  const first = useRef<HTMLVideoElement>(null);
  const second = useRef<HTMLVideoElement>(null);
  const lead = leadIndex === 1 ? second : first;
  const follower = synced ? second : undefined;
  const leadMedia = leadIndex === 1 ? b : a;
  const leadSrc = leadMedia.src;
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; clientX: number; clientY: number; width: number; height: number; camera: ComparisonCamera } | undefined>(undefined);
  const [durations, setDurations] = useState<[number, number]>([0, 0]);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [presentedFrame, setPresentedFrame] = useState<number>();
  const playbackKey = playbackId ?? pair.map(file => 'selection' in file
    ? [file.selection.projectId, file.selection.targetId, file.selection.versionId].join(':') : file.key).join(':');
  const leadDuration = leadIndex === undefined ? 0 : durations[leadIndex];
  const duration = synced ? Math.min(leadDuration, durations[1]) : leadDuration;
  const rate = leadMedia.frames?.rate;
  const sourceFrames = leadMedia.frames?.count;
  const totalFrames = rate && duration ? (duration === leadDuration && sourceFrames
    ? sourceFrames : Math.max(1, Math.ceil(duration * rate - 1e-6))) : undefined;
  const currentFrame = rate && totalFrames ? Math.min(totalFrames, presentedFrame ?? Math.floor(time * rate) + 1) : undefined;
  const frameCount = currentFrame && totalFrames ? (leadMedia.frames?.estimated ? '≈' : '') + currentFrame + ' / ' + totalFrames : '—';

  useEffect(() => {
    const video = lead.current;
    if (!video || !leadSrc || !rate) return;
    const update: VideoFrameRequestCallback = (_now, { mediaTime }) => {
      setPresentedFrame(Math.round(mediaTime * rate) + 1);
      callback = video.requestVideoFrameCallback(update);
    };
    let callback = video.requestVideoFrameCallback(update);
    return () => video.cancelVideoFrameCallback(callback);
  }, [lead, leadSrc, rate]);

  useEffect(() => {
    const element = stage.current;
    if (!element || compact) return;
    const wheel = (event: WheelEvent) => {
      if (!event.deltaY || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || drag.current) return;
      const frame = framedMedia(element, event.target);
      if (!frame) return;
      event.preventDefault();
      element.focus({ preventScroll: true });
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? frame.rect.height : 1;
      const delta = Math.max(-1200, Math.min(1200, event.deltaY * factor));
      const x = (event.clientX - frame.rect.left - frame.rect.width / 2) / frame.width;
      const y = (event.clientY - frame.rect.top - frame.rect.height / 2) / frame.height;
      onCamera(previous => {
        const scale = Math.min(maxComparisonScale, previous.scale * Math.exp(-delta * .0018));
        if (scale === previous.scale) return previous;
        const step = 1 / previous.scale - 1 / scale;
        return comparisonCamera(scale, previous.x + x * step, previous.y + y * step);
      });
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [compact, onCamera]);

  function beginPan(event: PointerEvent<HTMLDivElement>) {
    if (compact || event.button !== 0 || !(event.target instanceof Element) || event.target.closest('.comparison-divider')) return;
    event.currentTarget.focus({ preventScroll: true });
    if (camera.scale === 1) return;
    const frame = framedMedia(event.currentTarget, event.target);
    if (!frame) return;
    drag.current = { pointer: event.pointerId, clientX: event.clientX, clientY: event.clientY,
      width: frame.width, height: frame.height, camera };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function pan(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (start?.pointer !== event.pointerId) return;
    const { scale, x, y } = start.camera;
    const dx = (event.clientX - start.clientX) / (start.width * scale);
    const dy = (event.clientY - start.clientY) / (start.height * scale);
    onCamera(current => current.scale === scale ? comparisonCamera(scale, x - dx, y - dy) : current);
  }

  function seek(position: number) {
    if (lead.current) lead.current.currentTime = position;
    if (follower?.current) follower.current.currentTime = position;
    playheads.set(playbackKey, position);
    publishPlayback(pair[0], position);
    if (!single) publishPlayback(pair[1], position);
    if (!compact) {
      setPresentedFrame(undefined);
      setTime(position);
    }
  }

  function pause() {
    lead.current?.pause();
    follower?.current?.pause();
    setPlaying(false);
  }

  function play() {
    if (!lead.current || !duration || (follower && !follower.current)) return;
    if (lead.current.currentTime >= duration - .02) seek(0);
    setPlaying(true);
    void Promise.all([lead.current.play(), follower?.current?.play()]).catch(pause);
  }

  const promiseReady = Boolean(leadSrc && (!synced || b.src)) && duration > 0;
  useEffect(() => {
    if (!promiseReady || !lead.current) return;
    const position = Math.min(playheads.get(playbackKey) ?? 0, duration);
    const primary = lead.current;
    const secondary = follower?.current;
    const initial = compact && position >= duration - .02 ? 0 : position;
    primary.currentTime = initial;
    if (secondary) secondary.currentTime = initial;
    if (compact) {
      void Promise.all([primary.play(), secondary?.play()]).catch(() => { primary.pause(); secondary?.pause(); });
    } else {
      setPlaying(false);
      setTime(position);
    }
    return () => { primary.pause(); secondary?.pause(); };
  }, [compact, duration, follower, lead, playbackKey, promiseReady]);

  function stopAtEnd() {
    if (!lead.current || !duration) return;
    if (compact) { seek(0); play(); }
    else { seek(duration); pause(); }
  }

  function changeTime() {
    const primary = lead.current;
    const secondary = follower?.current;
    if (!primary || !duration) return;
    const position = Math.max(0, Math.min(primary.currentTime, duration));
    if (!primary.paused && position >= duration) { stopAtEnd(); return; }
    if (secondary && Math.abs(secondary.currentTime - position) > .12) secondary.currentTime = position;
    playheads.set(playbackKey, position);
    publishPlayback(pair[0], position);
    if (!single) publishPlayback(pair[1], position);
    if (!compact) setTime(position);
  }

  function renderFile(index: 0 | 1, media: ReturnType<typeof useFile>) {
    const file = pair[index];
    const label = single ? file.name : (index === 0 ? 'A' : 'B') + ' · ' + file.name;
    const view = views?.[index];
    const flip = view && { '--comparison-flip-x': view.flipX ? -1 : 1, '--comparison-flip-y': view.flipY ? -1 : 1 } as CSSProperties;
    return <div className={'comparison-layer comparison-layer-' + (index === 0 ? 'a' : 'b')} aria-label={label} style={flip}>
      {!media.src ? <span className="comparison-media-message" role={compact ? undefined : 'status'}>{media.error || 'Loading media…'}</span>
        : file.kind === 'video' ? <video ref={index === 0 ? first : second} src={media.src} aria-label={label}
          muted playsInline preload="auto" disablePictureInPicture disableRemotePlayback
          onLoadedMetadata={event => {
            const video = event.currentTarget;
            if (!supportedSize(video) || !Number.isFinite(video.duration) || video.duration <= 0) {
              media.failed('The video has no supported picture or duration.');
              return;
            }
            setAspect(video);
            setDurations(previous => index === 0 ? [video.duration, previous[1]] : [previous[0], video.duration]);
          }} onTimeUpdate={index === leadIndex ? changeTime : undefined} onEnded={stopAtEnd} onError={() => {
            pause();
            setDurations(previous => index === 0 ? [0, previous[1]] : [previous[0], 0]);
            media.failed();
          }} />
        : <img src={media.src} alt={label} className={playbackId && 'alpha-checker'} draggable={false} onLoad={event => setAspect(event.currentTarget)}
          onError={() => media.failed()} />}
      {media.src && view && <MediaGuides value={view} />}
    </div>;
  }

  return <div className="comparison-view">
    {!compact && !single && <div className="comparison-selection" aria-label="Selected files">
      {([0, 1] as const).map(index => {
        const label = index === 0 ? 'A' : 'B';
        const name = pair[index].name;
        return <div key={label} className="comparison-selection-file">
          <span title={name}>{label} · {name}</span>
          {views && onTool && <MediaViewControls value={views[index]} label={'File ' + label + ' view tools'}
            onChange={key => onTool(index, key)} />}
        </div>;
      })}
    </div>}
    <div ref={stage} className="comparison-stage" data-mode={single ? 'single' : mode} data-zoomed={!compact && camera.scale > 1 || undefined}
      tabIndex={compact ? undefined : 0} aria-label={compact ? undefined : 'Comparison canvas'}
      onPointerDown={beginPan} onPointerMove={pan} onLostPointerCapture={() => { drag.current = undefined; }}
      style={{ '--comparison-percent': amount + '%', '--comparison-opacity': amount / 100,
        '--comparison-scale': camera.scale, '--comparison-x': (.5 - camera.x) * camera.scale,
        '--comparison-y': (.5 - camera.y) * camera.scale } as CSSProperties}>
      {renderFile(0, a)}
      {!single && renderFile(1, b)}
      {!single && (mode === 'horizontal' || mode === 'vertical') && <Divider mode={mode} amount={amount} onAmount={onAmount} compact={compact} />}
    </div>
    {leadIndex !== undefined && !compact && <div className="comparison-playback">
      <button type="button" disabled={!promiseReady} onClick={playing ? pause : play}
        aria-label={playing ? 'Pause comparison' : 'Play comparison'}>
        {playing ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}
      </button>
      <input className="comparison-slider" type="range" aria-label="Comparison playback position" min={0} max={duration || 1} step="any"
        value={Math.min(time, duration)} disabled={!promiseReady} onChange={event => seek(event.currentTarget.valueAsNumber)} />
      <span>{seconds(time)} / {seconds(duration)}</span>
      <output className="comparison-frame-count" aria-label="Frame counter" aria-live="off"
        title={rate ? (leadIndex === 0 ? 'File A' : 'File B') + ' · ' + rate.toLocaleString('en', { maximumFractionDigits: 3 }) + ' fps' : 'Frame rate unavailable'}>
        Frame {frameCount}
      </output>
    </div>}
  </div>;
}

function seconds(value: number) {
  return Math.floor(value / 60) + ':' + String(Math.floor(value) % 60).padStart(2, '0');
}
