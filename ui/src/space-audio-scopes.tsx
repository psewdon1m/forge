import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import {
  publishAudioPosition, useAudioMeasurement, useAudioPosition, useOscilloscopeSegment, useSpectrumSettings,
  type AudioScopeSource, type SpectrumChannel,
} from './audio-scope-media';
import {
  bandAt, envelopeAt, frequencyAt, spectrumChannel, spectrumColumn, spectrumLevel, spectrumSlice, traceWindow,
  type TimeRange, type TraceChannel, type TraceSettings, type WaveformMode,
} from './audio-scope-data';
import { drawAudioScope, hzLabel, intensityGradient, makeHeatmap, plotRegion, scopeFloor } from './audio-scope-plot';
import { playbackTime } from './media-controls';

export const audioScopeTypes = {
  frequencySpectrum: 'forge.frequency-spectrum', spectrogram: 'forge.spectrogram', audioWaveform: 'forge.audio-waveform',
  oscilloscope: 'forge.oscilloscope',
} as const;
export type AudioScopeKind = keyof typeof audioScopeTypes;
export function audioScopeKind(kind: string): kind is AudioScopeKind {
  return Object.hasOwn(audioScopeTypes, kind);
}

export const audioScopeLabels: Record<AudioScopeKind, string> = {
  frequencySpectrum: 'Frequency Spectrum', spectrogram: 'Spectrogram', audioWaveform: 'Audio Waveform', oscilloscope: 'Oscilloscope',
};

const spectralChannels: [SpectrumChannel, string][] = [
  ['power', 'Stereo Power'], ['left', 'Left'], ['right', 'Right'],
  ['mid', 'Mid'], ['side', 'Side'], ['overlay', 'L/R Overlay'],
];
const waveformModes: [WaveformMode, string][] = [
  ['envelope', 'Stereo Envelope'], ['split', 'Stereo Split'], ['mid', 'Mid'], ['side', 'Side'], ['rms', 'Peak + RMS'],
];
const traceChannels: [TraceChannel, string][] = [
  ['overlay', 'L/R Overlay'], ['left', 'Left'], ['right', 'Right'], ['mid', 'Mid'], ['side', 'Side'],
];
const defaultTrace: TraceSettings = { ms: 20, scale: 0, channel: 'overlay', trigger: 'off', level: 0, points: false };
const decibels = (value: number) => value ? 20 * Math.log10(Math.abs(value)) : -Infinity;

type Cursor = { x: number; y: number; across: number; high: number; inPlot: boolean };
function scopePoint(event: PointerEvent<HTMLDivElement>): Cursor {
  const current = event.currentTarget;
  const bounds = current.getBoundingClientRect();
  const x = (event.clientX - bounds.left) * current.clientWidth / bounds.width;
  const y = (event.clientY - bounds.top) * current.clientHeight / bounds.height;
  const plot = plotRegion(current.clientWidth, current.clientHeight, true);
  const across = (x - plot.left) / plot.width;
  const high = 1 - (y - plot.top) / plot.height;
  return { x, y, across: Math.max(0, Math.min(1, across)), high, inPlot: across >= 0 && across <= 1 && high >= 0 && high <= 1 };
}

export function SpaceAudioScope({ kind, source, active = true, expanded = false }: {
  kind: AudioScopeKind; source?: AudioScopeSource; active?: boolean; expanded?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawFrame = useRef<() => void>(undefined);
  const drag = useRef<{ start: number; original: TimeRange }>(undefined);
  const [selection, setSelection] = useState<TimeRange>();
  const [cursor, setCursor] = useState<Cursor>();
  const [zoom, setZoom] = useState<{ versionId: string; range: TimeRange }>();
  const [waveform, setWaveform] = useState<WaveformMode>('envelope');
  const [traceSettings, setTraceSettings] = useState(defaultTrace);
  const [smoothing, setSmoothing] = useState(false);
  const [peakHold, setPeakHold] = useState(false);
  const [intensityFloor, setIntensityFloor] = useState(scopeFloor);
  const [spectral, setSpectral] = useSpectrumSettings(source);
  const time = useAudioPosition(source, active);
  const oscilloscope = kind === 'oscilloscope';
  const spectrum = kind === 'frequencySpectrum';
  const spectrogram = kind === 'spectrogram';
  const waveformScope = kind === 'audioWaveform';
  const frequencyScope = spectrum || spectrogram;
  const timeOverview = spectrogram || waveformScope;
  const result = useAudioMeasurement(source, active && !oscilloscope, frequencyScope ? spectral.fftSize : 4096);
  const segment = useOscilloscopeSegment(source, active && oscilloscope, time);
  const data = result?.data;
  const trace = useMemo(() => segment?.data && traceWindow(segment.data, time, traceSettings), [segment?.data, time, traceSettings]);
  const media = data ?? segment?.data;
  const error = result?.error ?? segment?.error;
  const channel = spectrogram && spectral.channel === 'overlay' ? 'power' : spectral.channel;
  const heatmap = useMemo(() => spectrogram && data ? makeHeatmap(data, channel, intensityFloor) : undefined,
    [spectrogram, data, channel, intensityFloor]);
  const column = spectrum && data ? spectrumColumn(data, time) : 0;
  const spectralLines = useMemo(() => spectrum && data
    ? spectrumSlice(data, column * data.hopSize / data.sampleRate, { channel, smoothing, peakHold: false }) : undefined,
    [spectrum, data, column, channel, smoothing]);
  const retainedPeaks = useMemo(() => spectrum && data && peakHold
    ? spectrumSlice(data, column * data.hopSize / data.sampleRate, { channel, smoothing: false, peakHold: true }) : undefined,
    [spectrum, data, column, channel, peakHold]);
  const tracePeak = useMemo(() => {
    let value = 0;
    if (trace) for (let channel = 0; channel < trace.labels.length; channel++) {
      for (let frame = 0; frame < trace.length; frame++) value = Math.max(value, Math.abs(trace.at(frame, channel)));
    }
    return value;
  }, [trace]);
  const peak = Math.max(0, ...(data?.peaks.map(item => Math.abs(item.value)) ?? []));
  const amplitude = oscilloscope && traceSettings.scale > 0 ? traceSettings.scale : Math.max(1, Math.ceil((oscilloscope ? tracePeak : peak) * 10) / 10);
  const duration = media?.duration ?? 1;
  const range = zoom && zoom.versionId === source?.versionId ? zoom.range : { start: 0, end: duration };
  const { start: rangeStart, end: rangeEnd } = range;

  useLayoutEffect(() => {
    const output = canvas.current;
    const context = output?.getContext('2d', { alpha: false });
    if (!output || !context) return;
    drawFrame.current = () => {
      const { clientWidth: width, clientHeight: height } = output;
      if (!width || !height) return;
      const scale = Math.max(expanded ? 1 : 2, window.devicePixelRatio);
      const bufferWidth = Math.round(width * scale);
      const bufferHeight = Math.round(height * scale);
      if (output.width !== bufferWidth) output.width = bufferWidth;
      if (output.height !== bufferHeight) output.height = bufferHeight;
      context.setTransform(bufferWidth / width, 0, 0, bufferHeight / height, 0, 0);
      drawAudioScope(context, kind, width, height, {
        expanded, range: { start: rangeStart, end: rangeEnd }, data, trace, spectrum: spectralLines, retainedPeaks,
        heatmap, linear: spectral.linear, waveform, amplitude, traceSettings,
      });
    };
    drawFrame.current();
  }, [kind, expanded, rangeStart, rangeEnd, data, trace, spectralLines, retainedPeaks, heatmap, spectral.linear, waveform, amplitude, traceSettings]);

  useLayoutEffect(() => {
    if (!active || !canvas.current) return;
    const resize = new ResizeObserver(() => drawFrame.current?.());
    resize.observe(canvas.current);
    return () => resize.disconnect();
  }, [active]);

  function inspect(at: number) {
    if (source) publishAudioPosition(source.projectId, source.versionId, Math.max(0, Math.min(duration, at)));
  }
  function setRange(next: TimeRange) {
    if (!data || !source) return;
    const minSpan = (spectrogram ? data.hopSize : data.envelopeStep) / data.sampleRate;
    if (next.end - next.start >= minSpan) setZoom({ versionId: source.versionId, range: next });
  }
  function zoomAt(multiplier: number) {
    const span = Math.min(duration, (rangeEnd - rangeStart) * multiplier);
    const pivot = Math.max(rangeStart, Math.min(rangeEnd, time));
    const start = Math.max(0, Math.min(duration - span, pivot - span / 2));
    setRange({ start, end: start + span });
  }
  function dragRange(across: number): TimeRange | undefined {
    if (!drag.current) return undefined;
    const { original, start } = drag.current;
    const at = original.start + across * (original.end - original.start);
    return { start: Math.min(start, at), end: Math.max(start, at) };
  }

  function measurement(point: Cursor) {
    const { across, high } = point;
    if (trace) {
      const index = Math.min(trace.length - 1, Math.round(across * trace.span));
      const values = trace.labels.map((label, channel) => label + ' ' + trace.at(index, channel).toFixed(4));
      return (1000 * index / trace.sampleRate).toFixed(3) + ' ms · ' + values.join(' · ') + ' · sample ' + (trace.firstSample + index);
    }
    if (!data) return '';
    const seconds = rangeStart + across * (rangeEnd - rangeStart);
    if (frequencyScope) {
      const hz = frequencyAt(spectrum ? across : high, data.sampleRate / 2, spectral.linear);
      const band = bandAt(data, hz);
      const prefix = spectrogram ? seconds.toFixed(3) + ' s · ' : '';
      const lines = spectralLines?.map(values => values[band]) ??
        [spectrumLevel(data, spectrumColumn(data, seconds), band, spectrumChannel(data, channel))];
      return prefix + hzLabel(hz) + ' · ' + lines.map((value, index) =>
        (lines.length === 2 ? ['L ', 'R '][index] : '') + value.toFixed(2) + ' dBFS').join(' · ');
    }
    const bucket = Math.floor(seconds * data.sampleRate / data.envelopeStep);
    const right = waveform === 'split' && data.channels === 2 && high < .5;
    const value = envelopeAt(data, bucket, waveform, right ? 1 : 0);
    const lane = waveform === 'split' && data.channels === 2 ? (right ? 'R · ' : 'L · ') : '';
    return seconds.toFixed(3) + ' s · ' + lane + 'min ' + value.min.toFixed(4) + ' · max ' + value.max.toFixed(4) +
      (waveform === 'rms' ? ' · RMS ' + value.rms.toFixed(4) : '');
  }

  const channelName = media?.channels === 1 ? 'Mono' : spectralChannels.find(([value]) => value === channel)?.[1];
  const modeLabel = oscilloscope ? traceChannels.find(([value]) => value === traceSettings.channel)?.[1]
    : waveformScope ? waveformModes.find(([value]) => value === waveform)?.[1] : channelName;
  const channels = media && (media.sourceChannels > 2 ? 'first 2 of ' + media.sourceChannels + ' ch' : media.channels === 1 ? 'Mono' : modeLabel);
  const caption = !source ? 'Connect one audio or video file' : error ?? (media
    ? source.name + ' · ' + hzLabel(media.sampleRate) + ' · ' + channels +
      ' · ' + (trace ? trace.time.toFixed(3) + ' s' : playbackTime(Math.min(time, duration))) : 'Analyzing audio…');
  const readout = cursor && measurement(cursor);
  const plot = plotRegion(0, 0, expanded);
  const playhead = (time - rangeStart) / (rangeEnd - rangeStart);
  const peaks = waveformScope ? data?.peaks : undefined;
  const over = Boolean((peaks && peaks.some(channel => channel.over > 0)) || (oscilloscope && tracePeak > 1));
  const showLegend = trace?.labels.length === 2 || (spectrum && channel === 'overlay' && data?.channels === 2) ||
    (waveformScope && waveform === 'split' && data?.channels === 2);

  return <section className={'audio-scope' + (expanded ? ' audio-scope-expanded' : '')}>
    <div className="audio-scope-details">
      <span role={error ? 'alert' : undefined}>{caption}</span>
      {!expanded && over && <span className="audio-scope-over">Above 0 dBFS</span>}
      {expanded && <output aria-label="Audio scope measurement">{readout || (oscilloscope && trace
        ? 'Sample ' + trace.firstSample : frequencyScope && data ? 'dBFS' : '')}</output>}
    </div>
    {expanded && media && <div className="audio-scope-controls">
      {frequencyScope && <>
        <label>FFT size<select aria-label="FFT size" value={spectral.fftSize} onChange={event => setSpectral({ fftSize: Number(event.currentTarget.value) })}>
          {[1024, 2048, 4096, 8192].map(size => <option key={size}>{size}</option>)}
        </select></label>
        {media.channels === 2 && <label>Channel<select aria-label="Channel" value={channel} onChange={event => setSpectral({ channel: event.currentTarget.value as SpectrumChannel })}>
          {spectralChannels.filter(([value]) => spectrum || value !== 'overlay').map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>}
        <label>Frequency scale<select aria-label="Frequency scale" value={spectral.linear ? 'linear' : 'log'} onChange={event => setSpectral({ linear: event.currentTarget.value === 'linear' })}>
          <option value="log">Logarithmic</option><option value="linear">Linear</option>
        </select></label>
        {spectrum && <>
          <label><input type="checkbox" checked={smoothing} onChange={event => setSmoothing(event.currentTarget.checked)} /> Smoothing · 150 ms</label>
          <label><input type="checkbox" checked={peakHold} onChange={event => setPeakHold(event.currentTarget.checked)} /> Peak hold · 1 s</label>
        </>}
        {spectrogram && <label>Intensity floor<select aria-label="Intensity floor" value={intensityFloor} onChange={event => setIntensityFloor(Number(event.currentTarget.value))}>
          {[-100, -80, -60, -40].map(value => <option key={value}>{value}</option>)}
        </select></label>}
      </>}
      {waveformScope && <label>Display<select aria-label="Display" value={waveform} onChange={event => setWaveform(event.currentTarget.value as WaveformMode)}>
        {waveformModes.filter(([value]) => media.channels === 2 || value === 'envelope' || value === 'rms').map(([value, label]) =>
          <option key={value} value={value}>{media.channels === 1 && value === 'envelope' ? 'Envelope' : label}</option>)}
      </select></label>}
      {oscilloscope && <>
        <label>Timebase<select aria-label="Timebase" value={traceSettings.ms} onChange={event => setTraceSettings({ ...traceSettings, ms: Number(event.currentTarget.value) })}>
          {[1, 2, 5, 10, 20, 50, 100].map(ms => <option value={ms} key={ms}>{ms} ms</option>)}
        </select></label>
        <label>Vertical scale<select aria-label="Vertical scale" value={traceSettings.scale} onChange={event => setTraceSettings({ ...traceSettings, scale: Number(event.currentTarget.value) })}>
          <option value={0}>Auto</option>{[.1, .25, .5, 1, 2, 4].map(scale => <option value={scale} key={scale}>±{scale}</option>)}
        </select></label>
        {media.channels === 2 && <label>Channel<select aria-label="Channel" value={traceSettings.channel}
          onChange={event => setTraceSettings({ ...traceSettings, channel: event.currentTarget.value as TraceChannel })}>
          {traceChannels.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>}
        <label>Trigger<select aria-label="Trigger" value={traceSettings.trigger} onChange={event => setTraceSettings({ ...traceSettings, trigger: event.currentTarget.value as TraceSettings['trigger'] })}>
          <option value="off">Off</option><option value="rising">Rising edge</option><option value="falling">Falling edge</option>
        </select></label>
        {traceSettings.trigger !== 'off' && <label>Trigger level<input type="number" step=".05" value={traceSettings.level}
          onChange={event => setTraceSettings({ ...traceSettings, level: event.currentTarget.valueAsNumber || 0 })} /></label>}
        <label><input type="checkbox" checked={traceSettings.points}
          onChange={event => setTraceSettings({ ...traceSettings, points: event.currentTarget.checked })} /> Sample points</label>
      </>}
      {timeOverview && <div className="audio-scope-zoom">
        <button type="button" onClick={() => zoomAt(.5)}>Zoom in</button>
        <button type="button" disabled={rangeEnd - rangeStart >= duration} onClick={() => zoomAt(2)}>Zoom out</button>
        <button type="button" disabled={!zoom} onClick={() => setZoom(undefined)}>Reset time view</button>
      </div>}
    </div>}
    {expanded && media && <div className="audio-scope-legend">
      {data && frequencyScope && <span>FFT {data.fftSize} · Hann · Hop {data.hopSize} samples · {
        (1000 * data.fftSize / data.sampleRate).toFixed(2)} ms window · Δf {(data.sampleRate / data.fftSize).toFixed(2)} Hz · {
        channel === 'power' && data.channels === 2 ? 'mean L/R power' : channelName
      } · band peak · Nyquist {hzLabel(data.sampleRate / 2)}</span>}
      {result?.pending && <span role="status">Computing FFT {spectral.fftSize}…</span>}
      {data && waveformScope && <span>{data.envelopeStep} samples/bin · {
        modeLabel === 'Stereo Envelope' && data.channels === 2 ? 'L/R extrema' : modeLabel
      }</span>}
      {showLegend && <span className="audio-scope-channel-legend"><b>L</b><b>R</b></span>}
      {trace && <span>{trace.length} samples · {trace.time.toFixed(6)} s{traceSettings.trigger !== 'off' && (trace.triggered ? ' · triggered' : ' · waiting for crossing')}</span>}
      {peaks?.map((entry, index) => <span key={index} className={entry.over ? 'audio-scope-over' : undefined}>
        {peaks.length === 1 ? 'Peak' : (index === 0 ? 'L peak' : 'R peak')} {Math.abs(entry.value).toFixed(4)} ({
          entry.value === 0 ? '−∞' : decibels(entry.value).toFixed(2)} dBFS) at {(entry.sample / media.sampleRate).toFixed(3)} s
        {entry.over ? ' · ' + entry.over + (entry.over === 1 ? ' sample' : ' samples') + ' above 0 dBFS' : ''}
      </span>)}
      {oscilloscope && over && <span className="audio-scope-over">Window peak {tracePeak.toFixed(4)} (+{decibels(tracePeak).toFixed(2)} dBFS)</span>}
      {spectrogram && <span className="audio-scope-intensity" aria-label="Intensity in dBFS">
        {intensityFloor}<i style={{ background: intensityGradient }} />+6 dBFS
      </span>}
    </div>}
    <div className="audio-scope-plot" onPointerMove={expanded ? event => {
      const point = scopePoint(event);
      setCursor(point.inPlot ? point : undefined);
      if (drag.current) setSelection(dragRange(point.across));
    } : undefined} onPointerLeave={expanded ? () => setCursor(undefined) : undefined}
      onPointerDown={expanded && timeOverview && data ? event => {
        if (event.button !== 0) return;
        const point = scopePoint(event);
        if (!point.inPlot) return;
        drag.current = { start: rangeStart + point.across * (rangeEnd - rangeStart), original: range };
        event.currentTarget.setPointerCapture(event.pointerId);
      } : undefined}
      onPointerUp={expanded && timeOverview ? event => {
        if (!drag.current) return;
        const point = scopePoint(event);
        const next = dragRange(point.across);
        const from = drag.current.start;
        drag.current = undefined;
        setSelection(undefined);
        if (next && (next.end - next.start) / (rangeEnd - rangeStart) > .015) setRange(next);
        else inspect(from);
      } : undefined}
      onPointerCancel={() => { drag.current = undefined; setSelection(undefined); }}>
      <canvas ref={canvas} role="img" data-ready={Boolean(media)} aria-label={audioScopeLabels[kind] + ' plot'} />
      {timeOverview && data && <div aria-hidden="true" className="audio-scope-playhead" style={{
        inset: [plot.top, plot.right, plot.bottom, plot.left].map(value => value + 'px').join(' '),
      }}>
        {playhead >= 0 && playhead <= 1 && <span style={{ left: playhead * 100 + '%' }} />}
        {selection && <em style={{
          left: (selection.start - rangeStart) / (rangeEnd - rangeStart) * 100 + '%',
          right: (rangeEnd - selection.end) / (rangeEnd - rangeStart) * 100 + '%',
        }} />}
      </div>}
      {expanded && cursor && (data || trace?.length) ? <span className="audio-scope-cursor" aria-hidden="true" style={{ left: cursor.x, top: cursor.y }} /> : null}
    </div>
    {expanded && source && media && <label className="audio-scope-position">Analysis position
      <input type="range" className="comparison-slider" aria-label="Analysis position" min={0} max={duration} step={1 / media.sampleRate} value={Math.min(time, duration)}
        onChange={event => inspect(event.currentTarget.valueAsNumber)} />
      <span>{Math.min(time, duration).toFixed(3)} s / {playbackTime(duration)}</span>
    </label>}
  </section>;
}
