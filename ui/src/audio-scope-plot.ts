import type { AudioMeasurement, SpectrumChannel } from './audio-scope-media';
import type { AudioScopeKind } from './space-audio-scopes';
import { playbackTime } from './media-controls';
import { envelopeAt, frequencyAt, frequencyRatio, minimumHz, spectrumChannel, spectrumLevel, type TimeRange, type Trace, type TraceSettings, type WaveformMode } from './audio-scope-data';

export const scopeFloor = -100;
const spectrumCeiling = 6;
const colors = ['#80c3e9', '#efbb79'];
const intensityColors = [[20, 20, 20], [50, 33, 85], [129, 45, 115], [218, 83, 79], [253, 177, 90], [255, 245, 196]];
export const intensityGradient = 'linear-gradient(to right, ' + intensityColors.map(rgb => 'rgb(' + rgb.join(' ') + ')').join(', ') + ')';
const overColor = '#ff9877';

export function plotRegion(width: number, height: number, expanded: boolean) {
  const top = expanded ? 18 : 8;
  const left = expanded ? 74 : 41;
  const right = expanded ? 44 : 23;
  const bottom = expanded ? 39 : 23;
  return { left, top, right, bottom, width: Math.max(1, width - left - right), height: Math.max(1, height - top - bottom) };
}

export function hzLabel(frequency: number) {
  return frequency >= 1000 ? String(Number((frequency / 1000).toFixed(3))) + ' kHz' : String(Math.round(frequency)) + ' Hz';
}

export function makeHeatmap(data: AudioMeasurement, channel: SpectrumChannel, floor: number) {
  const canvas = document.createElement('canvas');
  canvas.width = data.columns;
  canvas.height = data.bands;
  const context = canvas.getContext('2d');
  if (!context) return;
  const image = context.createImageData(canvas.width, canvas.height);
  const series = spectrumChannel(data, channel);
  for (let row = 0; row < canvas.height; row++) {
    const band = data.bands - row - 1;
    for (let column = 0; column < canvas.width; column++) {
      const index = (row * canvas.width + column) * 4;
      const intensity = Math.max(0, Math.min(1, (spectrumLevel(data, column, band, series) - floor) / (spectrumCeiling - floor)));
      const position = intensity * (intensityColors.length - 1);
      const stop = Math.min(intensityColors.length - 2, Math.floor(position));
      for (let component = 0; component < 3; component++) {
        image.data[index + component] = intensityColors[stop][component] +
          (intensityColors[stop + 1][component] - intensityColors[stop][component]) * (position - stop);
      }
      image.data[index + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

export function drawAudioScope(context: CanvasRenderingContext2D, kind: AudioScopeKind, width: number, height: number, options: {
  expanded: boolean; range: TimeRange; data?: AudioMeasurement; trace?: Trace; spectrum?: number[][]; retainedPeaks?: number[][]; linear: boolean;
  heatmap?: HTMLCanvasElement; waveform: WaveformMode; amplitude: number; traceSettings: TraceSettings;
}) {
  const { expanded, range, data, trace, spectrum, retainedPeaks, linear, heatmap, waveform, amplitude, traceSettings } = options;
  const plot = plotRegion(width, height, expanded);
  const right = plot.left + plot.width;
  const bottom = plot.top + plot.height;
  const nyquist = (data?.sampleRate ?? 48000) / 2;
  const timeSpan = range.end - range.start || 1;
  const x = (ratio: number) => plot.left + ratio * plot.width;
  const y = (ratio: number) => bottom - ratio * plot.height;
  const timeX = (time: number) => x((time - range.start) / timeSpan);
  const frequencyX = (hz: number) => x(frequencyRatio(hz, nyquist, linear));
  const split = waveform === 'split' && data?.channels === 2;
  const amplitudeY = (value: number, channel = 0) =>
    y(split ? (channel === 0 ? .75 : .25) + value / (4 * amplitude) : .5 + value / (2 * amplitude));
  const dbY = (value: number) => y((value - scopeFloor) / (spectrumCeiling - scopeFloor));

  context.fillStyle = '#161616';
  context.fillRect(0, 0, width, height);
  context.save();
  context.beginPath();
  context.rect(plot.left, plot.top, plot.width, plot.height);
  context.clip();
  if (heatmap && data) {
    const image = heatmap;
    const duration = data.duration;
    const step = data.hopSize / data.sampleRate;
    context.imageSmoothingEnabled = false;
    const end = (heatmap.width - .5) * step;
    const bodyWidth = plot.width * step * heatmap.width / timeSpan;
    function heatmapStrip(row: number, rows: number, top: number, height: number) {
      context.drawImage(image, 0, row, image.width, rows, timeX(-step / 2), top, bodyWidth, height);
      if (end < duration) context.drawImage(image, image.width - 1, row, 1, rows,
        timeX(end), top, plot.width * (duration - end) / timeSpan, height);
    }
    if (linear) for (let row = 0; row < heatmap.height; row++) {
      const low = frequencyAt(1 - (row + 1) / heatmap.height, nyquist, false);
      const high = frequencyAt(1 - row / heatmap.height, nyquist, false);
      const top = y(frequencyRatio(high, nyquist, true));
      heatmapStrip(row, 1, top, y(frequencyRatio(low, nyquist, true)) - top);
    }
    else heatmapStrip(0, heatmap.height, plot.top, plot.height);
  }
  context.restore();

  context.lineWidth = 1;
  context.strokeStyle = heatmap ? '#ffffff2b' : '#383838';
  context.fillStyle = '#d0d0d0';
  context.font = (expanded ? 12 : 9) + 'px "IBM Plex Mono", monospace';
  context.textBaseline = 'middle';
  function row(at: number, label: string) {
    context.textAlign = 'right';
    context.beginPath();
    context.moveTo(plot.left, at);
    context.lineTo(right, at);
    context.stroke();
    context.fillText(label, plot.left - 5, at, plot.left - 6);
  }
  function column(at: number, label: string) {
    context.textAlign = 'center';
    context.beginPath();
    context.moveTo(at, plot.top);
    context.lineTo(at, bottom);
    context.stroke();
    const labelX = Math.max(24, Math.min(width - 24, at));
    context.fillText(label, labelX, bottom + 11, 2 * Math.min(labelX, width - labelX) - 4);
  }
  function frequencyTicks() {
    if (linear) return [minimumHz, nyquist / 4, nyquist / 2, nyquist * 3 / 4, nyquist];
    const ticks = expanded ? [20, 50, 100, 250, 1000, 2500, 5000, 10000] : [20, 100, 1000, 10000];
    return [...ticks.filter(hz => hz < nyquist * .78), nyquist];
  }
  if (kind === 'frequencySpectrum') {
    for (const db of [-100, -75, -50, -25, 0]) row(dbY(db), String(db));
    for (const hz of frequencyTicks()) column(frequencyX(hz), hzLabel(hz));
  } else {
    if (kind === 'spectrogram') {
      for (const hz of frequencyTicks()) row(y(frequencyRatio(hz, nyquist, linear)), hzLabel(hz));
    } else {
      for (let channel = 0; channel < (split ? 2 : 1); channel++) for (const value of [-1, -.5, 0, .5, 1]) {
        const label = split && value === 0 ? (channel === 0 ? 'L' : 'R') + ' · 0' : String(Number((value * amplitude).toFixed(3)));
        if (!split || Math.abs(value) < 1) row(amplitudeY(value * amplitude, channel), label);
      }
    }
    const divisions = expanded ? 6 : 2;
    for (let i = 0; i <= divisions; i++) {
      const ratio = i / divisions;
      const time = range.start + ratio * timeSpan;
      if (kind === 'oscilloscope') column(x(ratio), Number((traceSettings.ms * ratio).toFixed(1)) + ' ms');
      else if (data) column(x(ratio), timeSpan < 10 ? time.toFixed(timeSpan < 1 ? 2 : 1) + ' s' : playbackTime(time));
    }
  }
  context.save();
  context.beginPath();
  context.rect(plot.left, plot.top, plot.width, plot.height);
  context.clip();
  if (spectrum && data) {
    const bands = data.bands;
    function lines(group: number[][], hold: boolean) {
      context.setLineDash(hold ? [3, 3] : []);
      for (const [series, values] of group.entries()) {
        context.strokeStyle = colors[series] + (hold ? '99' : '');
        context.beginPath();
        for (let band = 0; band < bands; band++) {
          context.lineTo(frequencyX(frequencyAt(band / bands, nyquist, false)), dbY(values[band]));
          context.lineTo(frequencyX(frequencyAt((band + 1) / bands, nyquist, false)), dbY(values[band]));
        }
        context.stroke();
      }
    }
    if (retainedPeaks) lines(retainedPeaks, true);
    lines(spectrum, false);
  } else if (trace) {
    for (let channel = 0; channel < trace.labels.length; channel++) {
      const color = trace.labels[channel] === 'R' || trace.labels[channel] === 'Side' ? colors[1] : colors[0];
      context.strokeStyle = color;
      context.beginPath();
      for (let frame = 0; frame < trace.length; frame++) context.lineTo(x(frame / trace.span), amplitudeY(trace.at(frame, channel)));
      context.stroke();
      if (traceSettings.points && plot.width / trace.span >= 3) {
        context.fillStyle = color;
        for (let frame = 0; frame < trace.length; frame++) {
          context.fillRect(x(frame / trace.span) - 1.5, amplitudeY(trace.at(frame, channel)) - 1.5, 3, 3);
        }
      }
    }
  } else if (data && kind === 'audioWaveform') {
    const step = data.envelopeStep / data.sampleRate;
    const from = Math.max(0, Math.floor(range.start / step));
    const count = Math.min(data.envelopeColumns, Math.ceil(range.end / step));
    for (let channel = 0; channel < (split ? 2 : 1); channel++) {
      const values = Array.from({ length: Math.max(0, count - from) }, (_, i) => envelopeAt(data, from + i, waveform, channel));
      function fillBand(rms: boolean, color: string) {
        context.fillStyle = color;
        context.beginPath();
        for (const [i, value] of values.entries()) {
          const high = amplitudeY(rms ? value.rms : value.max, channel);
          context.lineTo(timeX((from + i) * step), high);
          context.lineTo(timeX((from + i + 1) * step), high);
        }
        for (let i = values.length - 1; i >= 0; i--) {
          const value = values[i];
          const low = amplitudeY(rms ? -value.rms : value.min, channel);
          context.lineTo(timeX((from + i + 1) * step), low);
          context.lineTo(timeX((from + i) * step), low);
        }
        context.closePath();
        context.fill();
      }
      fillBand(false, colors[channel] + 'bb');
      if (waveform === 'rms') fillBand(true, '#d6edfb');
      context.fillStyle = overColor;
      for (const [i, value] of values.entries()) {
        const left = timeX((from + i) * step);
        const width = Math.max(1, timeX((from + i + 1) * step) - left);
        if (value.max > 1) context.fillRect(left, amplitudeY(value.max, channel), width, amplitudeY(1, channel) - amplitudeY(value.max, channel));
        if (value.min < -1) context.fillRect(left, amplitudeY(-1, channel), width, amplitudeY(value.min, channel) - amplitudeY(-1, channel));
      }
    }
  }
  if ((trace || kind === 'audioWaveform') && amplitude > 1) {
    context.strokeStyle = overColor + '90';
    context.setLineDash([3, 3]);
    for (let channel = 0; channel < (split ? 2 : 1); channel++) for (const value of [-1, 1]) {
      context.beginPath();
      context.moveTo(plot.left, amplitudeY(value, channel));
      context.lineTo(right, amplitudeY(value, channel));
      context.stroke();
    }
    context.setLineDash([]);
  }
  context.restore();
}
