import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstWavelength, wavelengthDistribution, wavelengthStep } from '../ui/src/wavelength-analysis.ts';

function samples(colors) {
  return { data: new Uint8ClampedArray(colors.flat()), width: colors.length, height: 1 };
}

test('RGB patches yield dominant wavelengths while neutral, purple and invisible pixels stay separate', () => {
  const primaryWavelengths = [[255, 0, 0, 610], [0, 255, 0, 550], [0, 0, 255, 465]];
  for (const [r, g, b, target] of primaryWavelengths) {
    const result = wavelengthDistribution(samples([[r, g, b, 255]]));
    const bin = result.counts.indexOf(1);
    const wavelength = firstWavelength + bin * wavelengthStep;
    assert.ok(bin >= 0 && Math.abs(wavelength - target) <= 5, String(wavelength));
  }
  const result = wavelengthDistribution(samples([[0, 0, 0, 255], [128, 128, 128, 255],
    [255, 0, 255, 255], [255, 0, 0, 0]]));
  assert.deepEqual([result.total, result.neutral, result.purple], [3, 2, 1]);
  assert.equal(result.counts.some(Boolean), false);
});
