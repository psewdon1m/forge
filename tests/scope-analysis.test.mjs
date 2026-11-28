import test from 'node:test';
import assert from 'node:assert/strict';
import { accumulateScopes, chroma, measurementKinds, pixelRegion, signalLuma, unpackScopes } from '../ui/src/scope-analysis.ts';

const kinds = new Set(measurementKinds);

function measure(rows, roi) {
  const pixels = { width: rows[0].length, height: rows.length,
    data: new Uint8ClampedArray(rows.flat(2)) };
  return unpackScopes(accumulateScopes(pixels, kinds, pixelRegion(pixels, roi)), pixels.width, kinds);
}

const color = (r, g, b, a = 255) => [r, g, b, a];
const gray = value => color(value, value, value);

function occupied(field) {
  const points = [];
  for (const [index, count] of field.counts.entries()) {
    if (count) points.push([index % field.columns, Math.floor(index / field.columns), count]);
  }
  return points;
}

test('BT.709 R′G′B′ reference patches produce the expected scope bins', () => {
  assert.equal(signalLuma(1, 0, 0) / 100, 21.26);
  assert.equal(signalLuma(0, 1, 0) / 100, 71.52);
  assert.equal(signalLuma(0, 0, 1) / 100, 7.22);
  assert.equal(chroma(1, 0, 0).cr, .5);
  assert(Math.abs(chroma(0, 0, 1).cb - .5) < 1e-12);
  const source = measure([[gray(0), gray(255), gray(128), color(255, 0, 0), color(0, 255, 0), color(0, 0, 255)]]);
  const wave = source.get('waveform').density[0];
  assert.deepEqual(occupied(wave), [[1, 0, 1], [4, 146, 1], [2, 255, 1], [3, 403, 1], [5, 475, 1], [0, 512, 1]]);
  const vector = source.get('vectorscope').density[0];
  assert.equal(vector.counts[320 * 641 + 320], 3);
  assert.equal(occupied(vector).reduce((sum, [, , n]) => sum + n, 0), 6);
  const ycbcr = source.get('ycbcr').density;
  assert.equal(ycbcr[1].counts[5], 1);
  assert.equal(ycbcr[2].counts[3], 1);
});

test('75% bars coincide with the Vectorscope markers within RGB8 quantization', () => {
  const bars = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [0, 1, 1], [1, 0, 1]];
  const field = measure([bars.map(([r, g, b]) => color(r * 191, g * 191, b * 191))]).get('vectorscope').density[0];
  const points = occupied(field);
  for (const bar of bars) {
    const { cb, cr } = chroma(...bar.map(value => value * .75));
    assert(points.some(([x, y]) => Math.abs(x - (320 + cb * 640)) < 1 && Math.abs(y - (320 - cr * 640)) < 1));
  }
});

test('ROI and alpha preserve exact bin counts and the original horizontal coordinates', () => {
  const pixels = [[color(255, 0, 0), color(201, 201, 201, 0), gray(201), color(201, 0, 0, 1)],
    [gray(255), gray(40), gray(201), color(0, 0, 255)]];
  const all = measure(pixels).get('histogram').histogram;
  assert.equal(all.total, 7);
  assert.deepEqual(all.counts.map(channel => channel[201]), [3, 2, 2]);
  const roi = measure(pixels, { x: .5, y: 0, width: .5, height: 1 });
  const histogram = roi.get('histogram').histogram;
  assert.equal(histogram.total, 4);
  assert.deepEqual(histogram.counts.map(channel => channel[201]), [3, 2, 2]);
  assert(occupied(roi.get('waveform').density[0]).every(([x]) => x === 2 || x === 3));
});

test('an exact ramp keeps its uniform histogram and spatial diagonal', () => {
  const result = measure([Array.from({ length: 256 }, (_, i) => gray(i))]);
  const histogram = result.get('histogram').histogram;
  assert.equal(histogram.total, 256);
  assert(histogram.counts.every(channel => channel.every(count => count === 1)));
  const wave = result.get('waveform').density[0];
  for (let x = 0; x < 256; x++) {
    assert.equal(wave.counts[(512 - Math.round(512 * x / 255)) * 256 + x], 1);
  }
});
