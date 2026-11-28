import { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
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

async function readFirstVideoFrame<T>(input: VideoSelection | DirectoryVideoSelection, signal: AbortSignal,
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

type VideoPlayerProps = VideoSelection & { name: string; poster?: string | null } & (
  { card: true; active?: boolean; onClose?: never } | { card?: false; active?: never; onClose: () => void }
);

function playbackTime(time: number) {
  const seconds = Math.floor(time);
  return Math.floor(seconds / 60) + ':' + (seconds % 60).toString().padStart(2, '0');
}

export function VideoPlayer({ projectId, nodeId, versionId, format, sourceRevision, name, poster, onClose, card, active = true }: VideoPlayerProps) {
  const [src, setSrc] = useState<string>();
  const [error, setError] = useState('');
  const [closing, setClosing] = useState(false);
  const [requested, setRequested] = useState(!card);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [compatibility, setCompatibility] = useState<VideoPlayback['compatibility']>();
  const lease = useRef<string | undefined>(undefined);
  const player = useRef<HTMLVideoElement>(null);
  const playOnLoad = useRef(false);
  const captureFrame = useRef<() => void>(undefined);
  const mediaKey = scopeMediaKey({ projectId, nodeId, versionId });
  const tracked = tracksScopeVideo(mediaKey);
  const api = window.forge?.project;
  useEffect(() => {
    if (card && !active) {
      playOnLoad.current = false;
      player.current?.pause();
    }
  }, [active, card]);
  useEffect(() => {
    if (!api || !requested) return;
    let current = true;
    setSrc(undefined);
    setError('');
    if (card) setPlaying(false);
    void api.videoOpen({ projectId, nodeId, versionId, format, sourceRevision, compatibility }).then(reply => {
      if (!reply.ok) {
        if (current) {
          setError(reply.error.message);
          if (card) setRequested(false);
        }
        return;
      }
      if (!current) { void api.videoRelease(reply.value.src).catch(() => {}); return; }
      lease.current = reply.value.src;
      setSrc(reply.value.src);
    }).catch(() => {
      if (!current) return;
      setError('The video could not be opened.');
      if (card) setRequested(false);
    });
    return () => {
      current = false;
      if (lease.current) void api.videoRelease(lease.current).catch(() => {});
      lease.current = undefined;
    };
  }, [api, projectId, nodeId, versionId, format, sourceRevision, compatibility, requested, card]);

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
    captureFrame.current = captureCurrent;
    video.addEventListener('loadeddata', captureCurrent);
    video.addEventListener('seeking', clearPresented);
    video.addEventListener('seeked', captureCurrent);
    video.addEventListener('pause', captureCurrent);
    callback = video.requestVideoFrameCallback(update);
    captureCurrent();
    return () => {
      captureFrame.current = undefined;
      video.cancelVideoFrameCallback(callback);
      video.removeEventListener('loadeddata', captureCurrent);
      video.removeEventListener('seeking', clearPresented);
      video.removeEventListener('seeked', captureCurrent);
      video.removeEventListener('pause', captureCurrent);
    };
  }, [src, mediaKey, tracked]);

  function failed(message: string) {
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
    video.muted = true;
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

  const video = src && <video ref={player} aria-label={name} controls={!card} muted={card} playsInline crossOrigin={tracked ? 'anonymous' : undefined}
      preload={tracked ? 'auto' : 'metadata'} poster={poster ?? undefined} src={src}
      disablePictureInPicture disableRemotePlayback controlsList="nodownload noremoteplayback"
      onLoadedMetadata={event => {
        const video = event.currentTarget;
        if (!supportedSize(video)) { failed('The video has no supported picture or exceeds the playback dimensions.'); return; }
        const time = tracked ? getScopeMedia(mediaKey)?.frame?.time : undefined;
        if (time && time < video.duration) video.currentTime = time;
        if (card && active && playOnLoad.current) playCard(video);
      }}
      onDurationChange={card ? ({ currentTarget: video }) =>
        setDuration(Number.isFinite(video.duration) ? video.duration : 0) : undefined}
      onTimeUpdate={card ? ({ currentTarget: video }) => setTime(video.currentTime) : undefined}
      onPlay={card ? () => setPlaying(true) : undefined}
      onPause={card ? () => setPlaying(false) : undefined}
      onEnded={card ? () => { playOnLoad.current = false; setPlaying(false); } : undefined}
      onError={() => {
        if (compatibility) failed('The local decoder could not play this video.');
        else setCompatibility(tracked ? 'scopePlayback' : 'playback');
      }} />;

  if (card) {
    const opening = requested && !src && !error;
    const isPlaying = Boolean(src && playing);
    const PlayIcon = isPlaying ? Pause : Play;
    return <section className="space-video-preview" aria-label="Video preview">
      <div className="space-video-picture" aria-busy={opening}>
        {video}
        {opening && <span role="status">{compatibility ? 'Preparing video…' : 'Opening video…'}</span>}
      </div>
      <div className="space-video-controls nodrag nopan"
        onClick={event => event.stopPropagation()}
        onDoubleClick={event => event.stopPropagation()}
        onKeyDown={event => event.stopPropagation()}>
        <button type="button" aria-label={isPlaying ? 'Pause video' : 'Play video'} disabled={opening}
          onClick={toggleCardPlayback}><PlayIcon size={14} aria-hidden /></button>
        <input type="range" aria-label="Seek video" min={0} max={duration || 1} step="any"
          aria-valuetext={playbackTime(time) + ' / ' + playbackTime(duration)}
          value={duration ? Math.min(time, duration) : 0} disabled={!src || !duration}
          onChange={event => {
            if (!player.current) return;
            const next = event.currentTarget.valueAsNumber;
            player.current.currentTime = next;
            setTime(next);
          }} />
        <span className="space-video-time" aria-hidden>{playbackTime(time)}</span>
      </div>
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
