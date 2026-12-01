import type { AudioMeasurement, OscilloscopeSegment, SpectrumChannel } from './audio-scope-media';

export type TimeRange = { start: number; end: number };
export type WaveformMode = 'envelope' | 'split' | 'mid' | 'side' | 'rms';
export type TraceChannel = 'overlay' | 'left' | 'right' | 'mid' | 'side';
export type TraceSettings = { ms: number; scale: number; channel: TraceChannel; trigger: 'off' | 'rising' | 'falling'; level: number; points: boolean };
export type Trace = NonNullable<ReturnType<typeof traceWindow>>;
export const minimumHz = 20;

export function bandAt(data: AudioMeasurement, frequency: number) {
  const ratio = Math.log(Math.max(minimumHz, frequency) / minimumHz) / Math.log(data.sampleRate / (2 * minimumHz));
  return Math.max(0, Math.min(data.bands - 1, Math.floor(ratio * data.bands)));
}

export function frequencyAt(ratio: number, nyquist: number, linear: boolean) {
  return linear ? minimumHz + ratio * (nyquist - minimumHz) : minimumHz * (nyquist / minimumHz) ** ratio;
}

export function frequencyRatio(hz: number, nyquist: number, linear: boolean) {
  return linear ? (hz - minimumHz) / (nyquist - minimumHz) : Math.log(hz / minimumHz) / Math.log(nyquist / minimumHz);
}

export function spectrumColumn(data: AudioMeasurement, time: number) {
  return Math.max(0, Math.min(data.columns - 1, Math.round(time * data.sampleRate / data.hopSize)));
}

export function spectrumChannel(data: AudioMeasurement, channel: SpectrumChannel) {
  if (data.channels === 1) return 0;
  return { left: 0, right: 1, power: 2, mid: 3, side: 4, overlay: 2 }[channel];
}

export function spectrumLevel(data: AudioMeasurement, column: number, band: number, series: number) {
  return data.spectrum[(column * data.bands + band) * data.spectrumSeries + series] / 100;
}

export function spectrumSlice(data: AudioMeasurement, time: number, settings: {
  channel: SpectrumChannel; smoothing: boolean; peakHold: boolean;
}) {
  const column = spectrumColumn(data, time);
  const indices = settings.channel === 'overlay' && data.channels === 2 ? [0, 1] : [spectrumChannel(data, settings.channel)];
  return indices.map(series => Array.from({ length: data.bands }, (_, band) => {
    if (!settings.smoothing && !settings.peakHold) return spectrumLevel(data, column, band, series);
    const lookback = settings.peakHold ? 1 : .15;
    const start = Math.max(0, column - Math.floor(lookback * data.sampleRate / data.hopSize));
    let energy = 0;
    let peak = -120;
    for (let offset = start; offset <= column; offset++) {
      const level = spectrumLevel(data, offset, band, series);
      energy += 10 ** (level / 10);
      peak = Math.max(peak, level);
    }
    return settings.peakHold ? peak : 10 * Math.log10(energy / (column - start + 1));
  }));
}

export function envelopeAt(data: AudioMeasurement, bucket: number, mode: WaveformMode, channel = 0) {
  if (bucket >= data.envelopeColumns) return { min: 0, max: 0, rms: 0 };
  const series = data.channels === 1 ? 0 : mode === 'mid' ? 2 : mode === 'side' ? 3 : channel;
  const offset = (bucket * data.envelopeSeries + series) * 3;
  const [min, max, rms] = data.envelope.subarray(offset, offset + 3);
  if (data.channels === 1 || mode === 'split' || mode === 'mid' || mode === 'side') return { min, max, rms };
  const [otherMin, otherMax, otherRms] = data.envelope.subarray(offset + 3, offset + 6);
  return { min: Math.min(min, otherMin), max: Math.max(max, otherMax), rms: Math.hypot(rms, otherRms) / Math.SQRT2 };
}

export function traceWindow(segment: OscilloscopeSegment, time: number, settings: TraceSettings) {
  const { firstSample, sampleRate, samples, channels } = segment;
  const frameCount = Math.floor(samples.length / channels);
  if (!frameCount) return undefined;
  const span = settings.ms * sampleRate / 1000;
  const length = Math.min(Math.floor(span) + 1, frameCount);
  const desired = Math.round(time * sampleRate);
  let start = Math.max(0, Math.min(desired - firstSample, frameCount - length));
  const labels = channels === 1 ? ['Mono'] : {
    overlay: ['L', 'R'], left: ['L'], right: ['R'], mid: ['Mid'], side: ['Side'],
  }[settings.channel];
  function sample(frame: number, channel: number) {
    const offset = frame * channels;
    const left = Number.isFinite(samples[offset]) ? samples[offset] : 0;
    if (channels === 1 || settings.channel === 'left') return left;
    const right = Number.isFinite(samples[offset + 1]) ? samples[offset + 1] : 0;
    return settings.channel === 'right' ? right : settings.channel === 'mid' ? (left + right) / 2
      : settings.channel === 'side' ? (left - right) / 2 : channel === 0 ? left : right;
  }
  let triggered = false;
  if (settings.trigger !== 'off') {
    const level = settings.level;
    const end = Math.min(frameCount - length, start + Math.ceil(span));
    let previous = sample(Math.max(0, start - 1), 0);
    for (let i = start; i <= end; i++) {
      const value = sample(i, 0);
      const cross = settings.trigger === 'rising' ? previous < level && value >= level : previous > level && value <= level;
      if (cross) { start = i; triggered = true; break; }
      previous = value;
    }
  }
  return {
    span, length, labels, sampleRate, triggered, firstSample: firstSample + start,
    time: (firstSample + start) / sampleRate,
    at: (frame: number, channel: number) => sample(start + frame, channel),
  };
}
