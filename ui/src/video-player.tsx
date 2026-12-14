import { useEffect, useRef, useState } from 'react';
import { publishAudioPosition } from './audio-scope-media';
import { useDesktopPreferences } from './use-settings';
import { MediaControls, useMediaWaveform } from './media-controls';
import { MediaGuides, MediaViewControls, mediaFlip, type MediaView } from './media-view-tools';
import { requestPlaybackSource, useMediaClock, useMediaPlaying } from './media-playback';
import { getScopeMedia, publishScopeVideoFrame, sampleScopeFrame, scopeMediaKey, tracksScopeVideo, type ScopeSource } from './scope-media';
import type { AssetFormat, DirectoryVideoSelection, VideoFormat, VideoPlayback, VideoSelection } from './project-api';

export function videoFormat(format: AssetFormat): format is VideoFormat {
  return format === 'webm' || format === 'mp4' || format === 'mov' || format === 'mkv';
}

export function supportedSize({ videoWidth: width, videoHeight: height }: HTMLVideoElement) {
  return width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 16_777_216;
}

function firstFrame<T>(src: string, signal: AbortSignal, capture: (video: HTMLVideoElement) => T) {
  return new Promise<T | null>(resolve => {
    if (signal.aborted) { resolve(null); return; }
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.preload = 'auto';
    video.muted = true;
    let complete = false;
    const timer = window.setTimeout(() => finish(null), 6500);
    const abort = () => finish(null);
    function finish(image: T | null) {
      if (complete) return;
      complete = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      video.onloadeddata = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      resolve(image);
    }
    signal.addEventListener('abort', abort, { once: true });
    video.onerror = () => finish(null);
    video.onloadeddata = () => {
      if (!supportedSize(video)) { finish(null); return; }
      try { finish(capture(video)); } catch { finish(null); }
    };
    video.src = src;
  });
}

async function readFirstVideoFrame<T>(input: (VideoSelection & { viewer?: boolean }) | DirectoryVideoSelection, signal: AbortSignal,
  fallback: 'poster' | 'scope', capture: (video: HTMLVideoElement) => T) {
  const api = window.forge?.project;
  if (!api || signal.aborted) return null;
  for (const compatibility of [undefined, fallback] as const) {
    if (signal.aborted) return null;
    const playback: VideoPlayback = { compatibility };
    let src: string | undefined;
    try {
      const reply = await ('entry' in input ? api.directoryVideoOpen({ ...input, ...playback }) : api.videoOpen({ ...input, ...playback }));
      if (!reply.ok) return null;
      src = reply.value.src;
      const frame = await firstFrame(src, signal, capture);
      if (frame) return frame;
    } catch {
      return null;
    } finally {
      if (src) await api.videoRelease(src).catch(() => {});
    }
  }
  return null;
}

export function loadVideoPoster(input: VideoSelection | DirectoryVideoSelection, signal: AbortSignal, maxEdge = 360) {
  return readFirstVideoFrame(input, signal, 'poster', video => {
    const scale = Math.min(1, maxEdge / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('The video poster is unavailable.');
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  });
}

export async function loadVideoScopeFrame({ asset, ...selection }: ScopeSource) {
  if (!videoFormat(asset.format)) throw new Error('The source is not a video.');
  const pixels = await readFirstVideoFrame({ ...selection, format: asset.format },
    AbortSignal.timeout(30_000), 'scope', video =>
      sampleScopeFrame(document.createElement('canvas'), video, video.videoWidth, video.videoHeight));
  if (!pixels) throw new Error('The first video frame is unavailable.');
  return { time: 0, pixels };
}

type VideoPlayerProps = VideoSelection & { name: string; poster?: string | null; viewer?: boolean; transportOnly?: boolean } & (
  { card: true; active?: boolean; onClose?: never } | { card?: false; active?: never; onClose: () => void }
);

export function VideoPlayer({ projectId, nodeId, versionId, format, sourceRevision, name, poster, onClose, card, viewer, transportOnly = false, active = true }: VideoPlayerProps) {
  const [src, setSrc] = useState<string>();
  const [error, setError] = useState('');
  const [closing, setClosing] = useState(false);
  const [requested, setRequested] = useState(!card || active);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const { playbackVolume, loopMedia } = useDesktopPreferences();
  const [volume, setVolume] = useState(playbackVolume / 100);
  const [muted, setMuted] = useState(false);
  const [viewTools, setViewTools] = useState<MediaView>({});
  const [aspect, setAspect] = useState<number>();
  const [frames, setFrames] = useState<{ rate: number; count?: number; estimated?: boolean }>();
  const customControls = card || viewer;
  const [compatibility, setCompatibility] = useState<VideoPlayback['compatibility']>();
  const lease = useRef<string | undefined>(undefined);
  const player = useRef<HTMLVideoElement>(null);
  const reportPlaying = useMediaPlaying();
  useMediaClock(player, playing, projectId, versionId, setTime);
  const playOnLoad = useRef(false);
  const captureFrame = useRef<() => void>(undefined);
  const mediaKey = scopeMediaKey({ projectId, nodeId, versionId });
  const tracked = tracksScopeVideo(mediaKey);
  const api = window.forge?.project;
  const waveform = useMediaWaveform(customControls && !transportOnly ? src : undefined);
  useEffect(() => {
    if (card && active) setRequested(true);
  }, [active, card]);
  useEffect(() => {
    if (!api || !requested) return;
    const controller = new AbortController();
    const { signal } = controller;
    setSrc(undefined);
    setError('');
    if (card) setPlaying(false);
    const input = { projectId, nodeId, versionId, format, sourceRevision, compatibility, viewer, inline: card, countFrames: customControls };
    void requestPlaybackSource(() => api.videoOpen(input), signal).then(reply => {
      if (!reply) return;
      if (!reply.ok) {
        if (!signal.aborted) {
          setError(reply.error.message);
          if (card) setRequested(false);
        }
        return;
      }
      if (signal.aborted) { void api.videoRelease(reply.value.src).catch(() => {}); return; }
      lease.current = reply.value.src;
      setFrames(reply.value.frames);
      setSrc(reply.value.src);
    }).catch(() => {
      if (signal.aborted) return;
      setError('The video could not be opened.');
      if (card) setRequested(false);
    });
    return () => {
      controller.abort();
      if (lease.current) void api.videoRelease(lease.current).catch(() => {});
      lease.current = undefined;
    };
  }, [api, projectId, nodeId, versionId, format, sourceRevision, compatibility, requested, card, viewer, customControls]);

  useEffect(() => {
    const video = player.current;
    if (!src || !video || !tracked) return;
    const canvas = document.createElement('canvas');
    let callback = 0;
    let lastCapture = -Infinity;
    let presented: VideoFrameCallbackMetadata | undefined;
    const capture = (time: number) => publishScopeVideoFrame(mediaKey, canvas, video, time);
    const captureCurrent = () => capture(presented && Math.abs(presented.mediaTime - video.currentTime) < .1
      ? presented.mediaTime : video.currentTime);
    const clearPresented = () => { presented = undefined; };
    const update = (now: number, metadata: VideoFrameCallbackMetadata) => {
      presented = metadata;
      const interval = video.videoWidth * video.videoHeight > 2_500_000 ? 180 : 100;
      if (video.paused || now - lastCapture >= interval) {
        capture(metadata.mediaTime);
        lastCapture = now;
      }
      callback = video.requestVideoFrameCallback(update);
    };
    // Chromium may skip presentation callbacks for a video that is playing offscreen.
    const fallback = window.setInterval(() => {
      const now = performance.now();
      if (!video.paused && now - lastCapture >= 150 && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        captureCurrent();
        lastCapture = now;
      }
    }, 100);
    captureFrame.current = captureCurrent;
    video.addEventListener('loadeddata', captureCurrent);
    video.addEventListener('seeking', clearPresented);
    video.addEventListener('seeked', captureCurrent);
    video.addEventListener('pause', captureCurrent);
    callback = video.requestVideoFrameCallback(update);
    captureCurrent();
    return () => {
      captureFrame.current = undefined;
      window.clearInterval(fallback);
      video.cancelVideoFrameCallback(callback);
      video.removeEventListener('loadeddata', captureCurrent);
      video.removeEventListener('seeking', clearPresented);
      video.removeEventListener('seeked', captureCurrent);
      video.removeEventListener('pause', captureCurrent);
    };
  }, [src, mediaKey, tracked]);

  function failed(message: string) {
    reportPlaying(false);
    setError(message);
    setSrc(undefined);
    if (card) {
      setRequested(false);
      setPlaying(false);
      setDuration(0);
      setTime(0);
      playOnLoad.current = false;
    }
    if (lease.current) void api?.videoRelease(lease.current).catch(() => {});
    lease.current = undefined;
  }

  async function close() {
    if (closing) return;
    captureFrame.current?.();
    if (tracked && player.current) {
      player.current.removeAttribute('src');
      player.current.load();
    }
    setClosing(true);
    setSrc(undefined);
    const active = lease.current;
    lease.current = undefined;
    if (active) await api?.videoRelease(active).catch(() => {});
    onClose?.();
  }

  function playCard(video: HTMLVideoElement) {
    video.muted = Boolean(card) || muted;
    void video.play().catch(error => {
      if (error?.name === 'AbortError' || player.current !== video) return;
      playOnLoad.current = false;
      setError('Playback could not start. Press Play to retry.');
    });
  }

  function toggleCardPlayback() {
    const video = player.current;
    if (!video) {
      playOnLoad.current = true;
      setError('');
      setCompatibility(undefined);
      setRequested(true);
    } else if (video.paused) {
      playOnLoad.current = true;
      setError('');
      playCard(video);
    } else {
      playOnLoad.current = false;
      video.pause();
    }
  }

  const mirror = mediaFlip(viewTools);
  const video = src && <video ref={player} aria-label={name} controls={!customControls} muted={Boolean(card) || muted} loop={loopMedia} playsInline crossOrigin={tracked ? 'anonymous' : undefined}
      style={{ transform: mirror }}
      preload={tracked ? 'auto' : 'metadata'} poster={poster ?? undefined} src={src}
      disablePictureInPicture disableRemotePlayback controlsList="nodownload noremoteplayback"
      onLoadedMetadata={event => {
        const video = event.currentTarget;
        if (!card) video.volume = volume;
        if (!supportedSize(video)) { failed('The video has no supported picture or exceeds the playback dimensions.'); return; }
        setAspect(video.videoWidth / video.videoHeight);
        const time = tracked ? getScopeMedia(mediaKey)?.frame?.time : undefined;
        if (card && time && time < video.duration) video.currentTime = time;
        if (card && playOnLoad.current) playCard(video);
      }}
      onDurationChange={customControls ? ({ currentTarget: video }) =>
        setDuration(Number.isFinite(video.duration) ? video.duration : 0) : undefined}
      onTimeUpdate={({ currentTarget: video }) => {
        if (customControls) setTime(video.currentTime);
      }}
      onSeeked={({ currentTarget: video }) => publishAudioPosition(projectId, versionId, video.currentTime)}
      onPlay={() => { setPlaying(true); reportPlaying(true); }}
      onPause={() => { setPlaying(false); reportPlaying(false); }}
      onEnded={() => { setPlaying(false); reportPlaying(false); }}
      onError={() => {
        if (compatibility) failed('The local decoder could not play this video.');
        else setCompatibility(tracked ? 'scopePlayback' : 'playback');
      }} />;

  if (customControls) {
    const opening = requested && !src && !error;
    const isPlaying = Boolean(src && playing);
    const count = frames && (frames.count ?? Math.round(duration * frames.rate));
    const frame = frames && (frames.estimated ? '~' : '') + 'Frame ' +
      Math.min(count || Infinity, 1 + Math.floor(time * frames.rate)) + (count ? '/' + count : '');
    return <section className={'space-video-preview' + (viewer ? ' file-viewer-video' : '')}
      aria-label={transportOnly ? 'Video controls' : viewer ? 'Video player' : 'Video preview'}
      data-transport-only={transportOnly || undefined}>
      {!transportOnly && (src || poster) && <MediaViewControls value={viewTools} onChange={key => setViewTools(current => ({ ...current, [key]: !current[key] }))} />}
      <div className="space-video-picture" aria-busy={opening} aria-hidden={transportOnly || undefined}>
        {video || (poster && <img className="space-video-poster" src={poster} alt="" draggable={false}
          onLoad={({ currentTarget: image }) => setAspect(image.naturalWidth / image.naturalHeight)}
          style={{ transform: mirror }} />)}
        {aspect && <MediaGuides value={viewTools} aspect={aspect} />}
        {opening && <span role="status">{compatibility ? 'Preparing video…' : 'Opening video…'}</span>}
      </div>
      <MediaControls media="video" time={time} duration={src ? duration : 0} opening={opening}
        playing={isPlaying} frame={frame} waveform={waveform?.peaks} onPlayPause={toggleCardPlayback} onSeek={next => {
          if (!player.current) return;
          player.current.currentTime = next;
          setTime(next);
          publishAudioPosition(projectId, versionId, next);
        }} sound={viewer && waveform ? { volume, muted, onVolume: next => {
          if (player.current) player.current.volume = next;
          setVolume(next);
        }, onMute: () => {
          if (player.current) player.current.muted = !muted;
          setMuted(!muted);
        } } : undefined} />
      {error && <p className="space-video-error" role="alert">{error}</p>}
    </section>;
  }

  return <section className="video-player" aria-label="Video player">
    <div className="file-actions"><strong>{name}</strong><button disabled={closing} onClick={() => { void close(); }}>Close video</button></div>
    {error && <p role="alert">{error}</p>}
    {!src && !error && <p role="status">{closing ? 'Closing video…' : compatibility ? 'Preparing compatible video…' : 'Opening video…'}</p>}
    {video}
  </section>;
}
