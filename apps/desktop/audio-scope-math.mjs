export const fftSizes = [1024, 2048, 4096, 8192];
const bands = 128;
const minimumHz = 20;
const quiet = -12000;
const maxSpectrumColumns = 6144;
const maxEnvelopeColumns = 2048;

// Keep FFT allocations and coefficients out of the per-window loop.
function fft(size) {
  const cosine = new Float64Array(size / 2);
  const sine = new Float64Array(size / 2);
  for (let i = 0; i < size / 2; i++) {
    cosine[i] = Math.cos(-2 * Math.PI * i / size);
    sine[i] = Math.sin(-2 * Math.PI * i / size);
  }
  return (real, imag) => {
    for (let width = 2; width <= size; width *= 2) {
      const half = width / 2;
      const stride = size / width;
      for (let start = 0; start < size; start += width) {
        for (let offset = 0; offset < half; offset++) {
          const i = start + offset;
          const j = i + half;
          const re = real[j] * cosine[offset * stride] - imag[j] * sine[offset * stride];
          const im = real[j] * sine[offset * stride] + imag[j] * cosine[offset * stride];
          real[j] = real[i] - re;
          imag[j] = imag[i] - im;
          real[i] += re;
          imag[i] += im;
        }
      }
    }
  };
}

const decibels = power => Math.round(Math.max(-120, Math.min(327.67, 10 * Math.log10(power))) * 100);

export function createAudioAnalysis({ sampleRate, channels, sourceChannels, duration }, fftSize = 4096) {
  if (!fftSizes.includes(fftSize)) throw new Error('Unsupported FFT size.');
  const stereo = channels === 2;
  const spectrumSeries = stereo ? 5 : 1; // Left, Right, Stereo Power, Mid, Side.
  const envelopeSeries = stereo ? 4 : 1; // Left, Right, Mid, Side.
  const expected = Math.ceil(sampleRate * duration);
  const hopSize = Math.max(fftSize / 4, Math.ceil(expected / (maxSpectrumColumns - 2)));
  const envelopeStep = Math.max(1, Math.ceil(expected / (maxEnvelopeColumns - 2)));
  const spectrum = new Int16Array(Math.min(maxSpectrumColumns + 2, Math.ceil(expected / hopSize) + 4) * bands * spectrumSeries);
  const envelope = new Float32Array(Math.min(maxEnvelopeColumns + 2, Math.ceil(expected / envelopeStep) + 4) * envelopeSeries * 3);
  const samples = Array.from({ length: channels }, () => new Float32Array(fftSize));
  const real = samples.map(() => new Float64Array(fftSize));
  const imag = samples.map(() => new Float64Array(fftSize));
  const powers = Array.from({ length: spectrumSeries }, () => new Float64Array(fftSize / 2 + 1));
  const window = Float64Array.from({ length: fftSize }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / fftSize));
  const sum = window.reduce((total, weight) => total + weight, 0);
  const half = fftSize / 2;
  const transform = fft(fftSize);
  const reverse = new Uint16Array(fftSize);
  for (let i = 1; i < fftSize; i++) reverse[i] = reverse[i >> 1] >> 1 | ((i & 1) ? half : 0);
  const edges = Array.from({ length: bands + 1 }, (_, i) => minimumHz * (sampleRate / (2 * minimumHz)) ** (i / bands) * fftSize / sampleRate);
  const ranges = edges.slice(0, -1).map((edge, band) => {
    const first = Math.max(1, Math.ceil(edge));
    return [Math.min(half, first), Math.min(half + 1, Math.max(first + 1, Math.ceil(edges[band + 1])))];
  });
  ranges.at(-1)[1] = half + 1;
  const peaks = samples.map(() => ({ sample: 0, value: 0, over: 0 }));
  const mins = new Float64Array(envelopeSeries).fill(Infinity);
  const maxes = new Float64Array(envelopeSeries).fill(-Infinity);
  const energy = new Float64Array(envelopeSeries);
  const mask = fftSize - 1;
  let frames = 0;
  let columns = 0;
  let envelopeColumns = 0;
  let bucketFrames = 0;

  function spectralWindow() {
    const start = columns * hopSize - half;
    for (let channel = 0; channel < channels; channel++) {
      for (let i = 0; i < fftSize; i++) {
        const frame = start + i;
        real[channel][reverse[i]] = frame >= 0 && frame < frames ? samples[channel][frame & mask] * window[i] : 0;
      }
      imag[channel].fill(0);
      transform(real[channel], imag[channel]);
    }
    for (let bin = 1; bin <= half; bin++) {
      // Interior positive-frequency bins represent both halves. Nyquist has no partner.
      const gain = ((bin === half ? 1 : 2) / sum) ** 2;
      const lr = real[0][bin], li = imag[0][bin];
      powers[0][bin] = (lr * lr + li * li) * gain;
      if (!stereo) continue;
      const rr = real[1][bin], ri = imag[1][bin];
      powers[1][bin] = (rr * rr + ri * ri) * gain;
      powers[2][bin] = (powers[0][bin] + powers[1][bin]) / 2;
      powers[3][bin] = ((lr + rr) ** 2 + (li + ri) ** 2) * gain / 4;
      powers[4][bin] = ((lr - rr) ** 2 + (li - ri) ** 2) * gain / 4;
    }
    for (let band = 0; band < bands; band++) {
      const [first, end] = ranges[band];
      for (let series = 0; series < spectrumSeries; series++) {
        let maximum = 0;
        for (let bin = first; bin < end; bin++) maximum = Math.max(maximum, powers[series][bin]);
        spectrum[(columns * bands + band) * spectrumSeries + series] = decibels(maximum);
      }
    }
    columns++;
  }

  function addEnvelope(series, value) {
    mins[series] = Math.min(mins[series], value);
    maxes[series] = Math.max(maxes[series], value);
    energy[series] += value * value;
  }

  function addPeak(channel, value) {
    const peak = peaks[channel];
    if (Math.abs(value) > 1) peak.over++;
    if (Math.abs(value) > Math.abs(peak.value)) {
      peak.value = value;
      peak.sample = frames;
    }
  }

  function flushEnvelope() {
    for (let series = 0; series < envelopeSeries; series++) {
      const offset = (envelopeColumns * envelopeSeries + series) * 3;
      envelope[offset] = mins[series];
      envelope[offset + 1] = maxes[series];
      envelope[offset + 2] = Math.sqrt(energy[series] / bucketFrames);
    }
    envelopeColumns++;
    bucketFrames = 0;
    mins.fill(Infinity);
    maxes.fill(-Infinity);
    energy.fill(0);
  }

  const frameLimit = Math.min(Math.ceil(sampleRate * 7200), expected + Math.ceil(sampleRate));
  const spectrumLimit = spectrum.length / bands / spectrumSeries;
  return {
    push(data) {
      const bytesPerFrame = channels * 4;
      for (let offset = 0; offset < data.length && frames < frameLimit; offset += bytesPerFrame) {
        const left = data.readFloatLE(offset);
        const l = Number.isFinite(left) ? left : 0;
        samples[0][frames & mask] = l;
        addEnvelope(0, l);
        addPeak(0, l);
        if (stereo) {
          const right = data.readFloatLE(offset + 4);
          const r = Number.isFinite(right) ? right : 0;
          samples[1][frames & mask] = r;
          addEnvelope(1, r);
          addEnvelope(2, (l + r) / 2);
          addEnvelope(3, (l - r) / 2);
          addPeak(1, r);
        }
        frames++;
        if (++bucketFrames === envelopeStep && envelopeColumns < envelope.length / envelopeSeries / 3 - 1) flushEnvelope();
        if (frames === columns * hopSize + half && columns < spectrumLimit) spectralWindow();
      }
    },
    finish(timelineFrames) {
      if (!frames) throw new Error('The audio track contains no decodable samples.');
      if (bucketFrames) flushEnvelope();
      const totalFrames = Math.max(frames, timelineFrames ?? 0);
      while (columns * hopSize < totalFrames && columns < spectrumLimit) {
        if (columns * hopSize < frames + half) spectralWindow();
        else {
          spectrum.fill(quiet, columns * bands * spectrumSeries, (columns + 1) * bands * spectrumSeries);
          columns++;
        }
      }
      return {
        duration: totalFrames / sampleRate, sampleRate, channels, sourceChannels, fftSize, hopSize, columns, bands, spectrumSeries,
        envelopeStep, envelopeColumns, envelopeSeries, peaks,
        spectrum: spectrum.subarray(0, columns * bands * spectrumSeries),
        envelope: envelope.subarray(0, envelopeColumns * envelopeSeries * 3),
      };
    },
  };
}
