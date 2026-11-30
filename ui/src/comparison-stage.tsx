import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { Pause, Play } from 'lucide-react';
import { supportedSize } from './video-player';
import { vectorFormat, visualPreview } from './vector-preview';
import type { ComparisonMediaSelection, ComparisonVideoFrames } from './project-api';

export type ComparisonMode = 'sideBySide' | 'horizontal' | 'vertical' | 'opacity';
export type ComparisonFile = { name: string; kind: 'image' | 'video'; selection: ComparisonMediaSelection };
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
  if (width && height) media.style.setProperty('--comparison-aspect', String(width / height));
}

function useFile(file: ComparisonFile, compact: boolean, countFrames = false) {
  const [src, setSrc] = useState<string>();
  const [frames, setFrames] = useState<ComparisonVideoFrames>();
  const [error, setError] = useState('');
  const [compatible, setCompatible] = useState(false);
  const [failedMessage, setFailedMessage] = useState('');
  const thumbnail = compact && file.kind === 'image';
  const selection = file.selection;
  useEffect(() => {
    const api = window.forge?.project;
    if (!api || failedMessage) return;
    const controller = new AbortController();
    let active = true;
    let lease: string | undefined;
    const release = (url: string) => file.kind === 'video' ? api.videoRelease(url) : api.releaseImage(url);
    setSrc(undefined);
    setFrames(undefined);
    setError('');
    async function load() {
      try {
        if (thumbnail || vectorFormat(selection.format)) {
          const result = await api!.comparisonThumbnail(selection);
          if (!active) return;
          if (!result.ok) { setError(result.error.message); return; }
          const image = await visualPreview(result.value, controller.signal, compact ? 384 : 1536);
          if (active && image) setSrc(image);
          else if (active) setError(selection.format === 'eps' ? 'EPS preview needs Ghostscript or embedded TIFF artwork.' : 'Image unavailable.');
          return;
        }
        const result = await api!.comparisonMediaOpen({ ...selection, compatibility: compatible ? 'playback' : undefined,
          countFrames: countFrames && file.kind === 'video' });
        if (!result.ok) {
          if (active) setError(result.error.message);
          return;
        }
        if (!active) { await release(result.value.src); return; }
        lease = result.value.src;
        setFrames(result.value.frames);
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
  }, [compact, compatible, countFrames, failedMessage, file.kind, selection, thumbnail]);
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

export function ComparisonStage({ pair, mode, amount, onAmount, compact, camera, onCamera }: {
  pair: [ComparisonFile, ComparisonFile]; mode: ComparisonMode;
  amount: number; onAmount: (amount: number) => void; compact: boolean;
  camera: ComparisonCamera; onCamera: (change: (current: ComparisonCamera) => ComparisonCamera) => void;
}) {
  const a = useFile(pair[0], compact, !compact);
  const b = useFile(pair[1], compact);
  const videos = pair[0].kind === 'video';
  const first = useRef<HTMLVideoElement>(null);
  const second = useRef<HTMLVideoElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; clientX: number; clientY: number; width: number; height: number; camera: ComparisonCamera } | undefined>(undefined);
  const [durations, setDurations] = useState<[number, number]>([0, 0]);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [presentedFrame, setPresentedFrame] = useState<number>();
  const playbackKey = [pair[0].selection.projectId, pair[0].selection.targetId, ...pair.map(file => file.selection.versionId)].join(':');
  const duration = Math.min(...durations);
  const rate = a.frames?.rate;
  const sourceFrames = a.frames?.count;
  const totalFrames = rate && duration ? (duration === durations[0] && sourceFrames
    ? sourceFrames : Math.max(1, Math.ceil(duration * rate - 1e-6))) : undefined;
  const currentFrame = rate && totalFrames ? Math.min(totalFrames, presentedFrame ?? Math.floor(time * rate) + 1) : undefined;
  const frameCount = currentFrame && totalFrames ? (a.frames?.estimated ? '≈' : '') + currentFrame + ' / ' + totalFrames : '—';

  useEffect(() => {
    const video = first.current;
    if (!video || !a.src || !rate) return;
    const update: VideoFrameRequestCallback = (_now, { mediaTime }) => {
      setPresentedFrame(Math.round(mediaTime * rate) + 1);
      callback = video.requestVideoFrameCallback(update);
    };
    let callback = video.requestVideoFrameCallback(update);
    return () => video.cancelVideoFrameCallback(callback);
  }, [a.src, rate]);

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
    if (first.current && second.current) {
      first.current.currentTime = position;
      second.current.currentTime = position;
    }
    playheads.set(playbackKey, position);
    if (!compact) {
      setPresentedFrame(undefined);
      setTime(position);
    }
  }

  function pause() {
    first.current?.pause();
    second.current?.pause();
    setPlaying(false);
  }

  function play() {
    if (!first.current || !second.current || !duration) return;
    if (first.current.currentTime >= duration - .02) seek(0);
    setPlaying(true);
    void Promise.all([first.current.play(), second.current.play()]).catch(pause);
  }

  const promiseReady = Boolean(a.src && b.src) && duration > 0;
  useEffect(() => {
    if (!promiseReady || !first.current || !second.current) return;
    const position = Math.min(playheads.get(playbackKey) ?? 0, duration);
    const left = first.current;
    const right = second.current;
    const initial = compact && position >= duration - .02 ? 0 : position;
    left.currentTime = initial;
    right.currentTime = initial;
    if (compact) {
      void Promise.all([left.play(), right.play()]).catch(() => { left.pause(); right.pause(); });
    } else {
      setPlaying(false);
      setTime(position);
    }
    return () => { left.pause(); right.pause(); };
  }, [compact, duration, playbackKey, promiseReady]);

  function stopAtEnd() {
    if (!first.current || !second.current || !duration) return;
    if (compact) { seek(0); play(); }
    else { seek(duration); pause(); }
  }

  function changeTime() {
    const lead = first.current;
    const follower = second.current;
    if (!lead || !follower || !duration) return;
    const position = Math.max(0, Math.min(lead.currentTime, duration));
    if (!lead.paused && position >= duration) { stopAtEnd(); return; }
    if (Math.abs(follower.currentTime - position) > .12) follower.currentTime = position;
    playheads.set(playbackKey, position);
    if (!compact) setTime(position);
  }

  function renderFile(index: 0 | 1, media: ReturnType<typeof useFile>) {
    const file = pair[index];
    const label = (index === 0 ? 'A' : 'B') + ' · ' + file.name;
    return <div className={'comparison-layer comparison-layer-' + (index === 0 ? 'a' : 'b')} aria-label={label}>
      {!media.src ? <span className="comparison-media-message" role={compact ? undefined : 'status'}>{media.error || 'Loading media…'}</span>
        : videos ? <video ref={index === 0 ? first : second} src={media.src} aria-label={label}
          muted playsInline preload="auto" disablePictureInPicture disableRemotePlayback
          onLoadedMetadata={event => {
            const video = event.currentTarget;
            if (!supportedSize(video) || !Number.isFinite(video.duration) || video.duration <= 0) {
              media.failed('The video has no supported picture or duration.');
              return;
            }
            setAspect(video);
            setDurations(previous => index === 0 ? [video.duration, previous[1]] : [previous[0], video.duration]);
          }} onTimeUpdate={index === 0 ? changeTime : undefined} onEnded={stopAtEnd} onError={() => {
            pause();
            setDurations(previous => index === 0 ? [0, previous[1]] : [previous[0], 0]);
            media.failed();
          }} />
        : <img src={media.src} alt={label} draggable={false} onLoad={event => setAspect(event.currentTarget)}
          onError={() => media.failed()} />}
    </div>;
  }

  return <div className="comparison-view">
    {!compact && <div className="comparison-selection" aria-label="Selected files">
      {(['A', 'B'] as const).map((label, index) => <span key={label} title={pair[index].name}>{label} · {pair[index].name}</span>)}
    </div>}
    <div ref={stage} className="comparison-stage" data-mode={mode} data-zoomed={!compact && camera.scale > 1 || undefined}
      tabIndex={compact ? undefined : 0} aria-label={compact ? undefined : 'Comparison canvas'}
      onPointerDown={beginPan} onPointerMove={pan} onLostPointerCapture={() => { drag.current = undefined; }}
      style={{ '--comparison-percent': amount + '%', '--comparison-opacity': amount / 100,
        '--comparison-scale': camera.scale, '--comparison-x': (.5 - camera.x) * camera.scale,
        '--comparison-y': (.5 - camera.y) * camera.scale } as CSSProperties}>
      {renderFile(0, a)}
      {renderFile(1, b)}
      {(mode === 'horizontal' || mode === 'vertical') && <Divider mode={mode} amount={amount} onAmount={onAmount} compact={compact} />}
    </div>
    {videos && !compact && <div className="comparison-playback">
      <button type="button" disabled={!promiseReady} onClick={playing ? pause : play}
        aria-label={playing ? 'Pause comparison' : 'Play comparison'}>
        {playing ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}
      </button>
      <input className="comparison-slider" type="range" aria-label="Comparison playback position" min={0} max={duration || 1} step="any"
        value={Math.min(time, duration)} disabled={!promiseReady} onChange={event => seek(event.currentTarget.valueAsNumber)} />
      <span>{seconds(time)} / {seconds(duration)}</span>
      <output className="comparison-frame-count" aria-label="Frame counter" aria-live="off"
        title={rate ? 'File A · ' + rate.toLocaleString('en', { maximumFractionDigits: 3 }) + ' fps' : 'Frame rate unavailable'}>
        Frame {frameCount}
      </output>
    </div>}
  </div>;
}

function seconds(value: number) {
  return Math.floor(value / 60) + ':' + String(Math.floor(value) % 60).padStart(2, '0');
}
