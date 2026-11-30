
import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useAudioMeasurement, useAudioPosition, type AudioMeasurement, type AudioScopeSource } from './audio-scope-media';
import { playbackTime } from './media-controls';

export const audioScopeTypes = {
  frequencySpectrum: 'forge.frequency-spectrum', spectrogram: 'forge.spectrogram', audioWaveform: 'forge.audio-waveform',
} as const;
export type AudioScopeKind = keyof typeof audioScopeTypes;
export function audioScopeKind(kind: string): kind is AudioScopeKind {
  return Object.hasOwn(audioScopeTypes, kind);
}

export const audioScopeLabels: Record<AudioScopeKind, string> = {
  frequencySpectrum: 'Frequency Spectrum', spectrogram: 'Spectrogram', audioWaveform: 'Audio Waveform',
};
const floor = -100;
const minimumHz = 20;
const levels = [-100, -75, -50, -25, 0];
const amplitudes = [-1, -.5, 0, .5, 1];
type Plot = { left: number; top: number; width: number; height: number };
type Cursor = { x: number; y: number; across: number; high: number };

function region(width: number, height: number, expanded: boolean): Plot {
  const left = expanded ? 72 : 39;
  const top = expanded ? 18 : 8;
  return { left, top, width: Math.max(1, width - left - (expanded ? 27 : 15)),
    height: Math.max(1, height - top - (expanded ? 42 : 25)) };
}

function hzLabel(frequency: number) {
  return frequency >= 1000 ? (frequency / 1000).toFixed(frequency % 1000 ? 1 : 0) + ' kHz' : frequency.toFixed(0) + ' Hz';
}

function db(value: number) {
  return floor + value * -floor / 255;
}

function timeColumn(data: AudioMeasurement, time: number) {
  return Math.max(0, Math.min(data.columns - 1, Math.floor(time / data.step)));
}

function heatmap(data: AudioMeasurement) {
  const canvas = document.createElement('canvas');
  canvas.width = data.columns;
  canvas.height = data.bands;
  const context = canvas.getContext('2d');
  if (!context) return;
  const image = context.createImageData(canvas.width, canvas.height);
  const stops = [[20, 20, 20], [50, 33, 85], [129, 45, 115], [218, 83, 79], [253, 177, 90], [255, 245, 196]];
  for (let row = 0; row < canvas.height; row++) {
    for (let column = 0; column < canvas.width; column++) {
      const band = canvas.height - 1 - row;
      const index = (row * canvas.width + column) * 4;
      const intensity = data.spectrum[column * canvas.height + band] / 255 * (stops.length - 1);
      const step = Math.min(stops.length - 2, Math.floor(intensity));
      for (let channel = 0; channel < 3; channel++) {
        image.data[index + channel] = stops[step][channel] + (stops[step + 1][channel] - stops[step][channel]) * (intensity - step);
      }
      image.data[index + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

function draw(context: CanvasRenderingContext2D, kind: AudioScopeKind, width: number, height: number,
  expanded: boolean, data: AudioMeasurement | undefined, time: number, map?: HTMLCanvasElement) {
  context.fillStyle = '#161616';
  context.fillRect(0, 0, width, height);
  const plot = region(width, height, expanded);
  const right = plot.left + plot.width;
  const bottom = plot.top + plot.height;
  const spectrum = kind === 'frequencySpectrum';
  const nyquist = data ? data.sampleRate / 2 : 24000;
  const frequencyRatio = (frequency: number) => Math.log(frequency / minimumHz) / Math.log(nyquist / minimumHz);
  const y = (ratio: number) => bottom - ratio * plot.height;
  const x = (ratio: number) => plot.left + ratio * plot.width;

  if (map && data) {
    const columns = data.duration / data.step;
    context.drawImage(map, 0, 0, columns, map.height, plot.left, plot.top, plot.width, plot.height);
  }
  context.lineWidth = 1;
  context.strokeStyle = map ? '#ffffff2b' : '#383838';
  context.fillStyle = '#d0d0d0';
  context.font = (expanded ? 12 : 9) + 'px "IBM Plex Mono", monospace';
  context.textBaseline = 'middle';
  context.textAlign = 'right';
  function row(ratio: number, label: string) {
    const position = y(ratio);
    context.beginPath();
    context.moveTo(plot.left, position);
    context.lineTo(right, position);
    context.stroke();
    context.fillText(label, plot.left - 5, position);
  }
  if (kind === 'spectrogram') {
    for (const frequency of [20, 100, 1000, 10000]) {
      if (frequency <= nyquist) row(frequencyRatio(frequency), hzLabel(frequency));
    }
    if (nyquist > 14000) row(1, hzLabel(nyquist));
  } else if (spectrum) {
    for (const level of levels) row((level - floor) / -floor, String(level));
  } else {
    for (const amplitude of amplitudes) row((amplitude + 1) / 2, String(amplitude));
  }
  context.textAlign = 'center';
  function column(ratio: number, label: string) {
    const position = x(ratio);
    context.beginPath();
    context.moveTo(position, plot.top);
    context.lineTo(position, bottom);
    context.stroke();
    context.fillText(label, position, bottom + 11, Math.max(1, 1.9 * Math.min(position, width - position)));
  }
  if (spectrum) {
    const ticks = expanded ? [20, 50, 100, 250, 1000, 2500, 5000, 10000] : [20, 100, 1000, 10000];
    for (const frequency of ticks) {
      if (frequency <= nyquist) column(frequencyRatio(frequency), hzLabel(frequency));
    }
  } else if (data) {
    const divisions = expanded && data.duration >= 10 ? 8 : data.duration >= 4 ? 4 : 2;
    for (let i = 0; i <= divisions; i++) {
      const at = data.duration * i / divisions;
      const label = data.duration < 10 ? at.toFixed(1) + ' s' : playbackTime(at);
      column(i / divisions, label);
    }
  }
  if (!data) return;

  context.save();
  context.beginPath();
  context.rect(plot.left, plot.top, plot.width, plot.height);
  context.clip();
  if (spectrum) {
    const start = timeColumn(data, time) * data.bands;
    const gradient = context.createLinearGradient(plot.left, 0, right, 0);
    gradient.addColorStop(0, '#65c9ad');
    gradient.addColorStop(.55, '#77a9f0');
    gradient.addColorStop(1, '#c3a4ea');
    context.beginPath();
    context.moveTo(plot.left, bottom);
    for (let band = 0; band < data.bands; band++) {
      const level = data.spectrum[start + band] / 255;
      const relative = band / data.bands;
      context.lineTo(x(relative), y(level));
      context.lineTo(x((band + 1) / data.bands), y(level));
    }
    context.lineTo(right, bottom);
    context.closePath();
    context.globalAlpha = .22;
    context.fillStyle = gradient;
    context.fill();
    context.globalAlpha = 1;
    context.strokeStyle = gradient;
    context.stroke();
  } else {
    if (kind === 'audioWaveform') {
      context.fillStyle = '#80c3e9';
      context.beginPath();
      const bin = (column: number, side: number) => {
        const amplitude = data.envelope[column * 2 + side] / 32768;
        const height = y((amplitude + 1) / 2);
        context.lineTo(x((column + (1 - side)) * data.step / data.duration), height);
        context.lineTo(x((column + side) * data.step / data.duration), height);
      };
      for (let i = 0; i < data.columns; i++) bin(i, 1);
      for (let i = data.columns - 1; i >= 0; i--) bin(i, 0);
      context.closePath();
      context.fill();
    }
    context.strokeStyle = '#f0eee5';
    const playhead = x(Math.max(0, Math.min(1, time / data.duration)));
    context.beginPath();
    context.moveTo(playhead, plot.top);
    context.lineTo(playhead, bottom);
    context.stroke();
  }
  context.restore();
}

export function SpaceAudioScope({ kind, source, active = true, expanded = false }: {
  kind: AudioScopeKind; source?: AudioScopeSource; active?: boolean; expanded?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [cursor, setCursor] = useState<Cursor>();
  const [inspection, setInspection] = useState<{ versionId: string; playerTime: number; time: number }>();
  const playerTime = useAudioPosition(source, active);
  const manualTime = inspection && inspection.versionId === source?.versionId && inspection.playerTime === playerTime
    ? inspection.time : undefined;
  const time = manualTime ?? playerTime;
  const result = useAudioMeasurement(source, active);
  const data = result?.data;
  const map = useMemo(() => kind === 'spectrogram' && data ? heatmap(data) : undefined, [kind, data]);
  useLayoutEffect(() => {
    const output = canvas.current;
    if (!output) return;
    const context = output.getContext('2d', { alpha: false });
    if (!context) return;
    function render() {
      const { clientWidth: width, clientHeight: height } = output!;
      if (!width || !height) return;
      const scale = Math.max(expanded ? 1 : 2, window.devicePixelRatio);
      const bufferWidth = Math.round(width * scale);
      const bufferHeight = Math.round(height * scale);
      if (output!.width !== bufferWidth) output!.width = bufferWidth;
      if (output!.height !== bufferHeight) output!.height = bufferHeight;
      context!.setTransform(bufferWidth / width, 0, 0, bufferHeight / height, 0, 0);
      draw(context!, kind, width, height, expanded, data, time, map);
    }
    render();
    if (!active) return;
    const resize = new ResizeObserver(render);
    resize.observe(output);
    return () => resize.disconnect();
  }, [active, expanded, kind, data, time, map]);

  function track(event: PointerEvent<HTMLDivElement>) {
    if (!data) return;
    const current = event.currentTarget;
    const bounds = current.getBoundingClientRect();
    const x = (event.clientX - bounds.left) * current.clientWidth / bounds.width;
    const y = (event.clientY - bounds.top) * current.clientHeight / bounds.height;
    const plot = region(current.clientWidth, current.clientHeight, true);
    const across = (x - plot.left) / plot.width;
    const high = 1 - (y - plot.top) / plot.height;
    if (across < 0 || across > 1 || high < 0 || high > 1) { setCursor(undefined); return; }
    setCursor({ x, y, across, high });
  }

  function measurement({ across, high }: Cursor, data: AudioMeasurement) {
    const hz = (value: number) => hzLabel(minimumHz * (data.sampleRate / (2 * minimumHz)) ** value);
    const level = (column: number, band: number) => db(data.spectrum[column * data.bands +
      Math.min(data.bands - 1, Math.floor(data.bands * band))]).toFixed(1) + ' dBFS';
    const seconds = across * data.duration;
    const column = timeColumn(data, seconds);
    return kind === 'frequencySpectrum' ? hz(across) + ' · ' + level(timeColumn(data, time), across)
      : kind === 'spectrogram' ? seconds.toFixed(3) + ' s · ' + hz(high) + ' · ' + level(column, high)
      : seconds.toFixed(3) + ' s · min ' + (data.envelope[column * 2] / 32768).toFixed(3) +
        ' · max ' + (data.envelope[column * 2 + 1] / 32768).toFixed(3);
  }

  const caption = !source ? 'Connect one audio or video file' : result?.error ?? (data
    ? source.name + ' · ' + hzLabel(data.sampleRate) + ' · ' + (data.channels === 1 ? 'Mono' : 'Stereo analysis') +
      ' · ' + playbackTime(Math.min(time, data.duration)) : 'Analyzing audio…');
  return <section className={'audio-scope' + (expanded ? ' audio-scope-expanded' : '')}>
    <div className="audio-scope-details">
      <span role={result?.error ? 'alert' : undefined}>{caption}</span>
      {expanded && <output aria-label="Audio scope measurement">{cursor && data ? measurement(cursor, data) : data && kind !== 'audioWaveform' ? 'dBFS' : ''}</output>}
    </div>
    <div className="audio-scope-plot" onPointerMove={expanded ? track : undefined}
      onPointerLeave={expanded ? () => setCursor(undefined) : undefined}>
      <canvas ref={canvas} role="img" data-ready={Boolean(data)} aria-label={audioScopeLabels[kind] + ' plot'} />
      {expanded && cursor && data && <span className="audio-scope-cursor" aria-hidden="true" style={{ left: cursor.x, top: cursor.y }} />}
    </div>
    {expanded && source && data && <label className="audio-scope-position">Analysis position
      <input type="range" className="comparison-slider" min={0} max={data.duration} step="any" value={Math.min(time, data.duration)}
        onChange={event => setInspection({ versionId: source.versionId, playerTime, time: event.currentTarget.valueAsNumber })} />
      <span>{Math.min(time, data.duration).toFixed(3)} s / {playbackTime(data.duration)}</span>
    </label>}
  </section>;
}
