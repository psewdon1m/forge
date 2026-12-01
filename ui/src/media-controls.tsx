import { Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

export function useMediaWaveformState(src?: string) {
  const [sample, setSample] = useState<{ media: string; waveform: { peaks: string; sampleRate?: number } | null }>();
  useEffect(() => {
    if (!src) return;
    let active = true;
    void window.forge?.project.mediaWaveform(src).then(reply => {
      if (active && reply.ok) setSample({ media: src, waveform: reply.value });
    }).catch(() => {});
    return () => { active = false; };
  }, [src]);
  return src && sample?.media === src ? sample.waveform : undefined;
}

export function useMediaWaveform(src?: string) {
  return useMediaWaveformState(src) ?? undefined;
}

export function playbackTime(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const remainder = String(whole % 60).padStart(2, '0');
  return (hours ? hours + ':' + String(minutes).padStart(2, '0') : minutes) + ':' + remainder;
}

export function waveformPath(encoded: string) {
  const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  const peaks = new Int16Array(bytes.buffer);
  const columns = peaks.length / 2;
  const peak = peaks.reduce((maximum, value) => Math.max(maximum, Math.abs(value)), 1);
  const gain = Math.min(12, 32768 / peak);
  const y = (value: number) => (50 - 46 * value * gain / 32768).toFixed(2);
  const x = (column: number) => (1000 * column / columns).toFixed(2);
  const path = ['M0 ' + y(peaks[1])];
  for (let i = 0; i < columns; i++) path.push('L' + x(i + 1) + ' ' + y(peaks[2 * i + 1]));
  for (let i = columns - 1; i >= 0; i--) path.push('L' + x(i) + ' ' + y(peaks[2 * i]));
  return path.join(' ') + 'Z';
}

export function MediaControls({ media, time, duration, playing, opening, onPlayPause, onSeek, frame, waveform, sound }: {
  media: 'audio' | 'video' | 'animation'; time: number; duration: number; playing: boolean; opening?: boolean;
  onPlayPause: () => void; onSeek: (time: number) => void; frame?: string; waveform?: string;
  sound?: { volume: number; muted: boolean; onVolume: (value: number) => void; onMute: () => void };
}) {
  const PlayIcon = playing ? Pause : Play;
  const SoundIcon = sound?.muted || sound?.volume === 0 ? VolumeX : Volume2;
  const outline = useMemo(() => waveform && waveformPath(waveform), [waveform]);
  return <div className="space-video-controls nodrag nopan" onClick={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()} onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation(); }}>
    <button type="button" data-media-play-toggle aria-label={(playing ? 'Pause ' : 'Play ') + media} disabled={opening}
      onClick={onPlayPause}><PlayIcon size={14} aria-hidden /></button>
    <input className="comparison-slider media-seek" type="range" aria-label={'Seek ' + media} min={0} max={duration || 1} step="any"
      aria-valuetext={playbackTime(time) + ' / ' + playbackTime(duration)} value={duration ? Math.min(time, duration) : 0}
      disabled={!duration} onChange={event => onSeek(event.currentTarget.valueAsNumber)} />
    <span className="space-video-time">{playbackTime(time)}</span>
    {frame && <span className="space-video-time" aria-label="Frame counter">{frame}</span>}
    {sound && <div className="media-sound">
      <button type="button" aria-label={sound.muted ? 'Unmute' : 'Mute'} aria-pressed={sound.muted} onClick={sound.onMute}>
        <SoundIcon size={15} aria-hidden />
      </button>
      <input className="comparison-slider media-volume" type="range" aria-label="Volume" min={0} max={1} step={.01}
        value={sound.volume} onChange={event => sound.onVolume(event.currentTarget.valueAsNumber)} />
    </div>}
    {outline && <div className="media-waveform" aria-label="Audio waveform" role="img"
      data-help="See the sound level across the timeline. Click to seek to that point."
      onPointerDown={event => {
        const box = event.currentTarget.getBoundingClientRect();
        if (box.width && duration) onSeek(duration * Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)));
      }}>
      <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
        <line className="media-waveform-axis" x1="0" x2="1000" y1="50" y2="50" />
        <path className="media-waveform-shape" d={outline} />
      </svg>
      <span className="media-waveform-playhead" style={{ left: duration ? Math.min(100, 100 * time / duration) + '%' : '0%' }} />
    </div>}
  </div>;
}
