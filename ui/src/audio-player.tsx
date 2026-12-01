import { useEffect, useRef, useState } from 'react';
import { MediaControls, useMediaWaveform } from './media-controls';
import { requestPlaybackSource, useMediaClock, useMediaPlaying } from './media-playback';
import { audioFormats, publishAudioPosition } from './audio-scope-media';
import { useDesktopPreferences } from './use-settings';
import type { AssetSelection } from './project-api';

export { audioFormats };

export function AudioPlayer({ name, projectId, nodeId, versionId, cover, viewer, active = true }: AssetSelection & {
  name: string; cover?: string; viewer?: boolean; active?: boolean;
}) {
  const element = useRef<HTMLAudioElement>(null);
  const { playbackVolume, loopMedia } = useDesktopPreferences();
  const restart = useRef<{ time: number; playing: boolean }>(undefined);
  const [requested, setRequested] = useState(active);
  const [src, setSrc] = useState<string>();
  const [compatible, setCompatible] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const reportPlaying = useMediaPlaying();
  useMediaClock(element, playing, projectId, versionId, setTime);
  const [volume, setVolume] = useState(playbackVolume / 100);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState('');
  const waveform = useMediaWaveform(src);
  useEffect(() => {
    if (!viewer && element.current) element.current.volume = playbackVolume / 100;
  }, [playbackVolume, viewer]);

  useEffect(() => {
    if (active) setRequested(true);
  }, [active]);

  useEffect(() => {
    const api = window.forge?.project;
    if (!api || !requested) return;
    const controller = new AbortController();
    const { signal } = controller;
    let lease: string | undefined;
    setSrc(undefined);
    setError('');
    void requestPlaybackSource(() => api.viewerAsset({ projectId, nodeId, versionId, audioCompatibility: compatible }), signal).then(reply => {
      if (!reply) return;
      if (!reply.ok) {
        if (!signal.aborted) setError(reply.error.message);
        return;
      }
      if (signal.aborted) { void api.videoRelease(reply.value.src).catch(() => {}); return; }
      lease = reply.value.src;
      setSrc(lease);
    }).catch(() => { if (!signal.aborted) setError('Could not open this audio file.'); });
    return () => {
      controller.abort();
      if (lease) void api.videoRelease(lease).catch(() => {});
    };
  }, [requested, compatible, projectId, nodeId, versionId]);

  const seek = (next: number) => {
    if (element.current) element.current.currentTime = next;
    setTime(next);
    publishAudioPosition(projectId, versionId, next);
  };
  const play = (audio: HTMLAudioElement) => {
    void audio.play().catch(error => {
      if (error?.name !== 'AbortError') setError('Could not start audio playback.');
    });
  };

  return <section className={viewer ? 'file-viewer-audio' : 'space-audio-preview'} aria-label={viewer ? 'Audio player' : 'Audio preview'}>
    {cover && <img className="asset-card-preview audio-cover" src={cover} alt="" draggable={false} />}
    {src && <audio ref={element} aria-label={name} src={src} preload="metadata" loop={loopMedia}
      onLoadedMetadata={({ currentTarget: audio }) => {
        audio.volume = viewer ? volume : playbackVolume / 100;
        audio.muted = muted;
        const previous = restart.current;
        restart.current = undefined;
        if (previous) {
          seek(Math.min(previous.time, audio.duration));
          if (previous.playing) play(audio);
        }
      }}
      onDurationChange={({ currentTarget: audio }) => setDuration(Number.isFinite(audio.duration) ? audio.duration : 0)}
      onTimeUpdate={({ currentTarget: audio }) => {
        setTime(audio.currentTime);
      }}
      onSeeked={({ currentTarget: audio }) => publishAudioPosition(projectId, versionId, audio.currentTime)}
      onPlay={() => { setPlaying(true); reportPlaying(true); }}
      onPause={() => { setPlaying(false); reportPlaying(false); }}
      onEnded={() => { setPlaying(false); reportPlaying(false); }}
      onError={() => {
        if (!compatible) { restart.current = { time, playing }; setCompatible(true); }
        else { setError('The local decoder could not play this audio.'); reportPlaying(false); }
      }} />}
    <MediaControls media="audio" time={time} duration={duration} playing={playing} opening={!src}
      waveform={waveform?.peaks} frame={waveform?.sampleRate ? 'Sample ' + Math.floor(time * waveform.sampleRate) : undefined}
      onSeek={seek} onPlayPause={() => {
        const audio = element.current;
        if (audio?.paused) play(audio);
        else audio?.pause();
      }}
      sound={viewer ? { volume, muted, onVolume: next => {
        setVolume(next);
        if (element.current) element.current.volume = next;
      }, onMute: () => {
        setMuted(!muted);
        if (element.current) element.current.muted = !muted;
      } } : undefined} />
    {error && <p role="alert" className="space-video-error">{error}</p>}
  </section>;
}
