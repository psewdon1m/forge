import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioAnalysis, fftSizes } from '../apps/desktop/audio-scope-math.mjs';
import { bandAt, spectrumColumn, spectrumLevel, spectrumSlice, traceWindow } from '../ui/src/audio-scope-data.ts';

function analyze(read, { rate = 48000, frames = 16384, channels = 1, fftSize = 4096 } = {}) {
  const analysis = createAudioAnalysis({ sampleRate: rate, duration: frames / rate, channels, sourceChannels: channels }, fftSize);
  const pcm = Buffer.alloc(frames * channels * 4);
  for (let i = 0; i < frames; i++) for (let channel = 0; channel < channels; channel++) {
    pcm.writeFloatLE(read(i, channel), (i * channels + channel) * 4);
  }
  const split = 377 * channels * 4;
  for (let offset = 0; offset < pcm.length; offset += split) analysis.push(pcm.subarray(offset, offset + split));
  return analysis.finish();
}

function near(actual, expected, margin = .011) {
  assert.ok(Math.abs(actual - expected) <= margin, `${actual} differs from ${expected} by more than ${margin}`);
}

test('periodic Hann preserves exact peak amplitude, including off-full-scale tones and Nyquist', () => {
  for (const fftSize of fftSizes) {
    const rate = 48000;
    const bin = Math.round(1000 * fftSize / rate);
    const frequency = bin * rate / fftSize;
    const time = fftSize / rate;
    for (const amplitude of [1, .5, 1.1]) {
      const data = analyze(frame => amplitude * Math.sin(2 * Math.PI * bin * frame / fftSize), { rate, fftSize });
      const column = spectrumColumn(data, time);
      const slice = spectrumSlice(data, time, { channel: 'power', smoothing: false, peakHold: false })[0];
      near(spectrumLevel(data, column, bandAt(data, frequency), 0), 20 * Math.log10(amplitude));
      assert.equal(slice[bandAt(data, frequency)], spectrumLevel(data, column, bandAt(data, frequency), 0));
      assert.equal(data.hopSize, fftSize / 4);
    }
    const nyquist = analyze(frame => (frame % 2 ? -.5 : .5), { rate, fftSize });
    near(spectrumLevel(nyquist, spectrumColumn(nyquist, time), nyquist.bands - 1, 0), -6.0206);
  }
});

test('silence, DC, and a single impulse preserve exact time-domain peaks', () => {
  const quiet = analyze(() => 0);
  assert.ok(quiet.spectrum.every(value => value === -12000));
  assert.ok(quiet.envelope.every(value => value === 0));
  const dc = analyze(() => .25);
  assert.ok(dc.envelope.every(value => value === .25));
  const offset = 4096;
  const impulse = analyze(frame => frame === offset ? 1.1 : 0);
  assert.deepEqual(impulse.peaks, [{ sample: offset, value: Math.fround(1.1), over: 1 }]);
  const level = 20 * Math.log10(4 * 1.1 / impulse.fftSize);
  const column = spectrumColumn(impulse, offset / impulse.sampleRate);
  for (const hz of [80, 1000, 6000, 16000]) {
    near(spectrumLevel(impulse, column, bandAt(impulse, hz), 0), level);
  }
});

test('stereo power, mid, and side retain in-phase and opposite-polarity tones', () => {
  const rate = 44100;
  const frequency = 1000;
  for (const phase of [1, -1]) {
    const data = analyze((frame, channel) => (channel ? phase : 1) * .5 * Math.sin(2 * Math.PI * frequency * frame / rate), { channels: 2, rate });
    const column = spectrumColumn(data, .1);
    const band = bandAt(data, frequency);
    for (const series of [0, 1, 2, phase === 1 ? 3 : 4]) near(spectrumLevel(data, column, band, series), -6.02, .12);
    assert.equal(spectrumLevel(data, column, band, phase === 1 ? 4 : 3), -120);
    for (let i = 0; i < data.envelopeColumns; i++) {
      assert.equal(data.envelope[(i * data.envelopeSeries + (phase === 1 ? 3 : 2)) * 3 + 2], 0);
    }
  }
});

test('a frequency sweep moves upward over successive shared STFT columns', () => {
  const rate = 16000;
  const data = analyze(frame => {
    const time = frame / rate;
    return Math.sin(2 * Math.PI * (400 * time + 1100 * time * time));
  }, { rate, frames: rate, fftSize: 1024 });
  const bands = [.2, .4, .6, .8].map(time => {
    const slice = spectrumSlice(data, time, { channel: 'power', smoothing: false, peakHold: false })[0];
    const peak = slice.indexOf(Math.max(...slice));
    assert.ok(Math.abs(peak - bandAt(data, 400 + 2200 * time)) <= 1);
    return peak;
  });
  assert.ok(bands.every((band, i) => !i || band > bands[i - 1]));
});

test('white and pink noise band peaks match a direct DFT reference', () => {
  const rate = 48000;
  const fftSize = 1024;
  let seed = 17;
  function white() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2 ** 31 - 1;
  }
  // Six octave-rate noise generators sum to a pink-noise approximation.
  const octave = Array.from({ length: 6 }, () => 0);
  for (const pink of [false, true]) {
    const fixture = Float32Array.from({ length: rate / 4 }, (_, i) => {
      if (!pink) return .25 * white();
      for (let j = 0; j < octave.length; j++) {
        if (i % 2 ** j === 0) octave[j] = white();
      }
      return octave.reduce((sum, value) => sum + value, 0) / 8;
    });
    const data = analyze(frame => fixture[frame], { rate, frames: fixture.length, fftSize });
    const column = 16;
    const center = column * data.hopSize;
    const window = fixture.subarray(center - fftSize / 2, center + fftSize / 2);
    for (const hz of [190, 740, 2500, 9000]) {
      const band = bandAt(data, hz);
      const bin = edge => Math.ceil(20 * (rate / 40) ** (edge / data.bands) * fftSize / rate);
      const lo = bin(band);
      const hi = Math.max(lo + 1, bin(band + 1));
      let peak = 0;
      for (let k = lo; k < hi; k++) {
        let real = 0, imaginary = 0, gain = 0;
        for (const [i, value] of window.entries()) {
          const weight = Math.sin(Math.PI * i / fftSize) ** 2;
          const angle = 2 * Math.PI * i * k / fftSize;
          real += value * weight * Math.cos(angle);
          imaginary += value * weight * Math.sin(angle);
          gain += weight;
        }
        peak = Math.max(peak, 2 * Math.hypot(real, imaginary) / gain);
      }
      near(spectrumLevel(data, column, band, 0), 20 * Math.log10(peak));
    }
  }
});

test('oscilloscope index, trigger, and cursor keep real Float32 samples', () => {
  const sampleRate = 4000;
  const segment = { sampleRate, channels: 2, sourceChannels: 2, duration: 2, firstSample: 1000,
    samples: Float32Array.from({ length: 800 }, (_, i) => (i % 2 ? -1 : 1) * (Math.floor(i / 2) % 40 < 20 ? -.25 : 1.1)) };
  const settings = { ms: 10, scale: 0, channel: 'overlay', trigger: 'off', level: 0, points: true };
  const trace = traceWindow(segment, 1017 / sampleRate, settings);
  assert.equal(trace.firstSample, 1017);
  assert.equal(trace.length, 41);
  assert.equal(trace.at(3, 0), Math.fround(1.1));
  assert.equal(trace.at(3, 1), -Math.fround(1.1));
  const triggered = traceWindow(segment, 1017 / sampleRate, { ...settings, trigger: 'rising' });
  assert.equal(triggered.firstSample, 1020);
  assert.equal(triggered.triggered, true);
  assert.equal(triggered.at(0, 0), Math.fround(1.1));
});
