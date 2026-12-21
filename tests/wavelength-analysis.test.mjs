import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstWavelength, smoothWavelengthBands, visitWavelengthSamples, wavelengthClass, wavelengthColor,
  wavelengthDefaults, wavelengthDistribution, wavelengthSampleLimit, wavelengthStep } from '../ui/src/wavelength-analysis.ts';

function samples(colors) {
  return { data: new Uint8ClampedArray(colors.flat()), width: colors.length, height: 1 };
}

const exact = { ...wavelengthDefaults, mode: 'exact' };

test('sRGB/D65 patches intersect the CIE 1931 locus at known wavelengths', () => {
  for (const [red, green, blue, actualNm, centerNm] of [
    [255, 0, 0, 611.4, 610], [0, 255, 0, 549.1, 550], [0, 0, 255, 464.2, 465],
    [0, 255, 255, 491.4, 490], [255, 255, 0, 570.5, 570],
  ]) {
    const color = wavelengthColor(red, green, blue, wavelengthDefaults, true);
    assert.ok(Math.abs(color.wavelength - actualNm) < .25, String(color.wavelength));
    const result = wavelengthDistribution(samples([[red, green, blue, 255]]), exact);
    assert.equal(firstWavelength + result.counts.indexOf(1) * wavelengthStep, centerNm);
  }
});

test('the optimized classifier agrees with direct intersections across RGB and near gray', () => {
  for (let red = 0; red < 256; red += 9) for (let green = 0; green < 256; green += 7) {
    for (let blue = 0; blue < 256; blue += 11) {
      assert.equal(wavelengthColor(red, green, blue).bin, wavelengthColor(red, green, blue, wavelengthDefaults, true).bin,
        [red, green, blue].join(','));
    }
  }
  for (let n = 1; n < 256; n++) assert.equal(wavelengthColor(n, n, n).bin, wavelengthClass.neutral);
});

test('black, near-gray, purples, missing chroma and transparent samples are counted separately', () => {
  const pixels = samples([[255, 255, 0, 255], [0, 0, 0, 255], [128, 128, 128, 255], [128, 129, 128, 255],
    [255, 0, 255, 255], [255, 0, 0, 0], [7, 8, 7, 255]]);
  const result = wavelengthDistribution(pixels, exact);
  assert.deepEqual([result.total, result.spectral, result.neutral, result.purple, result.undefinedCount, result.excluded],
    [7, 2, 2, 1, 1, 1]);
  assert.equal(result.counts.reduce((sum, count) => sum + count, 0), result.spectral);
  const filtered = wavelengthDistribution(pixels, { ...exact, neutralDistance: 0, minimumLuminance: .005 });
  assert.deepEqual([filtered.total, filtered.spectral, filtered.neutral, filtered.purple, filtered.undefinedCount, filtered.excluded],
    [7, 2, 1, 1, 2, 1]);
});

test('Preview samples a two-dimensional frame and Exact accounts for every pixel in its ROI', () => {
  const width = 1919, height = 1079;
  const pixels = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  const visited = [];
  const sample = visitWavelengthSamples(pixels, 'preview', undefined, index => visited.push(index));
  assert.equal(sample.total, wavelengthSampleLimit);
  assert.equal(new Set(visited).size, wavelengthSampleLimit);
  assert.ok(visited.every(index => index >= 0 && index < width * height));
  assert.ok(new Set(visited.map(index => index % width)).size > 200);
  assert.ok(new Set(visited.map(index => Math.floor(index / width))).size > 150);
  const tiny = { width: 4, height: 3, data: new Uint8ClampedArray(48) };
  tiny.data.fill(255);
  tiny.data[(1 * 4 + 2) * 4 + 3] = 0;
  const region = wavelengthDistribution(tiny, { ...exact, region: { x: .25, y: 1 / 3, width: .5, height: 1 / 3 } });
  assert.deepEqual([region.total, region.areaPixels, region.outsideRegion, region.neutral, region.excluded], [2, 2, 10, 1, 1]);
});

test('luminance weighting preserves counts and smoothing changes only the plotted distribution', () => {
  const pixels = samples([[255, 0, 0, 255], [0, 255, 0, 255], [128, 128, 128, 255], [255, 255, 255, 0]]);
  const result = wavelengthDistribution(pixels, { ...exact, weighting: 'luminance' });
  assert.equal(result.counts[34], 1);
  assert.equal(result.counts[46], 1);
  assert.ok(result.weights[34] > result.weights[46]);
  assert.ok(result.weightTotal > result.weights[34] + result.weights[46]);
  const before = result.weights.slice();
  const smooth = smoothWavelengthBands(result.weights);
  assert.deepEqual(result.weights, before);
  assert.ok(smooth[34] < result.weights[34]);
  assert.ok(Math.abs(smooth.reduce((sum, x) => sum + x, 0) - before.reduce((sum, x) => sum + x, 0)) < 1e-12);
});
